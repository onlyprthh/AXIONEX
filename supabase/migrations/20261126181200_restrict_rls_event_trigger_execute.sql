-- The platform creates this event-trigger function on hosted projects.
-- Preserve ensure_rls while removing API-role access to its trigger function.
do $$
begin
  if exists (
    select 1 from pg_proc
    where oid = to_regprocedure('public.rls_auto_enable()')
      and prorettype = 'pg_catalog.event_trigger'::regtype
  ) then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end;
$$;
