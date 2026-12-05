-- Stale-base quarantine (5 Dec 2026 — the A-030 zombie strike).
--
-- A queued op whose observed base is far behind the live row must
-- NEVER change the live row. The v2 merge was built for ordinary drift
-- (a few revisions: two tabs editing at once), but a zombie tab can sit
-- for days and then drain a delete or an all-defaults prefs snapshot
-- against a row that has moved hundreds of revisions since its base —
-- proven 3 Dec 2026: 40 drawings deleted and the preset blanked from a
-- stale non-NULL base (916 vs live 1453). Beyond the window the op is
-- not a concurrent edit; it is a replay of a dead past, so it is
-- quarantined whole (archived-loser) and the live row is untouched.
--
-- Rule (per op, after the current row is read, before the kind dispatch):
--   v_stale := base_content IS NOT NULL AND (current_revision - base) > window
--   window: STALE_WINDOW_PREFS = 25 for chart_preferences, STALE_WINDOW_ROWS = 50 else.
--   * Tombstone + stale base (or base NULL): do NOT delete. Quarantine
--     with reason 'stale-delete', full op content preserved, op log
--     'archived-loser', receipt archived-loser at the current revision
--     with the live content. The client NEVER auto-rebases a
--     stale-delete — the quarantined delete waits for the owner in the
--     preserved list.
--   * Upsert + stale base: do NOT merge. Same shape with reason
--     'stale-base', local_content = the op's full new content,
--     remote_content = the live content. The client rebases it (new op
--     id, base refreshed to the live revision, content refreshed from
--     the latest local store) and retries.
--   * Within the window: fast-path/merge unchanged. Base-NULL upserts:
--     the A-021/A-025 rules are unchanged (the stale predicate requires
--     a non-NULL base). Paper envelopes: unchanged (exact base equality,
--     whole-envelope archival on divergence — checked before the per-op
--     loop, so this gate never sees them). Row missing: unchanged.
--   * Already-tombstoned rows are exempt from the tombstone gate: a
--     tombstone against a row that is already gone deletes nothing, so
--     it stays the idempotent no-op — otherwise two tabs deleting the
--     same row would spam the preserved list with stale-deletes.
--
-- This file replaces the whole axionex_commit_mutations_v2 function
-- (SQL has no partial function replacement); the ONLY differences from
-- the v2 definition are the DECLARE constants and the gate block below.
-- The axionex_merge_* functions are NOT redefined here.
-- Idempotent: CREATE OR REPLACE + REVOKE/GRANT, safe to re-run.

