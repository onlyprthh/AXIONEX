-- Stale-base quarantine guard (5 Dec 2026) against a real Postgres 16.
--
-- SETUP (scratch database only, never production):
--   1. Apply the repo schema migrations in order (the runner does this).
--   2. Seed the guard rows below (GUARD_*) — these stand for the owner's
--      live rows: a chart_preferences row at rev 1453 (the real
--      production revision on 5 Dec 2026) and drawings at known
--      revisions. Seeded by the runner AFTER all migrations, with
--      explicit revision/HLC values.
--   3. Apply supabase/migrations/20261205125218_stale_base_quarantine.sql.
--   4. Run this file as the postgres superuser (it SET ROLEs itself).
-- Idempotency of the migration itself is verified by the runner
-- (apply twice, rows byte-identical); this file asserts the guard's
-- EFFECTS. The existing supabase/tests/sync-v2.sql runs first in the
-- runner and must still pass unchanged (its stale-base gaps are all
-- inside the window, so the guard must not fire there).
--
-- The auth schema here is a scratch stub (auth.uid()/auth.jwt() read
-- request.jwt.claims); the real Supabase project provides them.
-- Scratch-only: a real Supabase project grants the PostgREST roles
-- table access by default; the scratch database does not.
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
SET ROLE authenticated;
SET request.jwt.claims TO '{"sub":"7d25ea41-6e15-4047-b12c-6aa4f4e17dd7","email":"cyberproggrame@gmail.com","app_metadata":{"nexus_owner":true}}';
DO $$
DECLARE
    v_owner uuid := auth.uid();
    v_paper_acct uuid;
    v_receipt jsonb;
