-- Phase 2 persistence (Nexus): schema for the §8 data list + RLS hardening.
-- Applied via the Supabase Management API database query endpoint.
-- Idempotent: safe to re-run (CREATE TABLE/INDEX/POLICY IF NOT EXISTS guards
-- and DROP POLICY IF EXISTS before every CREATE POLICY).
--
-- Additive only: the existing `drawings` and `chart_preferences` tables are
-- NOT dropped, renamed, or re-columned. Only their 8 permissive RLS policies
-- are rewritten (bare `auth.uid()` -> `(select auth.uid())`) to clear the
-- `auth_rls_initplan` performance-advisor warning.
--
-- Every new table carries:
--   revision   bigint   — optimistic-concurrency counter, bumped by the client
--                         on each write (the sync engine compares it).
--   deleted_at timestamptz — soft-delete / tombstone marker. Deletes are
--                         upserts that set deleted_at; a stale queued save
--                         cannot resurrect a tombstoned row.
--   idempotency_key (write-heavy tables only) — client-generated stable key
--                         per logical write; UNIQUE (user_id, idempotency_key).
-- RLS: 4 permissive own-row policies (`(select auth.uid()) = user_id`) + 1
-- RESTRICTIVE `workspace_owner_only` policy requiring
-- app_metadata.nexus_owner = 'true' (same pattern as the existing tables).

-- ===========================================================================
-- A. Fix the auth_rls_initplan WARN on the existing tables.
--    Rewrite the 8 permissive own-row policies to use (select auth.uid()).
-- ===========================================================================

DROP POLICY IF EXISTS drawings_select_own ON public.drawings;
CREATE POLICY drawings_select_own ON public.drawings
    FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS drawings_insert_own ON public.drawings;
CREATE POLICY drawings_insert_own ON public.drawings
    FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS drawings_update_own ON public.drawings;
CREATE POLICY drawings_update_own ON public.drawings
    FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS drawings_delete_own ON public.drawings;
CREATE POLICY drawings_delete_own ON public.drawings
    FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS chart_preferences_select_own ON public.chart_preferences;
CREATE POLICY chart_preferences_select_own ON public.chart_preferences
    FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS chart_preferences_insert_own ON public.chart_preferences;
CREATE POLICY chart_preferences_insert_own ON public.chart_preferences
    FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS chart_preferences_update_own ON public.chart_preferences;
CREATE POLICY chart_preferences_update_own ON public.chart_preferences
    FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS chart_preferences_delete_own ON public.chart_preferences;
CREATE POLICY chart_preferences_delete_own ON public.chart_preferences
    FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

-- ===========================================================================
-- B. New tables.
-- ===========================================================================

-- Watchlists: named symbol lists (custom lists). `symbols` is an ordered
-- array of symbol names; `groups` is an optional array of { name, symbols }.
CREATE TABLE IF NOT EXISTS public.watchlists (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    name text NOT NULL,
    symbols jsonb NOT NULL DEFAULT '[]'::jsonb,
    groups jsonb NOT NULL DEFAULT '[]'::jsonb,
    is_default boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, name)
);
CREATE INDEX IF NOT EXISTS watchlists_user_updated_idx ON public.watchlists (user_id, updated_at);

-- Watchlist favorites: one row per starred symbol (the ★ filter).
CREATE TABLE IF NOT EXISTS public.watchlist_favorites (
    user_id uuid NOT NULL,
    symbol text NOT NULL,
    sort_order integer NOT NULL DEFAULT 0,
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, symbol)
);
CREATE INDEX IF NOT EXISTS watchlist_favorites_user_idx ON public.watchlist_favorites (user_id, updated_at);

-- Chart templates: saved chart setups (prefs snapshot + indicators + plugins).
CREATE TABLE IF NOT EXISTS public.chart_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    name text NOT NULL,
    layout_type text NOT NULL DEFAULT 'SINGLE',
    content jsonb NOT NULL DEFAULT '{}'::jsonb,
    is_default boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, name)
);
CREATE INDEX IF NOT EXISTS chart_templates_user_updated_idx ON public.chart_templates (user_id, updated_at);

