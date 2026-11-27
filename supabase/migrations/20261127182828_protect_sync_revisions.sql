-- Reject stale queued updates after PostgreSQL has locked the current row.
-- An exact retry is successful and retains the existing row and metadata.
CREATE OR REPLACE FUNCTION public.nexus_guard_sync_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    IF NEW.revision > OLD.revision THEN
        RETURN NEW;
    END IF;

    IF NEW.revision = OLD.revision
        AND (to_jsonb(NEW) - ARRAY['id', 'created_at', 'updated_at'])
          = (to_jsonb(OLD) - ARRAY['id', 'created_at', 'updated_at']) THEN
        RETURN OLD;
    END IF;

    RAISE SQLSTATE 'PT409' USING MESSAGE = 'Workspace row changed since this revision was queued';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.nexus_guard_sync_revision() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    table_name text;
BEGIN
    FOREACH table_name IN ARRAY ARRAY[
        'drawings', 'chart_preferences', 'watchlists', 'watchlist_favorites',
        'chart_templates', 'journal_entries', 'paper_accounts', 'paper_positions',
        'paper_orders', 'paper_history', 'alerts', 'workspaces',
        'indicator_settings', 'replay_configs', 'replay_profiles'
    ] LOOP
        EXECUTE format(
            'CREATE OR REPLACE TRIGGER nexus_guard_sync_revision BEFORE UPDATE ON public.%I
             FOR EACH ROW EXECUTE FUNCTION public.nexus_guard_sync_revision()',
            table_name
        );
    END LOOP;
END;
$$;
