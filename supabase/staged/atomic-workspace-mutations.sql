-- Staged database implementation. Apply only to disposable test databases
-- until the versioned migration and client cutover are explicitly approved.
-- The existing public tables and RLS policies are not modified.
CREATE TABLE IF NOT EXISTS axionex_private.sync_receipts (
    user_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    fingerprint bytea NOT NULL,
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, operation_id)
);
ALTER TABLE axionex_private.sync_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON axionex_private.sync_receipts FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA axionex_private TO authenticated;
GRANT SELECT, INSERT ON axionex_private.sync_receipts TO authenticated;
DROP POLICY IF EXISTS approved_owner_receipts ON axionex_private.sync_receipts;
CREATE POLICY approved_owner_receipts ON axionex_private.sync_receipts
    FOR ALL TO authenticated
    USING (user_id = (SELECT auth.uid())
        AND (SELECT auth.uid()) = '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid
        AND lower((SELECT auth.jwt())->>'email') = 'cyberproggrame@gmail.com'
        AND (SELECT auth.jwt())->'app_metadata'->'nexus_owner' = 'true'::jsonb)
    WITH CHECK (user_id = (SELECT auth.uid())
        AND (SELECT auth.uid()) = '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid
        AND lower((SELECT auth.jwt())->>'email') = 'cyberproggrame@gmail.com'
        AND (SELECT auth.jwt())->'app_metadata'->'nexus_owner' = 'true'::jsonb);