-- Journal entries: trade journal (one row per entry).
CREATE TABLE IF NOT EXISTS public.journal_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    account_id text NOT NULL DEFAULT '',
    position_id text,
    symbol_name text,
    side text,
    entry_price double precision,
    exit_price double precision,
    pnl double precision,
    emotion text,
    setup_type text,
    rating integer,
    tags jsonb NOT NULL DEFAULT '[]'::jsonb,
    notes text NOT NULL DEFAULT '',
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    idempotency_key text,
    UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS journal_entries_user_account_idx ON public.journal_entries (user_id, account_id, created_at);

-- Paper-trading accounts.
CREATE TABLE IF NOT EXISTS public.paper_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    label text NOT NULL,
    balance numeric NOT NULL DEFAULT 0,
    equity numeric NOT NULL DEFAULT 0,
    margin numeric NOT NULL DEFAULT 0,
    free_margin numeric NOT NULL DEFAULT 0,
    starting_balance numeric NOT NULL DEFAULT 0,
    leverage numeric NOT NULL DEFAULT 100,
    status text NOT NULL DEFAULT 'ACTIVE',
    phase text NOT NULL DEFAULT 'LIVE',
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, label)
);

-- Paper-trading open positions.
CREATE TABLE IF NOT EXISTS public.paper_positions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    symbol text NOT NULL,
    side text NOT NULL,
    quantity double precision NOT NULL,
    entry_price double precision NOT NULL,
    current_price double precision,
    unrealized_pnl double precision NOT NULL DEFAULT 0,
    margin double precision NOT NULL DEFAULT 0,
    take_profit double precision,
    stop_loss double precision,
    opened_at timestamptz NOT NULL DEFAULT now(),
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    idempotency_key text,
    UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS paper_positions_user_account_idx ON public.paper_positions (user_id, account_id, updated_at);

-- Paper-trading orders.
CREATE TABLE IF NOT EXISTS public.paper_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    symbol text NOT NULL,
    side text NOT NULL,
    type text NOT NULL,
    quantity double precision NOT NULL,
    price double precision,
    stop_price double precision,
    take_profit double precision,
    stop_loss double precision,
    status text NOT NULL DEFAULT 'PENDING',
    filled_quantity double precision NOT NULL DEFAULT 0,
    avg_fill_price double precision,
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    idempotency_key text,
    UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS paper_orders_user_account_idx ON public.paper_orders (user_id, account_id, status, created_at);

-- Paper-trading history (closed positions).
CREATE TABLE IF NOT EXISTS public.paper_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    position_id text,
    symbol text NOT NULL,
    side text NOT NULL,
    quantity double precision NOT NULL,
    entry_price double precision NOT NULL,
    exit_price double precision NOT NULL,
    realized_pnl double precision NOT NULL DEFAULT 0,
    commission double precision NOT NULL DEFAULT 0,
    opened_at timestamptz,
    closed_at timestamptz,
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    idempotency_key text,
    UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS paper_history_user_account_idx ON public.paper_history (user_id, account_id, closed_at);

-- Price alerts: definitions for alert-enabled drawings and manual alerts.
-- `condition` holds the trigger (e.g. { kind: "cross", price, direction });
-- `drawing_id` links an alert derived from a drawing line.
CREATE TABLE IF NOT EXISTS public.alerts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    symbol text NOT NULL,
    drawing_id text,
    condition jsonb NOT NULL DEFAULT '{}'::jsonb,
    message text,
    enabled boolean NOT NULL DEFAULT true,
    trigger_count integer NOT NULL DEFAULT 0,
    last_triggered_at timestamptz,
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alerts_user_symbol_idx ON public.alerts (user_id, symbol, updated_at);

