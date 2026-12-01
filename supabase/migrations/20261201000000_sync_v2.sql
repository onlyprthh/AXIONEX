-- Sync v2: server-serialized op-log with idempotent receipts and
-- deterministic per-scope merge.
--
-- WHAT CHANGED (see docs/sync-architecture.md for the full note):
--  * `revision` is SERVER-ASSIGNED ONLY (revision = previous + 1,
--    computed inside axionex_commit_mutations_v2 under the row lock).
--    The client never sends a revision to be stored.
--  * Every revisioned table gains HLC ordering metadata (hlc_ms,
--    hlc_counter, hlc_node) plus last_op_id / last_device.
--  * New tables axionex_private.sync_op_log (the op log) and
--    axionex_private.sync_conflicts (the preserve-BOTH store).
--  * axionex_commit_mutations_v2 replaces the v1 "stale base → PT409"
--    branch with a MERGE: per-key 3-way for chart_preferences,
--    per-FIELD 3-way for drawings (different fields union, same field
--    newer-HLC wins and the loser's field value is archived),
--    per-row newer-HLC-wins (loser archived) for the other tables,
--    whole-envelope archival (nothing applied) for a diverged
--    paper transaction. A stale base NEVER rejects.
--  * A stale-base tombstone archives the displaced live version
--    (edit-vs-delete) instead of deleting it silently.
--  * Edit vs delete RESURRECTS on a pure restore: an upsert that
--    re-sends the tombstoned row's content with a strictly newer HLC
--    (an undo issued after the delete was acked) clears the tombstone
--    instead of losing as edit-vs-delete. A divergent edit, or a
--    restore stamped before the delete, still loses to the tombstone.
--  * axionex_list_preserved lets a tab pull the server archive rows
--    (sync_conflicts is not PostgREST-exposed) on refresh.
--  * The nexus_guard_sync_revision trigger is dropped: it is the
--    mechanism that turned drift into a 409, and the v2 RPC is the
--    only write path.
--
-- STATUS: written as a file only. DO NOT APPLY without the owner's
-- approval (the cutover needs a Preview verification first).
-- Idempotent: safe to re-run (IF NOT EXISTS / CREATE OR REPLACE
-- throughout). The v1 function is left in place untouched until the
-- cutover is verified live, then dropped separately.
--
-- DEVIATIONS from the design brief (deliberate, documented):
--  * sync_op_log's primary key is (op_id, table_name, row_key), not a
--    bare op_id: a multi-op (paper) envelope shares one operation id
--    across rows, so a bare op_id PK cannot hold the envelope.
--  * paper_accounts is keyed by (user_id, label) — matching the
--    client's SYNC_ROW_KEYS fix — not the v1 (user_id, label, id).
--    `id` is a server-generated surrogate and is never updated by sync.
--  * axionex_log_discarded_op records a minimal row (no table/row_key):
--    the client only sends the operation id for a discard.

-- §1: HLC + last-op columns on all 15 revisioned tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'drawings', 'chart_preferences', 'watchlists', 'watchlist_favorites',
        'chart_templates', 'journal_entries', 'paper_accounts', 'paper_positions',
        'paper_orders', 'paper_history', 'alerts', 'workspaces',
        'indicator_settings', 'replay_configs', 'replay_profiles'
    ] LOOP
        EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS hlc_ms bigint NOT NULL DEFAULT 0', t);
        EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS hlc_counter integer NOT NULL DEFAULT 0', t);
        EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS hlc_node text NOT NULL DEFAULT %L', t, '');
        EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS last_op_id uuid', t);
        EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS last_device text', t);
    END LOOP;
END $$;

-- §1b: Drop the v1 guard trigger BEFORE the §2 backfill — the
-- backfill UPDATEs rows without changing revision, and the guard
-- (accept only NEW.revision > OLD.revision, else raise PT409) would
-- reject every backfilled row. The v2 RPC is the only writer from
-- here on, so the trigger has no job left. Verified: no other
-- references to nexus_guard_sync_revision exist in the repo.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'drawings', 'chart_preferences', 'watchlists', 'watchlist_favorites',
        'chart_templates', 'journal_entries', 'paper_accounts', 'paper_positions',
        'paper_orders', 'paper_history', 'alerts', 'workspaces',
        'indicator_settings', 'replay_configs', 'replay_profiles'
    ] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS nexus_guard_sync_revision ON public.%I', t);
    END LOOP;
