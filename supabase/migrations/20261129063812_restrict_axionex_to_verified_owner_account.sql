DO $$
DECLARE t text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id='7d25ea41-6e15-4047-b12c-6aa4f4e17dd7' AND lower(email)='cyberproggrame@gmail.com' AND email_confirmed_at IS NOT NULL AND raw_app_meta_data->>'nexus_owner'='true') THEN
    RAISE EXCEPTION 'Verified owner is missing; refusing to lock workspace';
  END IF;
  FOREACH t IN ARRAY ARRAY['drawings','chart_preferences','watchlists','watchlist_favorites','workspaces','chart_templates','journal_entries','indicator_settings','replay_configs','replay_profiles','paper_accounts','paper_positions','paper_orders','paper_history','alerts']
  LOOP
    EXECUTE format('ALTER POLICY workspace_owner_only ON public.%I USING ((select auth.uid()) = %L::uuid AND lower((select auth.jwt())->>''email'') = %L AND (select auth.jwt())->''app_metadata''->''nexus_owner'' = ''true''::jsonb) WITH CHECK ((select auth.uid()) = %L::uuid AND lower((select auth.jwt())->>''email'') = %L AND (select auth.jwt())->''app_metadata''->''nexus_owner'' = ''true''::jsonb)',t,'7d25ea41-6e15-4047-b12c-6aa4f4e17dd7','cyberproggrame@gmail.com','7d25ea41-6e15-4047-b12c-6aa4f4e17dd7','cyberproggrame@gmail.com');
  END LOOP;
END $$;
CREATE SCHEMA IF NOT EXISTS axionex_private;
REVOKE ALL ON SCHEMA axionex_private FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION axionex_private.reject_unapproved_signup() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF new.id IS DISTINCT FROM '7d25ea41-6e15-4047-b12c-6aa4f4e17dd7'::uuid OR lower(coalesce(new.email,'')) <> 'cyberproggrame@gmail.com' THEN
    RAISE EXCEPTION 'This private workspace is not accepting new accounts' USING ERRCODE='42501';
  END IF;
  RETURN new;
END $$;
REVOKE ALL ON FUNCTION axionex_private.reject_unapproved_signup() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER axionex_restrict_signup BEFORE INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION axionex_private.reject_unapproved_signup();