-- One transaction, exact expected bases, server-assigned revisions, durable
-- replay receipts. The caller must capture the base from the state actually
-- edited, not from a later read or a local allocation counter.
CREATE OR REPLACE FUNCTION public.axionex_commit_mutations(
    p_operation_id uuid,
    p_operations jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $$
DECLARE
    v_owner uuid := auth.uid();
    v_claims jsonb := auth.jwt();
    v_fingerprint bytea;
    v_existing axionex_private.sync_receipts%ROWTYPE;
    v_result jsonb := '[]'::jsonb;
    v_op jsonb;
    v_row jsonb;
    v_table text;
    v_keys text[];
    v_columns text;
    v_values text;
    v_updates text;
    v_where text;
    v_expected bigint;
    v_revision bigint;
    v_count bigint;
    v_paper_account uuid;
    v_paper_count integer;
BEGIN
    IF v_owner IS DISTINCT FROM '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid
       OR lower(v_claims->>'email') IS DISTINCT FROM 'cyberproggrame@gmail.com'
       OR v_claims->'app_metadata'->'nexus_owner' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'Verified workspace owner required' USING ERRCODE = '42501';
    END IF;
    IF p_operation_id IS NULL OR jsonb_typeof(p_operations) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Invalid mutation envelope' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_operations) = 0 THEN
        RAISE EXCEPTION 'Empty mutation envelope' USING ERRCODE = '22023';
    END IF;

    -- Serializes RPC writers, including concurrent receipt replay. Existing
    -- table writers remain subject to the conditional UPDATE/unique constraints.
    PERFORM pg_advisory_xact_lock(hashtextextended(v_owner::text, 0));
    v_fingerprint := sha256(convert_to(p_operations::text, 'UTF8'));
    SELECT * INTO v_existing FROM axionex_private.sync_receipts
      WHERE user_id = v_owner AND operation_id = p_operation_id;
    IF FOUND THEN
        IF v_existing.fingerprint IS DISTINCT FROM v_fingerprint THEN
            RAISE SQLSTATE 'PT409' USING MESSAGE = 'Operation ID reused with different content';
        END IF;
        RETURN v_existing.result;
    END IF;

    -- Paper mutations must include their account CAS first. All children
    -- belong to that exact account; no implicit deletion or reassignment.
    SELECT count(*) INTO v_paper_count
      FROM jsonb_array_elements(p_operations) AS e(op)
      WHERE op->>'table' IN ('paper_accounts','paper_positions','paper_orders','paper_history');
    IF v_paper_count > 0 THEN
        IF p_operations->0->>'table' IS DISTINCT FROM 'paper_accounts'
           OR v_paper_count <> jsonb_array_length(p_operations)
           OR (SELECT count(*) FROM jsonb_array_elements(p_operations) AS e(op)
               WHERE op->>'table' = 'paper_accounts') <> 1 THEN
            RAISE EXCEPTION 'Paper transaction requires one leading account mutation' USING ERRCODE = '22023';
        END IF;
        v_paper_account := (p_operations->0->'row'->>'id')::uuid;
        IF v_paper_account IS NULL THEN
            RAISE EXCEPTION 'Paper account identity required' USING ERRCODE = '22023';
        END IF;
    END IF;

    FOR v_op IN SELECT value FROM jsonb_array_elements(p_operations) LOOP
        v_table := v_op->>'table';
        v_row := v_op->'row';
        IF jsonb_typeof(v_row) IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_op->'expected_revision') IS DISTINCT FROM 'number'
           OR (v_op->>'expected_revision') !~ '^[0-9]+$' THEN
            RAISE EXCEPTION 'Invalid mutation row or expected revision' USING ERRCODE = '22023';
        END IF;
        v_expected := (v_op->>'expected_revision')::bigint;
        IF (v_row->>'user_id')::uuid IS DISTINCT FROM v_owner THEN
            RAISE EXCEPTION 'Cross-owner mutation rejected' USING ERRCODE = '42501';
        END IF;
        CASE v_table
          WHEN 'drawings' THEN v_keys := ARRAY['user_id','symbol','drawing_id'];
          WHEN 'chart_preferences' THEN v_keys := ARRAY['user_id','symbol'];
          WHEN 'paper_accounts' THEN v_keys := ARRAY['user_id','label','id'];
          WHEN 'paper_positions' THEN v_keys := ARRAY['user_id','id','account_id'];
          WHEN 'paper_orders' THEN v_keys := ARRAY['user_id','id','account_id'];
          WHEN 'paper_history' THEN v_keys := ARRAY['user_id','id','account_id'];
          WHEN 'watchlists' THEN v_keys := ARRAY['user_id','name'];
          WHEN 'watchlist_favorites' THEN v_keys := ARRAY['user_id','symbol'];
          WHEN 'chart_templates' THEN v_keys := ARRAY['user_id','name'];
          WHEN 'journal_entries' THEN v_keys := ARRAY['user_id','id'];
          WHEN 'alerts' THEN v_keys := ARRAY['user_id','id'];
          WHEN 'workspaces' THEN v_keys := ARRAY['user_id','name'];
          WHEN 'indicator_settings' THEN v_keys := ARRAY['user_id','symbol','indicator_id'];
          WHEN 'replay_configs' THEN v_keys := ARRAY['user_id','name'];
          WHEN 'replay_profiles' THEN v_keys := ARRAY['user_id','name'];
          ELSE RAISE EXCEPTION 'Unsupported mutation table' USING ERRCODE = '22023';
        END CASE;
        IF EXISTS (SELECT 1 FROM unnest(v_keys) AS k(key)
                   WHERE NOT (v_row ? key) OR v_row->key = 'null'::jsonb) THEN
            RAISE EXCEPTION 'Missing row identity' USING ERRCODE = '22023';
        END IF;
        IF v_table IN ('paper_positions','paper_orders','paper_history')
           AND (v_row->>'account_id')::uuid IS DISTINCT FROM v_paper_account THEN
            RAISE EXCEPTION 'Paper child belongs to a different account' USING ERRCODE = '22023';
        END IF;

        -- An attempted revision cannot be chosen by the client. Only an
        -- exact base may advance, and every successful mutation advances once.
        v_row := (v_row - 'revision') || jsonb_build_object('revision', v_expected + 1);
        IF EXISTS (
            SELECT 1 FROM jsonb_object_keys(v_row) AS k(key)
            WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a
                WHERE a.attrelid = format('public.%I', v_table)::regclass
                  AND a.attname = key AND a.attnum > 0 AND NOT a.attisdropped
                  AND a.attgenerated = '')
        ) THEN
            RAISE EXCEPTION 'Unknown mutation column' USING ERRCODE = '22023';
        END IF;
        SELECT string_agg(format('%I', key), ', ' ORDER BY key),
               string_agg(format('r.%I', key), ', ' ORDER BY key),
               string_agg(format('%I = r.%I', key, key), ', ' ORDER BY key)
                  FILTER (WHERE NOT (key = ANY(v_keys)) AND key NOT IN ('id','created_at'))
        INTO v_columns, v_values, v_updates
        FROM jsonb_object_keys(v_row) AS k(key);
        SELECT string_agg(format('t.%I = r.%I', key, key), ' AND ')
        INTO v_where FROM unnest(v_keys) AS k(key);

        IF v_expected = 0 THEN
            EXECUTE format('INSERT INTO public.%I (%s)
                SELECT %s FROM jsonb_populate_record(NULL::public.%I, $1) AS r
                ON CONFLICT DO NOTHING RETURNING revision',
                v_table, v_columns, v_values, v_table)
              INTO v_revision USING v_row;
        ELSE
            EXECUTE format('UPDATE public.%I AS t SET %s
                FROM jsonb_populate_record(NULL::public.%I, $1) AS r
                WHERE %s AND t.revision = $2 RETURNING t.revision',
                v_table, v_updates, v_table, v_where)
              INTO v_revision USING v_row, v_expected;
        END IF;
        GET DIAGNOSTICS v_count = ROW_COUNT;
        IF v_count <> 1 THEN
            RAISE SQLSTATE 'PT409' USING MESSAGE = 'Workspace mutation base is stale or row identity conflicts';
        END IF;
        v_result := v_result || jsonb_build_array(jsonb_build_object(
            'table', v_table, 'revision', v_revision));
    END LOOP;
    INSERT INTO axionex_private.sync_receipts(user_id, operation_id, fingerprint, result)
      VALUES (v_owner, p_operation_id, v_fingerprint, v_result);
    RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.axionex_commit_mutations(uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.axionex_commit_mutations(uuid,jsonb) TO authenticated;

-- Single statement under the caller's snapshot and existing owner RLS.
-- Tombstones are included so the client never guesses a missing base.
CREATE OR REPLACE FUNCTION public.axionex_read_paper_snapshot()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN auth.uid() = '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid
    AND lower(auth.jwt()->>'email') = 'cyberproggrame@gmail.com'
    AND auth.jwt()->'app_metadata'->'nexus_owner' = 'true'::jsonb THEN
    jsonb_build_object(
      'accounts', (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]'::jsonb) FROM public.paper_accounts a WHERE a.user_id = auth.uid()),
      'positions', (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb) FROM public.paper_positions p WHERE p.user_id = auth.uid()),
      'orders', (SELECT COALESCE(jsonb_agg(to_jsonb(o) ORDER BY o.id),'[]'::jsonb) FROM public.paper_orders o WHERE o.user_id = auth.uid()),
      'history', (SELECT COALESCE(jsonb_agg(to_jsonb(h) ORDER BY h.id),'[]'::jsonb) FROM public.paper_history h WHERE h.user_id = auth.uid())
    ) ELSE NULL END;
$$;
REVOKE ALL ON FUNCTION public.axionex_read_paper_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.axionex_read_paper_snapshot() TO authenticated;