END $$;
DROP FUNCTION IF EXISTS public.nexus_guard_sync_revision();

-- §2: Backfill HLC from updated_at (revision is NOT touched).
-- paper_history has no updated_at column, so fall back to created_at.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'drawings', 'chart_preferences', 'watchlists', 'watchlist_favorites',
        'chart_templates', 'journal_entries', 'paper_accounts', 'paper_positions',
        'paper_orders', 'paper_history', 'alerts', 'workspaces',
        'indicator_settings', 'replay_configs', 'replay_profiles'
    ] LOOP
        IF EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name = t AND column_name = 'updated_at') THEN
            EXECUTE format(
                'UPDATE public.%I SET hlc_ms = (extract(epoch FROM updated_at) * 1000)::bigint, hlc_node = %L WHERE hlc_ms = 0',
                t, 'backfill');
        ELSIF EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name = t AND column_name = 'created_at') THEN
            EXECUTE format(
                'UPDATE public.%I SET hlc_ms = (extract(epoch FROM created_at) * 1000)::bigint, hlc_node = %L WHERE hlc_ms = 0',
                t, 'backfill');
        END IF;
    END LOOP;
END $$;

-- §3: The op log and the preserve-BOTH store. RLS mirrors
-- axionex_private.sync_receipts exactly (owner UUID + email +
-- nexus_owner). SELECT for the owner; INSERT only via the RPC path
-- (the RPC runs SECURITY INVOKER as the owner, so the policy's
-- user_id = auth.uid() check is what gates it).
CREATE TABLE IF NOT EXISTS axionex_private.sync_op_log (
    op_id uuid NOT NULL,
    user_id uuid NOT NULL,
    table_name text NOT NULL,
    row_key text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('upsert', 'tombstone')),
    base_revision bigint NOT NULL,
    base_content jsonb,
    new_content jsonb NOT NULL,
    hlc_ms bigint NOT NULL DEFAULT 0,
    hlc_counter integer NOT NULL DEFAULT 0,
    hlc_node text NOT NULL DEFAULT '',
    result_revision bigint,
    result text CHECK (result IN ('applied', 'merged', 'archived-loser', 'duplicate', 'discarded-by-owner')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (op_id, table_name, row_key)
);
ALTER TABLE axionex_private.sync_op_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON axionex_private.sync_op_log FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA axionex_private TO authenticated;
GRANT SELECT, INSERT ON axionex_private.sync_op_log TO authenticated;
DROP POLICY IF EXISTS approved_owner_op_log ON axionex_private.sync_op_log;
CREATE POLICY approved_owner_op_log ON axionex_private.sync_op_log
    FOR ALL TO authenticated
    USING (user_id = (SELECT auth.uid())
        AND (SELECT auth.uid()) = '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid
        AND lower((SELECT auth.jwt())->>'email') = 'cyberproggrame@gmail.com'
        AND (SELECT auth.jwt())->'app_metadata'->'nexus_owner' = 'true'::jsonb)
    WITH CHECK (user_id = (SELECT auth.uid())
        AND (SELECT auth.uid()) = '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid
        AND lower((SELECT auth.jwt())->>'email') = 'cyberproggrame@gmail.com'
        AND (SELECT auth.jwt())->'app_metadata'->'nexus_owner' = 'true'::jsonb);