BEGIN
    -- G1. Zombie prefs upsert (the A-030 shape): base 916, live at
    -- 1453 (gap 537 > STALE_WINDOW_PREFS 25), new content an
    -- all-defaults snapshot. Must quarantine as 'stale-base': receipt
    -- archived-loser at the CURRENT revision with the LIVE content,
    -- live row untouched, full op content preserved.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','chart_preferences','kind','upsert','base_revision',916,
            'base_content','{"chartBackground":"#9092aa","bullish":"#90bff9","cursorMode":"cross"}'::jsonb,
            'hlc_ms',200000,'hlc_counter',0,'hlc_node','zombie-tab',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD',
                'prefs','{"chartBackground":"#000000","bullish":"#000000","cursorMode":"cross"}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'archived-loser' OR v_receipt->0->>'revision' <> '1453'
       OR v_receipt->0->'content' <> '{"chartBackground":"#9092aa","bullish":"#90bff9","cursorMode":"cross"}'::jsonb
       OR (v_receipt->0->>'archived') IS DISTINCT FROM 'true'
       OR (v_receipt->0->>'archived_reason') IS DISTINCT FROM 'stale-base'
       OR (v_receipt->0->'archived_content') IS DISTINCT FROM '{"chartBackground":"#000000","bullish":"#000000","cursorMode":"cross"}'::jsonb THEN
        RAISE EXCEPTION 'zombie prefs upsert was not quarantined stale-base: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.chart_preferences WHERE symbol = 'GUARD'
                   AND revision = 1453
                   AND prefs = '{"chartBackground":"#9092aa","bullish":"#90bff9","cursorMode":"cross"}'::jsonb) THEN
        RAISE EXCEPTION 'zombie prefs upsert changed the live row';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
                   WHERE table_name = 'chart_preferences' AND row_key = 'prefs:GUARD'
                   AND reason = 'stale-base'
                   AND local_content = '{"chartBackground":"#000000","bullish":"#000000","cursorMode":"cross"}'::jsonb
                   AND remote_content = '{"chartBackground":"#9092aa","bullish":"#90bff9","cursorMode":"cross"}'::jsonb
                   AND local_revision = 916 AND remote_revision = 1453
                   AND status = 'preserved') THEN
        RAISE EXCEPTION 'zombie prefs upsert not preserved with full op content';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_op_log
                   WHERE table_name = 'chart_preferences' AND row_key = 'prefs:GUARD'
                   AND result = 'archived-loser' AND result_revision = 1453) THEN
        RAISE EXCEPTION 'zombie prefs upsert op log missing archived-loser';
    END IF;

    -- G2. Zombie drawings tombstone: base 916, live d-target at rev
    -- 1000 (gap 84 > STALE_WINDOW_ROWS 50). Must NOT delete:
    -- archived-loser at rev 1000 with the live drawing, row stays live.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','tombstone','base_revision',916,
            'base_content','{"type":"trendline","price":100,"color":"red","width":1}'::jsonb,
            'hlc_ms',200000,'hlc_counter',0,'hlc_node','zombie-tab',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD','timeframe','1h','drawing_id','d-target',
                'drawing','{"type":"trendline","price":100,"color":"red","width":1}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'archived-loser' OR v_receipt->0->>'revision' <> '1000'
       OR v_receipt->0->'content' <> '{"type":"trendline","price":100,"color":"green","width":2}'::jsonb
       OR (v_receipt->0->>'archived') IS DISTINCT FROM 'true'
       OR (v_receipt->0->>'archived_reason') IS DISTINCT FROM 'stale-delete'
       OR (v_receipt->0->'archived_content') IS DISTINCT FROM '{"type":"trendline","price":100,"color":"red","width":1}'::jsonb THEN
        RAISE EXCEPTION 'zombie tombstone was not quarantined stale-delete: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drawings WHERE symbol = 'GUARD' AND drawing_id = 'd-target'
                   AND revision = 1000 AND deleted_at IS NULL) THEN
        RAISE EXCEPTION 'zombie tombstone deleted the live row';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
                   WHERE table_name = 'drawings' AND row_key = 'drawing:GUARD:d-target'
                   AND reason = 'stale-delete'
                   AND local_content = '{"type":"trendline","price":100,"color":"red","width":1}'::jsonb
                   AND remote_content = '{"type":"trendline","price":100,"color":"green","width":2}'::jsonb
                   AND local_revision = 916 AND remote_revision = 1000
                   AND status = 'preserved') THEN
        RAISE EXCEPTION 'zombie tombstone not preserved with full op content';
    END IF;

    -- G3. Zombie drawings upsert: base 916, live at 1000, newer HLC.
    -- The merge would have let it win a field; the guard quarantines
    -- it instead. Row untouched.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',916,
            'base_content','{"type":"trendline","price":100,"color":"red","width":1}'::jsonb,
            'hlc_ms',200001,'hlc_counter',0,'hlc_node','zombie-tab',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD','timeframe','1h','drawing_id','d-target',
                'drawing','{"type":"trendline","price":999,"color":"red","width":1}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'archived-loser' OR v_receipt->0->>'revision' <> '1000'
       OR (v_receipt->0->>'archived_reason') IS DISTINCT FROM 'stale-base' THEN
        RAISE EXCEPTION 'zombie drawings upsert was not quarantined stale-base: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drawings WHERE symbol = 'GUARD' AND drawing_id = 'd-target'
                   AND revision = 1000
                   AND drawing = '{"type":"trendline","price":100,"color":"green","width":2}'::jsonb) THEN
        RAISE EXCEPTION 'zombie drawings upsert changed the live row';
    END IF;

    -- G7. Tombstone with NO observed base (base_content NULL) against
    -- a live row: a client that never saw the row must not delete it.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','tombstone','base_revision',0,'base_content',NULL,
            'hlc_ms',200002,'hlc_counter',0,'hlc_node','zombie-tab',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD','timeframe','1h','drawing_id','d-target',
                'drawing','{"type":"trendline","price":100,"color":"green","width":2}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'archived-loser' OR v_receipt->0->>'revision' <> '1000'
       OR (v_receipt->0->>'archived_reason') IS DISTINCT FROM 'stale-delete' THEN
        RAISE EXCEPTION 'base-NULL tombstone was not quarantined stale-delete: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drawings WHERE symbol = 'GUARD' AND drawing_id = 'd-target'
                   AND revision = 1000 AND deleted_at IS NULL) THEN
        RAISE EXCEPTION 'base-NULL tombstone deleted the live row';
    END IF;

    -- G8. Carve-out: a stale tombstone against an ALREADY-tombstoned
    -- row deletes nothing, so it stays the idempotent no-op ('applied',
    -- revision unchanged, no stale-delete conflict).
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','tombstone','base_revision',1,
            'base_content','{"type":"trendline","price":50}'::jsonb,
            'hlc_ms',200003,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD','timeframe','1h','drawing_id','d-tomb',
                'drawing','{"type":"trendline","price":50}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'applied' OR v_receipt->0->>'revision' <> '100' THEN
        RAISE EXCEPTION 'stale re-delete was not the idempotent no-op: %', v_receipt;
    END IF;
    IF EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
               WHERE table_name = 'drawings' AND row_key = 'drawing:GUARD:d-tomb'
               AND reason = 'stale-delete') THEN
        RAISE EXCEPTION 'stale re-delete spammed a stale-delete conflict';
    END IF;

    -- G4. Fresh-base prefs op still applies: base 1453 is current.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','chart_preferences','kind','upsert','base_revision',1453,
            'base_content','{"chartBackground":"#9092aa","bullish":"#90bff9","cursorMode":"cross"}'::jsonb,
            'hlc_ms',300000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD',
                'prefs','{"chartBackground":"#9092aa","bullish":"#90bff9","cursorMode":"line"}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'applied' OR v_receipt->0->>'revision' <> '1454' THEN
        RAISE EXCEPTION 'fresh-base prefs op failed: %', v_receipt;
    END IF;

    -- G5. Base-20-behind prefs op (gap 20 <= 25): the merge path runs,
    -- no quarantine. Local adds newKey; remote's cursorMode change wins.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','chart_preferences','kind','upsert','base_revision',1434,
            'base_content','{"chartBackground":"#9092aa","bullish":"#90bff9","cursorMode":"cross"}'::jsonb,
            'hlc_ms',300001,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD',
                'prefs','{"chartBackground":"#9092aa","bullish":"#90bff9","cursorMode":"cross","newKey":1}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'applied' OR v_receipt->0->>'revision' <> '1455'
       OR v_receipt->0->'content' <> '{"chartBackground":"#9092aa","bullish":"#90bff9","cursorMode":"line","newKey":1}'::jsonb THEN
        RAISE EXCEPTION 'base-20-behind prefs op did not merge: %', v_receipt;
    END IF;
    IF (SELECT count(*) FROM axionex_private.sync_conflicts
         WHERE table_name = 'chart_preferences' AND row_key = 'prefs:GUARD'
           AND reason = 'stale-base') <> 1 THEN
        RAISE EXCEPTION 'base-20-behind prefs op wrongly quarantined';
    END IF;

    -- G6. Base-20-behind drawings op (gap 20 <= 50): different-field
    -- union, no quarantine. d-fresh is at rev 100; width 1 -> 3.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',80,
            'base_content','{"type":"trendline","price":200,"color":"red","width":1}'::jsonb,
            'hlc_ms',300002,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD','timeframe','1h','drawing_id','d-fresh',
                'drawing','{"type":"trendline","price":200,"color":"red","width":3}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'applied' OR v_receipt->0->>'revision' <> '101'
       OR v_receipt->0->'content' <> '{"type":"trendline","price":200,"color":"red","width":3}'::jsonb THEN
        RAISE EXCEPTION 'base-20-behind drawings op did not merge: %', v_receipt;
    END IF;
    IF EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
               WHERE table_name = 'drawings' AND row_key = 'drawing:GUARD:d-fresh'
               AND reason = 'stale-base') THEN
        RAISE EXCEPTION 'base-20-behind drawings op wrongly quarantined';
    END IF;

    -- G9. Base-NULL prefs upsert: the A-021/A-025 rules still govern —
    -- stored wins every key the local side overwrote unseen
    -- ('dead-letter-replay'), a key the stored row lacks still wins.
    -- NOT 'stale-base'.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','chart_preferences','kind','upsert','base_revision',1400,'base_content',NULL,
            'hlc_ms',400000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD',
                'prefs','{"chartBackground":"#111111","bullish":"#90bff9","cursorMode":"line","newKey":1,"extra":true}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'merged' OR v_receipt->0->>'revision' <> '1456'
       OR v_receipt->0->'content' <> '{"chartBackground":"#9092aa","bullish":"#90bff9","cursorMode":"line","newKey":1,"extra":true}'::jsonb
       OR (v_receipt->0->>'archived_reason') IS DISTINCT FROM 'dead-letter-replay'
       OR (v_receipt->0->>'archived_field_key') IS DISTINCT FROM 'chartBackground' THEN
        RAISE EXCEPTION 'base-NULL prefs upsert did not follow A-025: %', v_receipt;
    END IF;

    -- G10. Paper envelopes unchanged: a diverged envelope is archived
    -- whole with 'paper-diverged', nothing applied. (A valid envelope
    -- first, then the same account re-sent with a stale base 0.)
    v_paper_acct := gen_random_uuid();
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','paper_accounts','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',1000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'id',v_paper_acct,'label','GUARD paper','balance',1000)),
        jsonb_build_object('table','paper_positions','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',1000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'id',gen_random_uuid(),'account_id',v_paper_acct,
                'symbol','EURUSD','side','LONG','quantity',1,'entry_price',1))));
    IF jsonb_array_length(v_receipt) <> 2 OR v_receipt->0->>'revision' <> '1' OR v_receipt->1->>'revision' <> '1' THEN
        RAISE EXCEPTION 'valid paper envelope failed (guard test setup): %', v_receipt;
    END IF;
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','paper_accounts','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',2000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'id',v_paper_acct,
                'label','GUARD paper','balance',900)),
        jsonb_build_object('table','paper_positions','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',2000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'id',gen_random_uuid(),'account_id',v_paper_acct,
                'symbol','EURUSD','side','LONG','quantity',2,'entry_price',1))));
    IF v_receipt->0->>'result' <> 'archived-loser' OR v_receipt->1->>'result' <> 'archived-loser'
       OR v_receipt->0->>'archived_reason' <> 'paper-diverged' THEN
        RAISE EXCEPTION 'diverged paper envelope was not archived whole: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.paper_accounts WHERE label = 'GUARD paper' AND balance = 1000 AND revision = 1)
       OR EXISTS (SELECT 1 FROM public.paper_positions WHERE quantity = 2) THEN
        RAISE EXCEPTION 'diverged paper envelope partially applied';
    END IF;

    -- G11. Row missing unchanged: tombstone of a ghost is the
    -- idempotent no-op; upsert of a ghost inserts at rev 1.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','tombstone','base_revision',0,'base_content',NULL,
            'hlc_ms',500000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD','timeframe','1h','drawing_id','d-ghost',
                'drawing','{"type":"trendline","price":1}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'applied' OR v_receipt->0->>'revision' <> '0' THEN
        RAISE EXCEPTION 'ghost tombstone was not the idempotent no-op: %', v_receipt;
    END IF;
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',500001,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','GUARD','timeframe','1h','drawing_id','d-ghost2',
                'drawing','{"type":"trendline","price":1}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'applied' OR v_receipt->0->>'revision' <> '1' THEN
        RAISE EXCEPTION 'ghost upsert did not insert: %', v_receipt;
    END IF;
END $$;
RESET ROLE;
SELECT 'PASS: stale-base quarantine guard (zombie prefs/drawings quarantined, live rows untouched, window + base-NULL + paper + ghost behaviour unchanged)' AS evidence;
