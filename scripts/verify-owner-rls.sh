#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# A disposable database with no ports, network, production credentials, or mounts.
container="$(docker run -d --rm --network none -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine -c wal_level=logical)"
race_logs="$(mktemp -d)"
trap 'docker stop "$container" >/dev/null 2>&1 || true; rm -rf "$race_logs"' EXIT
for _ in {1..40}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 0.25
done
docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null

{
  # Match the JWT helpers and roles referenced by the migrations.
  cat <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, raw_app_meta_data jsonb);
INSERT INTO auth.users VALUES ('7d25ea41-6e15-4047-b12c-6aa4f4e17dd7','cyberproggrame@gmail.com',now(),'{"nexus_owner":true}');
CREATE FUNCTION auth.jwt() RETURNS jsonb STABLE LANGUAGE sql AS
  $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
CREATE FUNCTION auth.uid() RETURNS uuid STABLE LANGUAGE sql AS
  $$ SELECT (auth.jwt()->>'sub')::uuid $$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated;
CREATE PUBLICATION supabase_realtime;
SQL
  for migration in "$root"/supabase/migrations/*.sql; do
    cat "$migration"
    printf '\n'
  done
  cat <<'SQL'
DO $$
DECLARE found integer;
BEGIN
  SELECT COUNT(*) INTO found
  FROM pg_tables
  WHERE schemaname = 'public' AND rowsecurity;
  IF found <> 15 THEN RAISE EXCEPTION 'expected RLS on 15 workspace tables, got %', found; END IF;
  SELECT COUNT(*) INTO found
  FROM pg_policies
  WHERE schemaname = 'public' AND policyname = 'workspace_owner_only' AND permissive = 'RESTRICTIVE';
  IF found <> 15 THEN RAISE EXCEPTION 'expected owner policies on 15 workspace tables, got %', found; END IF;
END
$$;
DO $$
BEGIN
  BEGIN
    INSERT INTO auth.users(id,email) VALUES ('22222222-2222-4222-8222-222222222222','other@example.com');
    RAISE EXCEPTION 'unauthorized registration accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO anon, authenticated;
INSERT INTO public.drawings(user_id, symbol, drawing_id, drawing)
VALUES
  ('7d25ea41-6e15-4047-b12c-6aa4f4e17dd7', 'TEST', 'one', '{}'),
  ('22222222-2222-4222-8222-222222222222', 'TEST', 'two', '{}');
INSERT INTO public.chart_preferences(user_id, symbol) VALUES
  ('7d25ea41-6e15-4047-b12c-6aa4f4e17dd7','TEST'),
  ('22222222-2222-4222-8222-222222222222','TEST');
SET ROLE anon;
DO $$
BEGIN
  IF (SELECT count(*) FROM public.drawings) <> 0 THEN RAISE EXCEPTION 'anonymous drawings visible'; END IF;
END
$$;
RESET ROLE;
SET ROLE authenticated;
SET request.jwt.claims TO '{"sub":"7d25ea41-6e15-4047-b12c-6aa4f4e17dd7","email":"cyberproggrame@gmail.com","user_metadata":{"nexus_owner":true}}';
DO $$
BEGIN
  IF (SELECT count(*) FROM public.drawings) <> 0 THEN RAISE EXCEPTION 'editable claim allowed reading'; END IF;
  BEGIN
    INSERT INTO public.drawings(user_id, symbol, drawing_id, drawing) VALUES (auth.uid(),'TEST','denied','{}');
    RAISE EXCEPTION 'editable claim allowed inserting';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;
SET request.jwt.claims TO '{"sub":"22222222-2222-4222-8222-222222222222","email":"cyberproggrame@gmail.com","app_metadata":{"nexus_owner":true}}';
DO $$ BEGIN
  IF (SELECT count(*) FROM public.drawings) <> 0 THEN RAISE EXCEPTION 'wrong subject allowed'; END IF;
END $$;
SET request.jwt.claims TO '{"sub":"7d25ea41-6e15-4047-b12c-6aa4f4e17dd7","email":"other@example.com","app_metadata":{"nexus_owner":true}}';
DO $$ BEGIN
  IF (SELECT count(*) FROM public.drawings) <> 0 THEN RAISE EXCEPTION 'wrong email allowed'; END IF;
END $$;
SET request.jwt.claims TO '{"sub":"7d25ea41-6e15-4047-b12c-6aa4f4e17dd7","email":"cyberproggrame@gmail.com","app_metadata":{"nexus_owner":true}}';
DO $$
BEGIN
  IF (SELECT count(*) FROM public.drawings) <> 1 OR (SELECT count(*) FROM public.chart_preferences) <> 1 THEN RAISE EXCEPTION 'owner row isolation failed'; END IF;
  UPDATE public.drawings SET drawing = '{"type":"avp"}', revision = 2 WHERE drawing_id = 'one';
  IF NOT FOUND THEN RAISE EXCEPTION 'owner cannot update its drawing'; END IF;
  UPDATE public.drawings SET drawing = '{}' WHERE drawing_id = 'two';
  IF FOUND THEN RAISE EXCEPTION 'owner can update another account'; END IF;
  DELETE FROM public.chart_preferences WHERE user_id = '22222222-2222-4222-8222-222222222222';
  IF FOUND THEN RAISE EXCEPTION 'owner can delete another account preference'; END IF;
  BEGIN
    INSERT INTO public.drawings(user_id,symbol,drawing_id,drawing) VALUES ('22222222-2222-4222-8222-222222222222','TEST','bad','{}');
    RAISE EXCEPTION 'cross-account insert succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;
RESET ROLE;
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE tgname = 'nexus_guard_sync_revision' AND NOT tgisinternal) <> 15 THEN
    RAISE EXCEPTION 'revision guard is missing from one or more workspace tables';
  END IF;
END
$$;
SET ROLE authenticated;
DO $$
BEGIN
  UPDATE public.drawings SET deleted_at = now(), revision = 3 WHERE drawing_id = 'one';
  IF NOT FOUND THEN RAISE EXCEPTION 'tombstone write was not accepted'; END IF;

  -- An idempotent retry with changed delivery metadata keeps the tombstone.
  UPDATE public.drawings SET updated_at = now() WHERE drawing_id = 'one';
  IF NOT FOUND THEN RAISE EXCEPTION 'idempotent write was not accepted'; END IF;

  BEGIN
    INSERT INTO public.drawings(user_id, symbol, drawing_id, drawing, revision)
    VALUES (auth.uid(), 'TEST', 'one', '{"type":"legacy"}', 2)
    ON CONFLICT (user_id, symbol, drawing_id) DO UPDATE
      SET drawing = excluded.drawing, revision = excluded.revision, deleted_at = excluded.deleted_at;
    RAISE EXCEPTION 'stale upsert replaced the tombstone';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
  END;

  BEGIN
    UPDATE public.drawings SET deleted_at = NULL WHERE drawing_id = 'one';
    RAISE EXCEPTION 'divergent equal revision was accepted';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
  END;

  IF NOT EXISTS (SELECT 1 FROM public.drawings WHERE drawing_id = 'one' AND revision = 3 AND deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'latest drawing state was not retained';
  END IF;
END
$$;
RESET ROLE;
SELECT 'PASS: 15 RLS tables, 15 restrictive owner policies, anonymous/claim/tenant isolation' AS evidence;
SELECT 'PASS: 15 revision guards, advancing revisions, stale/equal conflicts, and idempotent retries' AS evidence;
SQL
  # Staged transactional protocol is tested but is not a production migration.
  cat "$root/supabase/staged/atomic-workspace-mutations.sql"
  printf '\n'
  cat "$root/supabase/tests/atomic-workspace-mutations.sql"
} | docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres

# Two genuinely concurrent database sessions, not serial calls in one DO
# block. The first successful mutation holds the transaction lock until
# COMMIT; the competing request must evaluate its original expected base.
concurrent_mutation() {
  docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -U postgres \
    -v op_id="$1" -v color="$2" -v base="$3" <<'SQL'
BEGIN;
SET ROLE authenticated;
SET request.jwt.claims TO '{"sub":"7d25ea41-6e15-4047-b12c-6aa4f4e17dd7","email":"cyberproggrame@gmail.com","app_metadata":{"nexus_owner":true}}';
SELECT public.axionex_commit_mutations(:'op_id'::uuid,jsonb_build_array(
    jsonb_build_object('table','drawings','expected_revision',:'base'::bigint,
      'row',jsonb_build_object('user_id',auth.uid(),'symbol','CAS_CONCURRENT','drawing_id','shared',
        'drawing',jsonb_build_object('type','horizontal','color',:'color')))));
SELECT pg_sleep(0.5);
COMMIT;
SQL
}
seed="10000000-0000-4000-8000-000000000001"
first="10000000-0000-4000-8000-000000000002"
second="10000000-0000-4000-8000-000000000003"
replay="10000000-0000-4000-8000-000000000004"
concurrent_mutation "$seed" seed 0 >"$race_logs/seed" 2>&1
concurrent_mutation "$first" first 1 >"$race_logs/first" 2>&1 &
first_pid=$!
concurrent_mutation "$second" second 1 >"$race_logs/second" 2>&1 &
second_pid=$!
first_status=0
second_status=0
wait "$first_pid" || first_status=$?
wait "$second_pid" || second_status=$?
if [ "$first_status" -eq 0 ] && [ "$second_status" -ne 0 ]; then
  grep -q PT409 "$race_logs/second"
elif [ "$first_status" -ne 0 ] && [ "$second_status" -eq 0 ]; then
  grep -q PT409 "$race_logs/first"
else
  cat "$race_logs/first" "$race_logs/second"
  echo "Expected exactly one successful same-base mutation" >&2
  exit 1
fi
# Same operation identity and body, sent twice concurrently: both callers
# get the same receipt and only one revision advances.
concurrent_mutation "$replay" replay 2 >"$race_logs/replay1" 2>&1 &
replay1=$!
concurrent_mutation "$replay" replay 2 >"$race_logs/replay2" 2>&1 &
replay2=$!
replay_status=0
wait "$replay1" || replay_status=$?
wait "$replay2" || replay_status=$?
if [ "$replay_status" -ne 0 ]; then
  cat "$race_logs/replay1" "$race_logs/replay2"
  exit 1
fi
docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres <<'SQL'
DO $$
BEGIN
  IF (SELECT count(*) FROM public.drawings WHERE symbol='CAS_CONCURRENT'
      AND drawing_id='shared' AND revision=3 AND drawing->>'color'='replay') <> 1
    THEN RAISE EXCEPTION 'concurrent replay advanced more than once or lost content'; END IF;
  IF (SELECT count(*) FROM axionex_private.sync_receipts WHERE operation_id IN
    ('10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000003')) <> 1
    THEN RAISE EXCEPTION 'competing mutation receipt count is not exactly one'; END IF;
  IF (SELECT count(*) FROM axionex_private.sync_receipts
    WHERE operation_id='10000000-0000-4000-8000-000000000004') <> 1
    THEN RAISE EXCEPTION 'duplicate replay receipt'; END IF;
END $$;
SELECT 'PASS: concurrent stale-writer exclusion and concurrent operation replay' AS evidence;
SQL