CREATE TABLE IF NOT EXISTS axionex_private.sync_conflicts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    table_name text NOT NULL,
    row_key text NOT NULL,
    field_key text,
    local_content jsonb,
    remote_content jsonb,
    base_content jsonb,
    local_revision bigint,
    remote_revision bigint,
    hlc_ms bigint NOT NULL DEFAULT 0,
    hlc_counter integer NOT NULL DEFAULT 0,
    hlc_node text NOT NULL DEFAULT '',
    reason text NOT NULL,
    status text NOT NULL DEFAULT 'preserved' CHECK (status IN ('preserved', 'restored', 'dismissed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    resolved_at timestamptz
);
ALTER TABLE axionex_private.sync_conflicts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON axionex_private.sync_conflicts FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA axionex_private TO authenticated;
GRANT SELECT, INSERT, UPDATE ON axionex_private.sync_conflicts TO authenticated;
DROP POLICY IF EXISTS approved_owner_conflicts ON axionex_private.sync_conflicts;
CREATE POLICY approved_owner_conflicts ON axionex_private.sync_conflicts
    FOR ALL TO authenticated
    USING (user_id = (SELECT auth.uid())
        AND (SELECT auth.uid()) = '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid
        AND lower((SELECT auth.jwt())->>'email') = 'cyberproggrame@gmail.com'
        AND (SELECT auth.jwt())->'app_metadata'->'nexus_owner' = 'true'::jsonb)
    WITH CHECK (user_id = (SELECT auth.uid())
        AND (SELECT auth.uid()) = '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid
        AND lower((SELECT auth.jwt())->>'email') = 'cyberproggrame@gmail.com'
        AND (SELECT auth.jwt())->'app_metadata'->'nexus_owner' = 'true'::jsonb);

CREATE INDEX IF NOT EXISTS sync_op_log_user_created_idx
    ON axionex_private.sync_op_log (user_id, created_at);
CREATE INDEX IF NOT EXISTS sync_conflicts_user_status_idx
    ON axionex_private.sync_conflicts (user_id, status, created_at);

-- (The guard trigger was dropped in §1b, before the backfill — see there.)

-- §5: Helpers and the v2 RPC.
--
-- Row identity per table (the v2 key). paper_accounts is (user_id,
-- label): `id` is a server-generated surrogate and is never part of
-- the sync identity — this matches the client's SYNC_ROW_KEYS fix.
CREATE OR REPLACE FUNCTION public.axionex_sync_row_keys(p_table text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE p_table
    WHEN 'drawings' THEN ARRAY['user_id','symbol','drawing_id']
    WHEN 'chart_preferences' THEN ARRAY['user_id','symbol']
    WHEN 'paper_accounts' THEN ARRAY['user_id','label']
    WHEN 'paper_positions' THEN ARRAY['user_id','id','account_id']
    WHEN 'paper_orders' THEN ARRAY['user_id','id','account_id']
    WHEN 'paper_history' THEN ARRAY['user_id','id','account_id']
    WHEN 'watchlists' THEN ARRAY['user_id','name']
    WHEN 'watchlist_favorites' THEN ARRAY['user_id','symbol']
    WHEN 'chart_templates' THEN ARRAY['user_id','name']
    WHEN 'journal_entries' THEN ARRAY['user_id','id']
    WHEN 'alerts' THEN ARRAY['user_id','id']
    WHEN 'workspaces' THEN ARRAY['user_id','name']
    WHEN 'indicator_settings' THEN ARRAY['user_id','symbol','indicator_id']
    WHEN 'replay_configs' THEN ARRAY['user_id','name']
    WHEN 'replay_profiles' THEN ARRAY['user_id','name']
    ELSE NULL
  END;
$$;

-- The scope string for a row (the client's scopeForTableRow, mirrored).
-- NULL when the row has no identity for its table.
CREATE OR REPLACE FUNCTION public.axionex_sync_row_key(p_table text, p_row jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN p_table = 'drawings' AND (p_row ? 'symbol') AND (p_row ? 'drawing_id')
      THEN 'drawing:' || (p_row->>'symbol') || ':' || (p_row->>'drawing_id')
    WHEN p_table = 'chart_preferences' AND (p_row ? 'symbol')
      THEN 'prefs:' || (p_row->>'symbol')
    WHEN p_table = 'paper_accounts' AND (p_row ? 'label')
      THEN 'paper_accounts:' || (p_row->>'label')
    WHEN p_table IN ('paper_positions','paper_orders','paper_history') AND (p_row ? 'id') AND (p_row ? 'account_id')
      THEN p_table || ':' || (p_row->>'id') || ':' || (p_row->>'account_id')
    WHEN p_table IN ('watchlists','chart_templates','replay_configs','replay_profiles','workspaces') AND (p_row ? 'name')
      THEN p_table || ':' || (p_row->>'name')
    WHEN p_table = 'watchlist_favorites' AND (p_row ? 'symbol')
      THEN 'watchlist_favorites:' || (p_row->>'symbol')
    WHEN p_table IN ('journal_entries','alerts') AND (p_row ? 'id')
      THEN p_table || ':' || (p_row->>'id')
    WHEN p_table = 'indicator_settings' AND (p_row ? 'symbol') AND (p_row ? 'indicator_id')
      THEN 'indicator_settings:' || (p_row->>'symbol') || ':' || (p_row->>'indicator_id')
    ELSE NULL
  END;
$$;

-- The merge content of a row (the client's contentForTableRow, mirrored):
-- the drawing jsonb for drawings, the prefs jsonb for chart_preferences,
-- and the whole row minus system columns (and minus `id` for the
-- name-keyed tables, whose `id` is a server surrogate).
CREATE OR REPLACE FUNCTION public.axionex_sync_content(p_table text, p_row jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN p_table = 'drawings' THEN p_row->'drawing'
    WHEN p_table = 'chart_preferences' THEN p_row->'prefs'
    WHEN p_table IN ('watchlists','chart_templates','replay_configs','replay_profiles','workspaces','paper_accounts')
      THEN p_row - ARRAY['revision','created_at','updated_at','deleted_at','hlc_ms','hlc_counter','hlc_node','last_op_id','last_device','id']
    ELSE p_row - ARRAY['revision','created_at','updated_at','deleted_at','hlc_ms','hlc_counter','hlc_node','last_op_id','last_device']
  END;
$$;

-- Read the current row for a (table, row) identity. NULL when no row.
CREATE OR REPLACE FUNCTION public.axionex_sync_read_row(p_table text, p_row jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    v_keys text[];
    v_where text;
    v_current jsonb;
BEGIN
    v_keys := public.axionex_sync_row_keys(p_table);
    IF v_keys IS NULL THEN RETURN NULL; END IF;
    SELECT string_agg(format('t.%I = r.%I', key, key), ' AND ')
      INTO v_where FROM unnest(v_keys) AS k(key);
    EXECUTE format('SELECT to_jsonb(t) FROM public.%I AS t, jsonb_populate_record(NULL::public.%I, $1) AS r WHERE %s',
        p_table, p_table, v_where)
      INTO v_current USING p_row;
    RETURN v_current;
END;
$$;

-- Per-key 3-way merge for chart_preferences (the client's
-- mergePrefsKeys / mergePrefsKeysUncertainBase, mirrored).
-- p_base NULL means base_uncertain: per-key LWW by HLC, union for
-- one-sided keys, and any key the local side overwrote unseen is
-- archived with reason 'dead-letter-replay'.
-- Returns the merged prefs and a jsonb array of archived losers:
-- [{field_key, content: {key: losing value}, reason}].
-- A loser's value is JSON null (not absent) when the losing side had
-- deleted the key; the TS mirror drops such a key from the archived
-- object instead. The field_key + reason are identical either way.
CREATE OR REPLACE FUNCTION public.axionex_merge_prefs_keys(
    p_base jsonb,
    p_local jsonb,
    p_remote jsonb,
    p_local_ms bigint, p_local_counter integer, p_local_node text,
    p_remote_ms bigint, p_remote_counter integer, p_remote_node text,
    OUT o_merged jsonb,
    OUT o_archived jsonb
) LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    v_key text;
    v_b jsonb;
    v_l jsonb;
    v_r jsonb;
    v_local_wins boolean;
BEGIN
    o_merged := '{}'::jsonb;
    o_archived := '[]'::jsonb;
    v_local_wins := (p_local_ms, p_local_counter, p_local_node) >= (p_remote_ms, p_remote_counter, p_remote_node);
    FOR v_key IN
        SELECT DISTINCT k FROM (
            SELECT jsonb_object_keys(COALESCE(p_base, '{}'::jsonb)) AS k
            UNION SELECT jsonb_object_keys(COALESCE(p_local, '{}'::jsonb))
            UNION SELECT jsonb_object_keys(COALESCE(p_remote, '{}'::jsonb))
        ) s
    LOOP
        v_b := CASE WHEN p_base IS NOT NULL AND (p_base ? v_key) THEN p_base->v_key ELSE NULL END;
        v_l := CASE WHEN p_local ? v_key THEN p_local->v_key ELSE NULL END;
        v_r := CASE WHEN p_remote ? v_key THEN p_remote->v_key ELSE NULL END;
        IF v_l IS NOT DISTINCT FROM v_r THEN
            IF v_l IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_l); END IF;
            CONTINUE;
        END IF;
        IF p_base IS NULL THEN
            IF v_l IS NULL THEN
                o_merged := o_merged || jsonb_build_object(v_key, v_r);
            ELSIF v_r IS NULL THEN
                o_merged := o_merged || jsonb_build_object(v_key, v_l);
            ELSIF v_local_wins THEN
                o_merged := o_merged || jsonb_build_object(v_key, v_l);
                o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_r), 'reason', 'dead-letter-replay'));
            ELSE
                o_merged := o_merged || jsonb_build_object(v_key, v_r);
                o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_l), 'reason', 'dead-letter-replay'));
            END IF;
            CONTINUE;
        END IF;
        IF v_l IS NOT DISTINCT FROM v_b THEN
            IF v_r IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_r); END IF;
            CONTINUE;
        END IF;
        IF v_r IS NOT DISTINCT FROM v_b THEN
            IF v_l IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_l); END IF;
            CONTINUE;
        END IF;
        IF v_local_wins THEN
            IF v_l IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_l); END IF;
            o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_r), 'reason', 'same-prefs-key-both-edited'));
        ELSE
            IF v_r IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_r); END IF;
            o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_l), 'reason', 'same-prefs-key-both-edited'));
        END IF;
    END LOOP;