CREATE OR REPLACE FUNCTION public.axionex_commit_mutations_v2(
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
    v_row_clean jsonb;
    v_table text;
    v_keys text[];
    v_columns text;
    v_values text;
    v_updates text;
    v_set text;
    v_where text;
    v_base bigint;
    v_base_content jsonb;
    v_kind text;
    v_hlc_ms bigint;
    v_hlc_counter integer;
    v_hlc_node text;
    v_revision bigint;
    v_count bigint;
    v_paper_account uuid;
    v_paper_count integer;
    v_is_paper_envelope boolean := false;
    v_paper_diverged boolean := false;
    v_current jsonb;
    v_current_revision bigint;
    v_current_deleted boolean;
    v_current_hlc_ms bigint;
    v_current_hlc_counter integer;
    v_current_hlc_node text;
    v_current_content jsonb;
    v_row_key text;
    v_new_content jsonb;
    v_merged jsonb;
    v_archived jsonb;
    v_loser jsonb;
    v_conflict_id uuid;
    v_first_conflict_id uuid;
    v_new_revision bigint;
    v_winner_ms bigint;
    v_winner_counter integer;
    v_winner_node text;
    v_op_wins boolean;
    v_result_kind text;
    v_result_revision bigint;
    v_result_ms bigint;
    v_result_counter integer;
    v_result_content jsonb;
    v_stale boolean := false;
    v_stale_window bigint := 0;
    v_stale_window_prefs constant bigint := 25;
    v_stale_window_rows constant bigint := 50;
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

    -- Serializes RPC writers, including concurrent receipt replay.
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

    -- Paper mutations must include their account first. All children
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
    v_is_paper_envelope := jsonb_array_length(p_operations) > 1
        AND v_paper_count = jsonb_array_length(p_operations);

    -- Paper atomicity: if ANY op in a multi-op envelope diverges from
    -- its base (or its row is tombstoned), the WHOLE envelope is
    -- archived and NOTHING is applied. Partially applying a financial
    -- transaction is worse than not applying it.
    IF v_is_paper_envelope THEN
        FOR v_op IN SELECT value FROM jsonb_array_elements(p_operations) LOOP
            v_table := v_op->>'table';
            v_row := v_op->'row';
            v_base := (v_op->>'base_revision')::bigint;
            v_current := public.axionex_sync_read_row(v_table, v_row);
            IF v_current IS NULL THEN
                IF v_base <> 0 THEN v_paper_diverged := true; END IF;
            ELSE
                IF (v_current->>'revision')::bigint <> v_base
                   OR (v_current->>'deleted_at') IS NOT NULL THEN
                    v_paper_diverged := true;
                END IF;
            END IF;
        END LOOP;
        IF v_paper_diverged THEN
            FOR v_op IN SELECT value FROM jsonb_array_elements(p_operations) LOOP
                v_table := v_op->>'table';
                v_row := v_op->'row';
                v_base := (v_op->>'base_revision')::bigint;
                v_base_content := CASE WHEN (v_op->'base_content') IS NULL
                                          OR (v_op->'base_content') = 'null'::jsonb
                                       THEN NULL ELSE v_op->'base_content' END;
                v_hlc_ms := (v_op->>'hlc_ms')::bigint;
                v_hlc_counter := (v_op->>'hlc_counter')::integer;
                v_hlc_node := v_op->>'hlc_node';
                v_row_key := public.axionex_sync_row_key(v_table, v_row);
                v_current := public.axionex_sync_read_row(v_table, v_row);
                v_current_revision := CASE WHEN v_current IS NULL THEN NULL ELSE (v_current->>'revision')::bigint END;
                v_current_content := CASE WHEN v_current IS NULL THEN NULL ELSE public.axionex_sync_content(v_table, v_current) END;
                INSERT INTO axionex_private.sync_conflicts
                    (user_id, table_name, row_key, field_key, local_content, remote_content, base_content,
                     local_revision, remote_revision, hlc_ms, hlc_counter, hlc_node, reason)
                  VALUES
                    (v_owner, v_table, v_row_key, NULL, p_operations, v_current_content, v_base_content,
                     v_base, v_current_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, 'paper-diverged')
                  RETURNING id INTO v_conflict_id;
                INSERT INTO axionex_private.sync_op_log
                    (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
                     hlc_ms, hlc_counter, hlc_node, result_revision, result)
                  VALUES
                    (p_operation_id, v_owner, v_table, v_row_key, v_op->>'kind', v_base, v_base_content,
                     public.axionex_sync_content(v_table, v_row),
                     v_hlc_ms, v_hlc_counter, v_hlc_node, v_current_revision, 'archived-loser');
                v_result := v_result || jsonb_build_array(jsonb_build_object(
                    'table', v_table,
                    'revision', COALESCE(v_current_revision, 0),
                    'hlc_ms', COALESCE((v_current->>'hlc_ms')::bigint, 0),
                    'hlc_counter', COALESCE((v_current->>'hlc_counter')::integer, 0),
                    'result', 'archived-loser',
                    'content', v_current_content,
                    'archived', true,
                    'archived_content', p_operations,
                    'archived_reason', 'paper-diverged',
                    'archived_id', v_conflict_id::text));
            END LOOP;
            INSERT INTO axionex_private.sync_receipts(user_id, operation_id, fingerprint, result)
              VALUES (v_owner, p_operation_id, v_fingerprint, v_result);
            RETURN v_result;
        END IF;
    END IF;

    FOR v_op IN SELECT value FROM jsonb_array_elements(p_operations) LOOP
        v_first_conflict_id := NULL;
        v_table := v_op->>'table';
        v_row := v_op->'row';
        IF jsonb_typeof(v_row) IS DISTINCT FROM 'object'
           OR jsonb_typeof(v_op->'base_revision') IS DISTINCT FROM 'number'
           OR (v_op->>'base_revision') !~ '^[0-9]+$'
           OR jsonb_typeof(v_op->'hlc_ms') IS DISTINCT FROM 'number'
           OR jsonb_typeof(v_op->'hlc_counter') IS DISTINCT FROM 'number'
           OR (v_op->>'kind') NOT IN ('upsert', 'tombstone') THEN
            RAISE EXCEPTION 'Invalid mutation row, base or kind' USING ERRCODE = '22023';
        END IF;
        v_base := (v_op->>'base_revision')::bigint;
        -- A JSON null base_content is the same as no base (base_uncertain):
        -- jsonb_build_object turns a SQL NULL into a JSON null, so the
        -- client can only ever send 'null'::jsonb for "no base".
        v_base_content := CASE WHEN (v_op->'base_content') IS NULL
                                  OR (v_op->'base_content') = 'null'::jsonb
                               THEN NULL ELSE v_op->'base_content' END;
        v_kind := v_op->>'kind';
        -- An upsert is a live write by definition: it must clear any
        -- tombstone on the row. The client sends deleted_at NULL for
        -- upserts, but a legacy envelope may omit the column entirely
        -- — and the UPDATE's SET list is built from the row's keys, so
        -- without this a resurrection would leave deleted_at set.
        -- Deletes are tombstone ops, never upserts, so no live delete
        -- is lost here; and content derivation strips deleted_at, so
        -- merge comparisons are unaffected.
        IF v_kind = 'upsert' THEN
            v_row := v_row || jsonb_build_object('deleted_at', NULL);
        END IF;
        v_hlc_ms := (v_op->>'hlc_ms')::bigint;
        v_hlc_counter := (v_op->>'hlc_counter')::integer;
        v_hlc_node := COALESCE(v_op->>'hlc_node', '');
        IF (v_row->>'user_id')::uuid IS DISTINCT FROM v_owner THEN
            RAISE EXCEPTION 'Cross-owner mutation rejected' USING ERRCODE = '42501';
        END IF;
        v_keys := public.axionex_sync_row_keys(v_table);
        IF v_keys IS NULL THEN
            RAISE EXCEPTION 'Unsupported mutation table' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (SELECT 1 FROM unnest(v_keys) AS k(key)
                   WHERE NOT (v_row ? key) OR v_row->key = 'null'::jsonb) THEN
            RAISE EXCEPTION 'Missing row identity' USING ERRCODE = '22023';
        END IF;
        IF v_table IN ('paper_positions','paper_orders','paper_history')
           AND (v_row->>'account_id')::uuid IS DISTINCT FROM v_paper_account THEN
            RAISE EXCEPTION 'Paper child belongs to a different account' USING ERRCODE = '22023';
        END IF;
        v_row_key := public.axionex_sync_row_key(v_table, v_row);
        IF v_row_key IS NULL THEN
            RAISE EXCEPTION 'Missing row identity' USING ERRCODE = '22023';
        END IF;

        -- The row minus server-assigned columns (the server assigns
        -- revision / HLC / last_op_id / last_device / updated_at).
        v_row_clean := v_row - ARRAY['revision','hlc_ms','hlc_counter','hlc_node','last_op_id','last_device','created_at','updated_at'];
        IF EXISTS (
            SELECT 1 FROM jsonb_object_keys(v_row_clean) AS k(key)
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
        FROM jsonb_object_keys(v_row_clean) AS k(key);
        SELECT string_agg(format('t.%I = r.%I', key, key), ' AND ')
        INTO v_where FROM unnest(v_keys) AS k(key);
        v_set := CASE WHEN v_updates IS NULL OR v_updates = '' THEN '' ELSE v_updates || ', ' END
            || 'revision = $2, hlc_ms = $3, hlc_counter = $4, hlc_node = $5, last_op_id = $6, last_device = $7, updated_at = now()';

        v_current := public.axionex_sync_read_row(v_table, v_row);
        v_new_content := public.axionex_sync_content(v_table, v_row);

        IF v_current IS NULL THEN
            IF v_kind = 'tombstone' THEN
                -- Deleting a row that is already gone: idempotent no-op.
                v_result_kind := 'applied';
                v_result_revision := 0;
                v_result_ms := 0;
                v_result_counter := 0;
                v_result_content := NULL;
            ELSE
                -- No row and base 0 (or a base for a row that never
                -- existed / was hard-deleted outside sync): insert at
                -- revision 1. The op's content is the latest intent.
                v_new_revision := 1;
                EXECUTE format(
                    'INSERT INTO public.%I (%s, revision, hlc_ms, hlc_counter, hlc_node, last_op_id, last_device, updated_at)
                     SELECT %s, $2, $3, $4, $5, $6, $7, now()
                     FROM jsonb_populate_record(NULL::public.%I, $1) AS r',
                    v_table, v_columns, v_values, v_table)
                  USING v_row_clean, v_new_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, p_operation_id, v_hlc_node;
                v_result_kind := 'applied';
                v_result_revision := 1;
                v_result_ms := v_hlc_ms;
                v_result_counter := v_hlc_counter;
                v_result_content := v_new_content;
            END IF;
        ELSE
            v_current_revision := (v_current->>'revision')::bigint;
            v_current_deleted := (v_current->>'deleted_at') IS NOT NULL;
            v_current_hlc_ms := COALESCE((v_current->>'hlc_ms')::bigint, 0);
            v_current_hlc_counter := COALESCE((v_current->>'hlc_counter')::integer, 0);
            v_current_hlc_node := COALESCE(v_current->>'hlc_node', '');
            v_current_content := public.axionex_sync_content(v_table, v_current);
            v_new_revision := v_current_revision + 1;
            -- Stale-base quarantine (see the header): a base this far
            -- behind the live row is a replay of a dead past, not a
            -- concurrent edit. Quarantine whole; the live row is
            -- untouched. Base-uncertain upserts (base_content NULL)
            -- skip this gate — the A-021/A-025 merge rules govern
            -- them. A tombstone with no observed base never deletes:
            -- a client that never saw the row must not delete it.
            -- An already-tombstoned row is exempt (nothing to delete).
            v_stale_window := CASE WHEN v_table = 'chart_preferences'
                THEN v_stale_window_prefs ELSE v_stale_window_rows END;
            v_stale := v_base_content IS NOT NULL
                AND (v_current_revision - v_base) > v_stale_window;
            IF v_kind = 'tombstone' AND NOT v_current_deleted
               AND (v_stale OR v_base_content IS NULL) THEN
                INSERT INTO axionex_private.sync_conflicts
                    (user_id, table_name, row_key, field_key, local_content, remote_content, base_content,
                     local_revision, remote_revision, hlc_ms, hlc_counter, hlc_node, reason)
                  VALUES
                    (v_owner, v_table, v_row_key, NULL, v_new_content, v_current_content, v_base_content,
                     v_base, v_current_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, 'stale-delete')
                  RETURNING id INTO v_conflict_id;
                v_result_kind := 'archived-loser';
                v_result_revision := v_current_revision;
                v_result_ms := v_current_hlc_ms;
                v_result_counter := v_current_hlc_counter;
                v_result_content := v_current_content;
                v_result := v_result || jsonb_build_array(jsonb_build_object(
                    'table', v_table, 'revision', v_result_revision,
                    'hlc_ms', v_result_ms, 'hlc_counter', v_result_counter,
                    'result', v_result_kind, 'content', v_result_content,
                    'archived', true, 'archived_content', v_new_content,
                    'archived_reason', 'stale-delete', 'archived_id', v_conflict_id::text));
                INSERT INTO axionex_private.sync_op_log
                    (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
                     hlc_ms, hlc_counter, hlc_node, result_revision, result)
                  VALUES
                    (p_operation_id, v_owner, v_table, v_row_key, v_kind, v_base, v_base_content, v_new_content,
                     v_hlc_ms, v_hlc_counter, v_hlc_node, v_result_revision, v_result_kind);
                CONTINUE;
            END IF;
            IF v_kind = 'upsert' AND v_stale THEN
                INSERT INTO axionex_private.sync_conflicts
                    (user_id, table_name, row_key, field_key, local_content, remote_content, base_content,
                     local_revision, remote_revision, hlc_ms, hlc_counter, hlc_node, reason)
                  VALUES
                    (v_owner, v_table, v_row_key, NULL, v_new_content, v_current_content, v_base_content,
                     v_base, v_current_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, 'stale-base')
                  RETURNING id INTO v_conflict_id;
                v_result_kind := 'archived-loser';
                v_result_revision := v_current_revision;
                v_result_ms := v_current_hlc_ms;
                v_result_counter := v_current_hlc_counter;
                v_result_content := v_current_content;
                v_result := v_result || jsonb_build_array(jsonb_build_object(
                    'table', v_table, 'revision', v_result_revision,
                    'hlc_ms', v_result_ms, 'hlc_counter', v_result_counter,
                    'result', v_result_kind, 'content', v_result_content,
                    'archived', true, 'archived_content', v_new_content,
                    'archived_reason', 'stale-base', 'archived_id', v_conflict_id::text));
                INSERT INTO axionex_private.sync_op_log
                    (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
                     hlc_ms, hlc_counter, hlc_node, result_revision, result)
                  VALUES
                    (p_operation_id, v_owner, v_table, v_row_key, v_kind, v_base, v_base_content, v_new_content,
                     v_hlc_ms, v_hlc_counter, v_hlc_node, v_result_revision, v_result_kind);
                CONTINUE;
            END IF;
            IF v_kind = 'tombstone' THEN
                IF v_current_deleted THEN
                    -- Already tombstoned: idempotent, revision unchanged.
                    v_result_kind := 'applied';
                    v_result_revision := v_current_revision;
                    v_result_ms := v_current_hlc_ms;
                    v_result_counter := v_current_hlc_counter;
                    v_result_content := v_current_content;
                ELSE
                    EXECUTE format(
                        'UPDATE public.%I AS t SET deleted_at = now(), revision = $2, hlc_ms = $3, hlc_counter = $4, hlc_node = $5, last_op_id = $6, last_device = $7, updated_at = now()
                         FROM jsonb_populate_record(NULL::public.%I, $1) AS r WHERE %s',
                        v_table, v_table, v_where)
                      USING v_row, v_new_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, p_operation_id, v_hlc_node;
                    -- The tombstone wins, but the displaced live version is
                    -- the loser when it differs from the op's base: archive
                    -- it like the merge win path (the TS mirror does the
                    -- same — mergeRowContent archives on this path).
                    -- remote_content is the tombstoned row's content, the
                    -- same convention as the edit-vs-delete branch below
                    -- (the winner is the deletion; the row still carries
                    -- its last content) — and the same value the receipt
                    -- mirror records, so the receipt echo and the server
                    -- row agree.
                    IF v_current_content IS DISTINCT FROM v_base_content THEN
                        INSERT INTO axionex_private.sync_conflicts
                            (user_id, table_name, row_key, field_key, local_content, remote_content, base_content,
                             local_revision, remote_revision, hlc_ms, hlc_counter, hlc_node, reason)
                          VALUES
                            (v_owner, v_table, v_row_key, NULL, v_current_content, v_current_content, v_base_content,
                             v_current_revision, v_new_revision, v_current_hlc_ms, v_current_hlc_counter, v_current_hlc_node, 'edit-vs-delete')
                          RETURNING id INTO v_conflict_id;
                        v_result_kind := 'applied';
                        v_result_revision := v_new_revision;
                        v_result_ms := v_hlc_ms;
                        v_result_counter := v_hlc_counter;
                        v_result_content := v_current_content;
                        v_result := v_result || jsonb_build_array(jsonb_build_object(
                            'table', v_table, 'revision', v_result_revision,
                            'hlc_ms', v_result_ms, 'hlc_counter', v_result_counter,
                            'result', v_result_kind, 'content', v_result_content,
                            'archived', true, 'archived_content', v_current_content,
                            'archived_reason', 'edit-vs-delete', 'archived_id', v_conflict_id::text));
                        INSERT INTO axionex_private.sync_op_log
                            (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
                             hlc_ms, hlc_counter, hlc_node, result_revision, result)
                          VALUES
                            (p_operation_id, v_owner, v_table, v_row_key, v_kind, v_base, v_base_content, v_new_content,
                             v_hlc_ms, v_hlc_counter, v_hlc_node, v_result_revision, v_result_kind);
                        CONTINUE;
                    END IF;
                    v_result_kind := 'applied';
                    v_result_revision := v_new_revision;
                    v_result_ms := v_hlc_ms;
                    v_result_counter := v_hlc_counter;
                    v_result_content := v_current_content;
                END IF;
            ELSIF v_current_deleted THEN
                -- Edit vs delete: a PURE RESTORE resurrects the row, a
                -- divergent edit loses to the tombstone. A restore
                -- re-sends the row's prior content with a fresh HLC
                -- stamped after the delete was acked (an undo issued
                -- after the delete): when its HLC is strictly newer
                -- than the delete's AND its content is identical to
                -- the tombstoned content, it is causally newer than
                -- the delete and resurrects the row (revision +1,
                -- deleted_at cleared, HLC = the op's stamp). Nothing
                -- is displaced — the content is unchanged — so nothing
                -- is archived. Any other edit against a tombstone (a
                -- divergent edit, or a restore stamped before the
                -- delete) loses: the tombstone stands and the edited
                -- version is archived for review (Restore-as-copy can
                -- bring it back). A stale queued save still never
                -- resurrects a row deleted elsewhere.
                IF (v_hlc_ms, v_hlc_counter, v_hlc_node) > (v_current_hlc_ms, v_current_hlc_counter, v_current_hlc_node)
                   AND v_new_content IS NOT DISTINCT FROM v_current_content THEN
                    -- Resurrection: the generic UPDATE writes the op's
                    -- content (identical to the tombstoned row's) and
                    -- — the upsert row carries deleted_at NULL
                    -- (normalised above) — clears the tombstone.
                    EXECUTE format(
                        'UPDATE public.%I AS t SET %s FROM jsonb_populate_record(NULL::public.%I, $1) AS r WHERE %s',
                        v_table, v_set, v_table, v_where)
                      USING v_row_clean, v_new_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, p_operation_id, v_hlc_node;
                    v_result_kind := 'applied';
                    v_result_revision := v_new_revision;
                    v_result_ms := v_hlc_ms;
                    v_result_counter := v_hlc_counter;
                    v_result_content := v_new_content;
                    -- Fall through to the shared op-log + receipt tail
                    -- (no archive: a pure restore displaces nothing).
                ELSE
                INSERT INTO axionex_private.sync_conflicts
                    (user_id, table_name, row_key, field_key, local_content, remote_content, base_content,
                     local_revision, remote_revision, hlc_ms, hlc_counter, hlc_node, reason)
                  VALUES
                    (v_owner, v_table, v_row_key, NULL, v_new_content, v_current_content, v_base_content,
                     v_base, v_current_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, 'edit-vs-delete')
                  RETURNING id INTO v_conflict_id;
                v_result_kind := 'archived-loser';
                v_result_revision := v_current_revision;
                v_result_ms := v_current_hlc_ms;
                v_result_counter := v_current_hlc_counter;
                v_result_content := v_current_content;
                v_result := v_result || jsonb_build_array(jsonb_build_object(
                    'table', v_table, 'revision', v_result_revision,
                    'hlc_ms', v_result_ms, 'hlc_counter', v_result_counter,
                    'result', v_result_kind, 'content', v_result_content,
                    'archived', true, 'archived_content', v_new_content,
                    'archived_reason', 'edit-vs-delete', 'archived_id', v_conflict_id::text));
                INSERT INTO axionex_private.sync_op_log
                    (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
                     hlc_ms, hlc_counter, hlc_node, result_revision, result)
                  VALUES
                    (p_operation_id, v_owner, v_table, v_row_key, v_kind, v_base, v_base_content, v_new_content,
                     v_hlc_ms, v_hlc_counter, v_hlc_node, v_result_revision, v_result_kind);
                CONTINUE;
                END IF;
            ELSIF v_current_revision = v_base THEN
                -- Fast path: the base is current, apply and advance once.
                EXECUTE format(
                    'UPDATE public.%I AS t SET %s FROM jsonb_populate_record(NULL::public.%I, $1) AS r WHERE %s',
                    v_table, v_set, v_table, v_where)
                  USING v_row_clean, v_new_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, p_operation_id, v_hlc_node;
                v_result_kind := 'applied';
                v_result_revision := v_new_revision;
                v_result_ms := v_hlc_ms;
                v_result_counter := v_hlc_counter;
                v_result_content := v_new_content;
            ELSE
                -- Merge path: the base is stale. Never a rejection.
                IF v_table = 'chart_preferences' THEN
                    SELECT * INTO v_merged, v_archived FROM public.axionex_merge_prefs_keys(
                        v_base_content,
                        v_row->'prefs',
                        v_current->'prefs',
                        v_hlc_ms, v_hlc_counter, v_hlc_node,
                        v_current_hlc_ms, v_current_hlc_counter, v_current_hlc_node);
                    IF v_merged IS NOT DISTINCT FROM (v_current->'prefs') AND jsonb_array_length(v_archived) = 0 THEN
                        -- The op's changes are already live: no-op ack.
                        v_result_kind := 'applied';
                        v_result_revision := v_current_revision;
                        v_result_ms := v_current_hlc_ms;
                        v_result_counter := v_current_hlc_counter;
                        v_result_content := v_current_content;
                    ELSE
                        v_op_wins := (v_hlc_ms, v_hlc_counter, v_hlc_node) >= (v_current_hlc_ms, v_current_hlc_counter, v_current_hlc_node);
                        v_winner_ms := CASE WHEN v_op_wins THEN v_hlc_ms ELSE v_current_hlc_ms END;
                        v_winner_counter := CASE WHEN v_op_wins THEN v_hlc_counter ELSE v_current_hlc_counter END;
                        v_winner_node := CASE WHEN v_op_wins THEN v_hlc_node ELSE v_current_hlc_node END;
                        v_row_clean := v_row_clean || jsonb_build_object('prefs', v_merged);
                        EXECUTE format(
                            'UPDATE public.%I AS t SET %s FROM jsonb_populate_record(NULL::public.%I, $1) AS r WHERE %s',
                            v_table, v_set, v_table, v_where)
                          USING v_row_clean, v_new_revision, v_winner_ms, v_winner_counter, v_winner_node, p_operation_id, v_winner_node;
                        FOR v_loser IN SELECT value FROM jsonb_array_elements(v_archived) LOOP
                            INSERT INTO axionex_private.sync_conflicts
                                (user_id, table_name, row_key, field_key, local_content, remote_content, base_content,
                                 local_revision, remote_revision, hlc_ms, hlc_counter, hlc_node, reason)
                              VALUES
                                (v_owner, v_table, v_row_key, v_loser->>'field_key', v_loser->'content',
                                 jsonb_build_object(v_loser->>'field_key', v_merged->(v_loser->>'field_key')),
                                 CASE WHEN v_base_content IS NULL THEN NULL
                                      ELSE jsonb_build_object(v_loser->>'field_key', v_base_content->(v_loser->>'field_key')) END,
                                 v_base, v_current_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, v_loser->>'reason')
                              RETURNING id INTO v_conflict_id;
                            -- The receipt echoes the FIRST archived loser
                            -- (the client pulls the full archive on refresh).
                            IF v_first_conflict_id IS NULL THEN v_first_conflict_id := v_conflict_id; END IF;
                        END LOOP;
                        v_result_kind := CASE WHEN jsonb_array_length(v_archived) > 0 THEN 'merged' ELSE 'applied' END;
                        v_result_revision := v_new_revision;
                        v_result_ms := v_winner_ms;
                        v_result_counter := v_winner_counter;
                        v_result_content := v_merged;
                        v_result := v_result || jsonb_build_array(jsonb_build_object(
                            'table', v_table, 'revision', v_result_revision,
                            'hlc_ms', v_result_ms, 'hlc_counter', v_result_counter,
                            'result', v_result_kind, 'content', v_result_content,
                            'archived', jsonb_array_length(v_archived) > 0,
                            'archived_content', CASE WHEN jsonb_array_length(v_archived) > 0 THEN (v_archived->0->'content') ELSE NULL END,
                            'archived_reason', CASE WHEN jsonb_array_length(v_archived) > 0 THEN (v_archived->0->>'reason') ELSE NULL END,
                            'archived_field_key', CASE WHEN jsonb_array_length(v_archived) > 0 THEN (v_archived->0->>'field_key') ELSE NULL END,
                            'archived_id', v_first_conflict_id::text));
                        INSERT INTO axionex_private.sync_op_log
                            (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
                             hlc_ms, hlc_counter, hlc_node, result_revision, result)
                          VALUES
                            (p_operation_id, v_owner, v_table, v_row_key, v_kind, v_base, v_base_content, v_new_content,
                             v_hlc_ms, v_hlc_counter, v_hlc_node, v_result_revision, v_result_kind);
                        CONTINUE;
                    END IF;
                ELSE
                    -- Drawings: per-field 3-way merge against the base
                    -- (the owner's decision: different fields union, same
                    -- field newer-HLC wins and the loser's field value is
                    -- archived). The other tables: per-row HLC-LWW.
                    IF v_table = 'drawings' AND jsonb_typeof(v_new_content) = 'object' AND jsonb_typeof(v_current_content) = 'object' THEN
                        SELECT * INTO v_merged, v_archived FROM public.axionex_merge_drawing_fields(
                            v_base_content,
                            v_new_content,
                            v_current_content,
                            v_hlc_ms, v_hlc_counter, v_hlc_node,
                            v_current_hlc_ms, v_current_hlc_counter, v_current_hlc_node);
                        IF v_merged IS NOT DISTINCT FROM v_current_content AND jsonb_array_length(v_archived) = 0 THEN
                            -- The op's changes are already live: no-op ack.
                            v_result_kind := 'applied';
                            v_result_revision := v_current_revision;
                            v_result_ms := v_current_hlc_ms;
                            v_result_counter := v_current_hlc_counter;
                            v_result_content := v_current_content;
                        ELSE
                            v_op_wins := (v_hlc_ms, v_hlc_counter, v_hlc_node) >= (v_current_hlc_ms, v_current_hlc_counter, v_current_hlc_node);
                            v_winner_ms := CASE WHEN v_op_wins THEN v_hlc_ms ELSE v_current_hlc_ms END;
                            v_winner_counter := CASE WHEN v_op_wins THEN v_hlc_counter ELSE v_current_hlc_counter END;
                            v_winner_node := CASE WHEN v_op_wins THEN v_hlc_node ELSE v_current_hlc_node END;
                            -- The live row is the merged union, not the op's row.
                            v_row_clean := v_row_clean || jsonb_build_object('drawing', v_merged);
                            IF v_merged IS DISTINCT FROM v_current_content THEN
                                EXECUTE format(
                                    'UPDATE public.%I AS t SET %s FROM jsonb_populate_record(NULL::public.%I, $1) AS r WHERE %s',
                                    v_table, v_set, v_table, v_where)
                                  USING v_row_clean, v_new_revision, v_winner_ms, v_winner_counter, v_winner_node, p_operation_id, v_winner_node;
                            END IF;
                            FOR v_loser IN SELECT value FROM jsonb_array_elements(v_archived) LOOP
                                -- One archive row per diverged field, carrying
                                -- the FULL losing drawing (field_key names the
                                -- field): Restore-as-copy needs a whole
                                -- drawing, and the receipt echoes the first
                                -- loser's full drawing below.
                                INSERT INTO axionex_private.sync_conflicts
                                    (user_id, table_name, row_key, field_key, local_content, remote_content, base_content,
                                     local_revision, remote_revision, hlc_ms, hlc_counter, hlc_node, reason)
                                  VALUES
                                    (v_owner, v_table, v_row_key, v_loser->>'field_key',
                                     CASE WHEN (v_loser->>'local_lost')::boolean THEN v_new_content ELSE v_current_content END,
                                     v_merged,
                                     v_base_content,
                                     v_base, v_current_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, v_loser->>'reason')
                                  RETURNING id INTO v_conflict_id;
                                -- The receipt echoes the FIRST archived loser
                                -- (the client pulls the full archive on refresh).
                                IF v_first_conflict_id IS NULL THEN v_first_conflict_id := v_conflict_id; END IF;
                            END LOOP;
                            v_result_kind := CASE WHEN jsonb_array_length(v_archived) = 0 THEN 'applied'
                                                 WHEN v_merged IS DISTINCT FROM v_current_content THEN 'merged'
                                                 ELSE 'archived-loser' END;
                            -- The op lost every field it changed: the live
                            -- row is untouched, revision stays.
                            v_result_revision := CASE WHEN v_merged IS DISTINCT FROM v_current_content THEN v_new_revision ELSE v_current_revision END;
                            v_result_ms := CASE WHEN v_merged IS DISTINCT FROM v_current_content THEN v_winner_ms ELSE v_current_hlc_ms END;
                            v_result_counter := CASE WHEN v_merged IS DISTINCT FROM v_current_content THEN v_winner_counter ELSE v_current_hlc_counter END;
                            v_result_content := v_merged;
                            v_result := v_result || jsonb_build_array(jsonb_build_object(
                                'table', v_table, 'revision', v_result_revision,
                                'hlc_ms', v_result_ms, 'hlc_counter', v_result_counter,
                                'result', v_result_kind, 'content', v_result_content,
                                'archived', jsonb_array_length(v_archived) > 0,
                                'archived_content', CASE WHEN jsonb_array_length(v_archived) > 0
                                    THEN (CASE WHEN (v_archived->0->>'local_lost')::boolean THEN v_new_content ELSE v_current_content END)
                                    ELSE NULL END,
                                'archived_reason', CASE WHEN jsonb_array_length(v_archived) > 0 THEN (v_archived->0->>'reason') ELSE NULL END,
                                'archived_field_key', CASE WHEN jsonb_array_length(v_archived) > 0 THEN (v_archived->0->>'field_key') ELSE NULL END,
                                'archived_id', v_first_conflict_id::text));
                            INSERT INTO axionex_private.sync_op_log
                                (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
                                 hlc_ms, hlc_counter, hlc_node, result_revision, result)
                              VALUES
                                (p_operation_id, v_owner, v_table, v_row_key, v_kind, v_base, v_base_content, v_new_content,
                                 v_hlc_ms, v_hlc_counter, v_hlc_node, v_result_revision, v_result_kind);
                            CONTINUE;
                        END IF;
                    ELSIF v_new_content IS NOT DISTINCT FROM v_current_content THEN
                        -- Both changed to identical content: take it, no conflict.
                        v_result_kind := 'applied';
                        v_result_revision := v_current_revision;
                        v_result_ms := v_current_hlc_ms;
                        v_result_counter := v_current_hlc_counter;
                        v_result_content := v_current_content;
                    ELSIF (v_hlc_ms, v_hlc_counter, v_hlc_node) >= (v_current_hlc_ms, v_current_hlc_counter, v_current_hlc_node) THEN
                        EXECUTE format(
                            'UPDATE public.%I AS t SET %s FROM jsonb_populate_record(NULL::public.%I, $1) AS r WHERE %s',
                            v_table, v_set, v_table, v_where)
                          USING v_row_clean, v_new_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, p_operation_id, v_hlc_node;
                        -- The op wins, but the displaced live version is
                        -- the loser and must be archived, same rule as the
                        -- lose path below. This RPC is the only place that
                        -- sees both versions at once: the winner's receipt
                        -- would otherwise carry no archive, and the other
                        -- tab's pull sees only "remote advanced past my
                        -- acked baseline", so without this insert the
                        -- displaced version would vanish from the
                        -- preserved record.
                        INSERT INTO axionex_private.sync_conflicts
                            (user_id, table_name, row_key, field_key, local_content, remote_content, base_content,
                             local_revision, remote_revision, hlc_ms, hlc_counter, hlc_node, reason)
                          VALUES
                            (v_owner, v_table, v_row_key, NULL, v_current_content, v_new_content, v_base_content,
                             v_current_revision, v_new_revision, v_current_hlc_ms, v_current_hlc_counter, v_current_hlc_node, 'same-row-both-edited')
                          RETURNING id INTO v_conflict_id;
                        v_result_kind := 'merged';
                        v_result_revision := v_new_revision;
                        v_result_ms := v_hlc_ms;
                        v_result_counter := v_hlc_counter;
                        v_result_content := v_new_content;
                        v_result := v_result || jsonb_build_array(jsonb_build_object(
                            'table', v_table, 'revision', v_result_revision,
                            'hlc_ms', v_result_ms, 'hlc_counter', v_result_counter,
                            'result', v_result_kind, 'content', v_result_content,
                            'archived', true, 'archived_content', v_current_content,
                            'archived_reason', 'same-row-both-edited', 'archived_id', v_conflict_id::text));
                        INSERT INTO axionex_private.sync_op_log
                            (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
                             hlc_ms, hlc_counter, hlc_node, result_revision, result)
                          VALUES
                            (p_operation_id, v_owner, v_table, v_row_key, v_kind, v_base, v_base_content, v_new_content,
                             v_hlc_ms, v_hlc_counter, v_hlc_node, v_result_revision, v_result_kind);
                        CONTINUE;
                    ELSE
                        INSERT INTO axionex_private.sync_conflicts
                            (user_id, table_name, row_key, field_key, local_content, remote_content, base_content,
                             local_revision, remote_revision, hlc_ms, hlc_counter, hlc_node, reason)
                          VALUES
                            (v_owner, v_table, v_row_key, NULL, v_new_content, v_current_content, v_base_content,
                             v_base, v_current_revision, v_hlc_ms, v_hlc_counter, v_hlc_node, 'same-row-both-edited')
                          RETURNING id INTO v_conflict_id;
                        v_result_kind := 'archived-loser';
                        v_result_revision := v_current_revision;
                        v_result_ms := v_current_hlc_ms;
                        v_result_counter := v_current_hlc_counter;
                        v_result_content := v_current_content;
                        v_result := v_result || jsonb_build_array(jsonb_build_object(
                            'table', v_table, 'revision', v_result_revision,
                            'hlc_ms', v_result_ms, 'hlc_counter', v_result_counter,
                            'result', v_result_kind, 'content', v_result_content,
                            'archived', true, 'archived_content', v_new_content,
                            'archived_reason', 'same-row-both-edited', 'archived_id', v_conflict_id::text));
                        INSERT INTO axionex_private.sync_op_log
                            (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
                             hlc_ms, hlc_counter, hlc_node, result_revision, result)
                          VALUES
                            (p_operation_id, v_owner, v_table, v_row_key, v_kind, v_base, v_base_content, v_new_content,
                             v_hlc_ms, v_hlc_counter, v_hlc_node, v_result_revision, v_result_kind);
                        CONTINUE;
                    END IF;
                END IF;
            END IF;
        END IF;
        INSERT INTO axionex_private.sync_op_log
            (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
             hlc_ms, hlc_counter, hlc_node, result_revision, result)
          VALUES
            (p_operation_id, v_owner, v_table, v_row_key, v_kind, v_base, v_base_content, v_new_content,
             v_hlc_ms, v_hlc_counter, v_hlc_node, v_result_revision, v_result_kind);
        v_result := v_result || jsonb_build_array(jsonb_build_object(
            'table', v_table, 'revision', v_result_revision,
            'hlc_ms', v_result_ms, 'hlc_counter', v_result_counter,
            'result', v_result_kind, 'content', v_result_content));
    END LOOP;
    INSERT INTO axionex_private.sync_receipts(user_id, operation_id, fingerprint, result)
      VALUES (v_owner, p_operation_id, v_fingerprint, v_result);
    RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.axionex_commit_mutations_v2(uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.axionex_commit_mutations_v2(uuid,jsonb) TO authenticated;
