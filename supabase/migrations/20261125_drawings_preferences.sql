-- Autosave: drawings + chart preferences (TradingView project sgnnvnvejarygpzydaqk)
-- Applied 2026-11-25 via the Supabase Management API database query endpoint.
-- Idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- public.drawings: one row per user drawing, keyed by (user_id, symbol, drawing_id)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.drawings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    symbol text NOT NULL,
    timeframe text NOT NULL DEFAULT '',
    drawing_id text NOT NULL,
    drawing jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, symbol, drawing_id)
);

CREATE INDEX IF NOT EXISTS drawings_user_symbol_idx
    ON public.drawings (user_id, symbol);

-- ---------------------------------------------------------------------------
-- public.chart_preferences: one row per user per symbol (symbol '' = global)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.chart_preferences (
    user_id uuid NOT NULL,
    symbol text NOT NULL DEFAULT '',
    prefs jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, symbol)
);

-- ---------------------------------------------------------------------------
-- Row level security: authenticated users only ever see their own rows
-- ---------------------------------------------------------------------------
ALTER TABLE public.drawings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chart_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS drawings_select_own ON public.drawings;
CREATE POLICY drawings_select_own ON public.drawings
    FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS drawings_insert_own ON public.drawings;
CREATE POLICY drawings_insert_own ON public.drawings
    FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS drawings_update_own ON public.drawings;
CREATE POLICY drawings_update_own ON public.drawings
    FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS drawings_delete_own ON public.drawings;
CREATE POLICY drawings_delete_own ON public.drawings
    FOR DELETE TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS chart_preferences_select_own ON public.chart_preferences;
CREATE POLICY chart_preferences_select_own ON public.chart_preferences
    FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS chart_preferences_insert_own ON public.chart_preferences;
CREATE POLICY chart_preferences_insert_own ON public.chart_preferences
    FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS chart_preferences_update_own ON public.chart_preferences;
CREATE POLICY chart_preferences_update_own ON public.chart_preferences
    FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS chart_preferences_delete_own ON public.chart_preferences;
CREATE POLICY chart_preferences_delete_own ON public.chart_preferences
    FOR DELETE TO authenticated USING (auth.uid() = user_id);