END;
$$;

-- Per-field 3-way merge for drawings (the client's
-- mergeDrawingFields, mirrored). The owner's decision: fields changed
-- on only one side union; a field changed on both sides to different
-- values goes to the newer-HLC side, and the loser's field value is
-- archived. Returns the merged drawing and a jsonb array of archived
-- field losers:
-- [{field_key, content: {key: losing value}, reason, local_lost}].
-- `local_lost` tells the caller which full version lost the field, so
-- the sync_conflicts row can carry the FULL losing drawing (with
-- field_key naming the field): Restore-as-copy needs a whole drawing
-- to re-insert, and the review UI shows both versions. The receipt
-- echoes the first loser's full drawing, like the prefs branch echoes
-- the first loser's key/value.
-- p_base NULL means base_uncertain: per-field LWW by HLC, union for
-- one-sided fields, and any field the local side overwrote unseen is
-- archived with reason 'dead-letter-replay' (same provenance as prefs).
CREATE OR REPLACE FUNCTION public.axionex_merge_drawing_fields(
    p_base jsonb,
    p_local jsonb,
    p_remote jsonb,
    p_local_ms bigint, p_local_counter integer, p_local_node text,
    p_remote_ms bigint, p_remote_counter integer, p_remote_node text,
    OUT o_merged jsonb,
    OUT o_archived jsonb
) LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    v_key text;
    v_b jsonb;
    v_l jsonb;
    v_r jsonb;
    v_local_wins boolean;
