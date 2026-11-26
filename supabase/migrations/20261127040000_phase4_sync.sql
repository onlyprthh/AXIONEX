-- Phase 4 sync engine (Nexus): revision + tombstone columns for the two
-- original tables, and the Realtime publication for all synced tables.
-- Applied via the Supabase Management API database query endpoint.
-- Idempotent: safe to re-run (ADD COLUMN IF NOT EXISTS guards, and the
-- publication block only adds tables that are not already members).
--
-- Additive only: no table is dropped, renamed, or re-columned, and no rows
-- are deleted. Existing drawings / chart_preferences rows get revision 1
-- and deleted_at NULL from the column defaults.
--
-- Why: Phase 2 gave the 13 new tables `revision` + `deleted_at` for
-- optimistic concurrency and soft-delete (tombstone) propagation, but the
-- two original tables were deliberately left untouched ("do NOT re-column
-- them"). Phase 4 extends the same treatment to them so drawings and prefs
-- get conflict detection and tombstone deletes like every other collection.
-- The Realtime publication lets the app subscribe to postgres_changes for
-- multi-device sync (the publication was empty before this migration).

-- ===========================================================================
-- A. revision + deleted_at on drawings and chart_preferences.
-- ===========================================================================

ALTER TABLE public.drawings
    ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 1;
ALTER TABLE public.drawings
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

ALTER TABLE public.chart_preferences
    ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 1;
ALTER TABLE public.chart_preferences
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE INDEX IF NOT EXISTS drawings_user_symbol_deleted_idx
    ON public.drawings (user_id, symbol, deleted_at);
CREATE INDEX IF NOT EXISTS chart_preferences_user_deleted_idx
    ON public.chart_preferences (user_id, deleted_at);

-- ===========================================================================
-- B. Realtime publication: every synced table, so postgres_changes fires.
--    Idempotent: only tables not already in the publication are added.
-- ===========================================================================

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'drawings', 'chart_preferences', 'watchlists', 'watchlist_favorites',
        'chart_templates', 'journal_entries', 'paper_accounts',
        'paper_positions', 'paper_orders', 'paper_history', 'alerts',
        'workspaces', 'indicator_settings', 'replay_configs', 'replay_profiles'
    ] LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = t
        ) THEN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
        END IF;
    END LOOP;
END $$;
