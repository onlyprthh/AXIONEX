-- Keep the existing per-row ownership policies and require the owner
-- claim issued by Supabase Auth. User-editable metadata grants no access.
create policy workspace_owner_only on public.drawings
as restrictive for all to authenticated
using ((select auth.jwt()) -> 'app_metadata' -> 'nexus_owner' = 'true'::jsonb)
with check ((select auth.jwt()) -> 'app_metadata' -> 'nexus_owner' = 'true'::jsonb);

create policy workspace_owner_only on public.chart_preferences
as restrictive for all to authenticated
using ((select auth.jwt()) -> 'app_metadata' -> 'nexus_owner' = 'true'::jsonb)
with check ((select auth.jwt()) -> 'app_metadata' -> 'nexus_owner' = 'true'::jsonb);