BEGIN
    o_merged := '{}'::jsonb;
    o_archived := '[]'::jsonb;
    v_local_wins := (p_local_ms, p_local_counter, p_local_node) >= (p_remote_ms, p_remote_counter, p_remote_node);
    FOR v_key IN
        SELECT DISTINCT k FROM (
            SELECT jsonb_object_keys(COALESCE(p_base, '{}'::jsonb)) AS k
            UNION SELECT jsonb_object_keys(COALESCE(p_local, '{}'::jsonb))
            UNION SELECT jsonb_object_keys(COALESCE(p_remote, '{}'::jsonb))
        ) s
    LOOP
        v_b := CASE WHEN p_base IS NOT NULL AND (p_base ? v_key) THEN p_base->v_key ELSE NULL END;
        v_l := CASE WHEN p_local ? v_key THEN p_local->v_key ELSE NULL END;
        v_r := CASE WHEN p_remote ? v_key THEN p_remote->v_key ELSE NULL END;
        IF v_l IS NOT DISTINCT FROM v_r THEN
            IF v_l IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_l); END IF;
            CONTINUE;
        END IF;
        IF p_base IS NULL THEN
            IF v_l IS NULL THEN
                o_merged := o_merged || jsonb_build_object(v_key, v_r);
            ELSIF v_r IS NULL THEN
                o_merged := o_merged || jsonb_build_object(v_key, v_l);
            ELSIF v_local_wins THEN
                o_merged := o_merged || jsonb_build_object(v_key, v_l);
                o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_r), 'reason', 'dead-letter-replay', 'local_lost', false));
            ELSE
                o_merged := o_merged || jsonb_build_object(v_key, v_r);
                o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_l), 'reason', 'dead-letter-replay', 'local_lost', true));
            END IF;
            CONTINUE;
        END IF;
        IF v_l IS NOT DISTINCT FROM v_b THEN
            IF v_r IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_r); END IF;
            CONTINUE;
        END IF;
        IF v_r IS NOT DISTINCT FROM v_b THEN
            IF v_l IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_l); END IF;
            CONTINUE;
        END IF;
        IF v_local_wins THEN
            IF v_l IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_l); END IF;
            o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_r), 'reason', 'same-field-both-edited', 'local_lost', false));
        ELSE
            IF v_r IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_r); END IF;
            o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_l), 'reason', 'same-field-both-edited', 'local_lost', true));
        END IF;
    END LOOP;