-- Workspaces / layouts: saved multi-chart and panel layouts.
CREATE TABLE IF NOT EXISTS public.workspaces (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    name text NOT NULL,
    layout jsonb NOT NULL DEFAULT '{}'::jsonb,
    is_default boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, name)
);
CREATE INDEX IF NOT EXISTS workspaces_user_updated_idx ON public.workspaces (user_id, updated_at);

-- Indicator settings: per-symbol, per-indicator parameters and visibility.
CREATE TABLE IF NOT EXISTS public.indicator_settings (
    user_id uuid NOT NULL,
    symbol text NOT NULL,
    indicator_id text NOT NULL,
    settings jsonb NOT NULL DEFAULT '{}'::jsonb,
    enabled boolean NOT NULL DEFAULT true,
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, symbol, indicator_id)
);
CREATE INDEX IF NOT EXISTS indicator_settings_user_idx ON public.indicator_settings (user_id, symbol, updated_at);

-- Replay configs: saved replay sessions (symbol, timeframe, speed, range).
CREATE TABLE IF NOT EXISTS public.replay_configs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    name text NOT NULL,
    config jsonb NOT NULL DEFAULT '{}'::jsonb,
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, name)
);
CREATE INDEX IF NOT EXISTS replay_configs_user_updated_idx ON public.replay_configs (user_id, updated_at);

-- Replay profiles: named paper accounts for replay (balance + full state).
-- `state` is the PaperAccountState JSON; `is_active` marks the selected one.
CREATE TABLE IF NOT EXISTS public.replay_profiles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    name text NOT NULL,
    initial_balance double precision NOT NULL DEFAULT 10000,
    state jsonb NOT NULL DEFAULT '{}'::jsonb,
    is_active boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 1,
    deleted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, name)
);
CREATE INDEX IF NOT EXISTS replay_profiles_user_updated_idx ON public.replay_profiles (user_id, updated_at);

-- ===========================================================================
-- C. RLS on every new table: 4 permissive own-row policies + 1 restrictive
--    owner-only policy (same shape as the existing tables).
-- ===========================================================================

DO $$
DECLARE
    t text;
    policy_prefix text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'watchlists', 'watchlist_favorites', 'chart_templates',
        'journal_entries', 'paper_accounts', 'paper_positions',
        'paper_orders', 'paper_history', 'alerts', 'workspaces',
        'indicator_settings', 'replay_configs', 'replay_profiles'
    ] LOOP
        policy_prefix := regexp_replace(t, '[^a-z0-9_]', '_', 'g');
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);

        EXECUTE format(
            'DROP POLICY IF EXISTS %I ON public.%I',
            policy_prefix || '_select_own', t);
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((select auth.uid()) = user_id)',
            policy_prefix || '_select_own', t);

        EXECUTE format(
            'DROP POLICY IF EXISTS %I ON public.%I',
            policy_prefix || '_insert_own', t);
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id)',
            policy_prefix || '_insert_own', t);

        EXECUTE format(
            'DROP POLICY IF EXISTS %I ON public.%I',
            policy_prefix || '_update_own', t);
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id)',
            policy_prefix || '_update_own', t);

        EXECUTE format(
            'DROP POLICY IF EXISTS %I ON public.%I',
            policy_prefix || '_delete_own', t);
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING ((select auth.uid()) = user_id)',
            policy_prefix || '_delete_own', t);

        EXECUTE format(
            'DROP POLICY IF EXISTS workspace_owner_only ON public.%I', t);
        EXECUTE format(
            'CREATE POLICY workspace_owner_only ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((select auth.jwt()) -> ''app_metadata'' -> ''nexus_owner'' = ''true''::jsonb) WITH CHECK ((select auth.jwt()) -> ''app_metadata'' -> ''nexus_owner'' = ''true''::jsonb)',
            t);
    END LOOP;
END $$;