END;
$$;

-- One transaction, server-assigned revisions, durable replay receipts.
-- A stale base MERGES instead of raising PT409: per-key 3-way for
-- chart_preferences, per-field 3-way for drawings, per-row
-- newer-HLC-wins (loser archived) for the other tables,
-- whole-envelope archival (nothing applied) for a diverged paper
-- transaction. The caller must capture the base from the state
-- actually edited, not from a local counter.
-- Op shape (v2): {table, row, kind ('upsert'|'tombstone'),
-- base_revision, base_content (NULL = base_uncertain), hlc_ms,
-- hlc_counter, hlc_node}. The client never sends a revision to store
-- and never sends new_content separately: the server derives the
-- content from the row (axionex_sync_content).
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

-- The client reports an explicit owner discard (the only exit from the
-- journal besides a server ack). Minimal record: the client only sends
-- the operation id, so there is no table/row to log.
CREATE OR REPLACE FUNCTION public.axionex_log_discarded_op(p_operation_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    v_owner uuid := auth.uid();
    v_claims jsonb := auth.jwt();
BEGIN
    IF v_owner IS DISTINCT FROM '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid
       OR lower(v_claims->>'email') IS DISTINCT FROM 'cyberproggrame@gmail.com'
       OR v_claims->'app_metadata'->'nexus_owner' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'Verified workspace owner required' USING ERRCODE = '42501';
    END IF;
    IF p_operation_id IS NULL THEN
        RAISE EXCEPTION 'Invalid operation id' USING ERRCODE = '22023';
    END IF;
    INSERT INTO axionex_private.sync_op_log
        (op_id, user_id, table_name, row_key, kind, base_revision, base_content, new_content,
         hlc_ms, hlc_counter, hlc_node, result_revision, result)
      VALUES
        (p_operation_id, v_owner, '', '', 'upsert', 0, NULL, '{}'::jsonb,
         0, 0, '', NULL, 'discarded-by-owner')
      ON CONFLICT (op_id, table_name, row_key) DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION public.axionex_log_discarded_op(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.axionex_log_discarded_op(uuid) TO authenticated;

-- Pull the preserved archive. sync_conflicts is NOT PostgREST-exposed,
-- so a tab that never drained the winning op can only see server
-- archive rows through this RPC — the receipt echo reaches only the
-- tab that drained the op. Returns the owner's rows with status
-- 'preserved', newest first (capped at 500). The client merges them
-- into its local mirror on refresh (see syncPreservedFromServer); a
-- locally dismissed/restored entry is never undone by a pull, because
-- Dismiss/Restore are local-only today and the server rows always say
-- 'preserved'.
CREATE OR REPLACE FUNCTION public.axionex_list_preserved()
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    v_owner uuid := auth.uid();
    v_claims jsonb := auth.jwt();
BEGIN
    IF v_owner IS DISTINCT FROM '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid
       OR lower(v_claims->>'email') IS DISTINCT FROM 'cyberproggrame@gmail.com'
       OR v_claims->'app_metadata'->'nexus_owner' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'Verified workspace owner required' USING ERRCODE = '42501';
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(to_jsonb(t) ORDER BY t.created_at DESC)
        FROM (
            SELECT id, table_name, row_key, field_key, local_content, remote_content,
                   base_content, local_revision, remote_revision, reason, status,
                   created_at, resolved_at
              FROM axionex_private.sync_conflicts
             WHERE user_id = v_owner AND status = 'preserved'
             ORDER BY created_at DESC
             LIMIT 500
        ) t
    ), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.axionex_list_preserved() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.axionex_list_preserved() TO authenticated;
