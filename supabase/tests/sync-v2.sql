-- Sync v2 against a real Postgres 16 (scenario 12 of the brief).
--
-- SETUP (scratch database only, never production):
--   1. Apply the repo schema migrations in order (drawings/preferences,
--      phase-2 persistence, phase-4 sync, the guard trigger, the v1
--      atomic RPC).
--   2. Seed the pre-existing rows below (PRE_SEED_*) — these stand for
--      the owner's live rows before the cutover.
--   3. Apply supabase/migrations/20261201000000_sync_v2.sql.
--   4. Run this file as the postgres superuser (it SET ROLEs itself).
-- Idempotency of the migration itself is verified by applying the file
-- twice and confirming no error and no row change (see the design note);
-- this file asserts the migration's EFFECTS on the pre-seeded rows.
--
-- The auth schema here is a scratch stub (auth.uid()/auth.jwt() read
-- request.jwt.claims); the real Supabase project provides them.
-- Scratch-only: a real Supabase project grants the PostgREST roles
-- table access by default; the scratch database does not.
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
SET ROLE anon;
DO $$
BEGIN
    BEGIN
        PERFORM public.axionex_commit_mutations_v2(gen_random_uuid(), '[]'::jsonb);
        RAISE EXCEPTION 'anonymous RPC execution allowed';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END $$;
RESET ROLE;
SET ROLE authenticated;
SET request.jwt.claims TO '{"sub":"22222222-2222-4222-8222-222222222222","email":"other@example.com","app_metadata":{"nexus_owner":true}}';
DO $$
BEGIN
    BEGIN
        PERFORM public.axionex_commit_mutations_v2(gen_random_uuid(), '[]'::jsonb);
        RAISE EXCEPTION 'nonowner RPC execution allowed';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        PERFORM public.axionex_list_preserved();
        RAISE EXCEPTION 'nonowner list_preserved allowed';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END $$;
SET request.jwt.claims TO '{"sub":"7d25ea41-6e15-4047-b12c-6aa4f4e17dd7","email":"cyberproggrame@gmail.com","app_metadata":{"nexus_owner":true}}';
DO $$
DECLARE
    v_owner uuid := auth.uid();
    v_op uuid;
    v_paper_acct uuid := gen_random_uuid();
    v_receipt jsonb;
    v_row jsonb;
    v_conflict jsonb;
BEGIN
    -- H. Migration effects on the pre-seeded rows (seeded before the
    -- v2 migration): byte-identical content, backfilled HLC, trigger gone.
    IF NOT EXISTS (SELECT 1 FROM public.drawings
                   WHERE symbol = 'PRE_SEED' AND drawing_id = 'seeded'
                   AND revision = 5 AND drawing = '{"type":"trendline","price":1}'::jsonb
                   AND hlc_ms = (extract(epoch FROM updated_at) * 1000)::bigint
                   AND hlc_node = 'backfill') THEN
        RAISE EXCEPTION 'pre-seeded drawing changed or HLC not backfilled';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.chart_preferences
                   WHERE symbol = 'PRE_SEED' AND prefs = '{"cursorMode":"cross"}'::jsonb
                   AND hlc_ms > 0 AND hlc_node = 'backfill') THEN
        RAISE EXCEPTION 'pre-seeded prefs changed or HLC not backfilled';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'nexus_guard_sync_revision') THEN
        RAISE EXCEPTION 'guard trigger still present';
    END IF;
    IF to_regproc('public.axionex_commit_mutations') IS NULL THEN
        RAISE EXCEPTION 'v1 RPC was dropped (it stays until cutover is verified)';
    END IF;

    -- A. Drawings: fast path, idempotency, stale-base merge, HLC order.
    v_op := gen_random_uuid();
    v_receipt := public.axionex_commit_mutations_v2(v_op, jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',1000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":100}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '1' OR v_receipt->0->>'result' <> 'applied' THEN
        RAISE EXCEPTION 'drawing insert failed: %', v_receipt;
    END IF;
    IF public.axionex_commit_mutations_v2(v_op, jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',1000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":100}'::jsonb,'deleted_at',NULL)))) IS DISTINCT FROM v_receipt THEN
        RAISE EXCEPTION 'duplicate receipt not returned';
    END IF;
    BEGIN
        PERFORM public.axionex_commit_mutations_v2(v_op, jsonb_build_array(
            jsonb_build_object('table','drawings','kind','upsert','base_revision',0,'base_content',NULL,
                'hlc_ms',1001,'hlc_counter',0,'hlc_node','tab-a',
                'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                    'drawing','{"type":"trendline","price":101}'::jsonb,'deleted_at',NULL))));
        RAISE EXCEPTION 'operation ID reused with different content';
    EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
    END;
    -- Fast path: base 1 is current.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',1,
            'base_content','{"type":"trendline","price":100}'::jsonb,
            'hlc_ms',2000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":110}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '2' OR v_receipt->0->>'result' <> 'applied' THEN
        RAISE EXCEPTION 'drawing fast path failed: %', v_receipt;
    END IF;
    -- Stale base (1, row is at 2), newer HLC: the op wins, rev 3, merged.
    -- A single-field drawing: the price field is the same field on both
    -- sides, so this is a same-field win (reason
    -- 'same-field-both-edited', field_key 'price'), not a whole-row win.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',1,
            'base_content','{"type":"trendline","price":100}'::jsonb,
            'hlc_ms',3000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":120}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '3' OR v_receipt->0->>'result' <> 'merged' THEN
        RAISE EXCEPTION 'stale-base merge did not win with newer HLC: %', v_receipt;
    END IF;
    -- The win path archives the DISPLACED live version (rev 2, price
    -- 110): the RPC is the only place that sees both versions at once,
    -- so without this the loser would vanish from the preserved record
    -- (the winner's receipt echoes it; the other tab's pull cannot tell
    -- a merge-displacement from a plain newer remote edit). IS DISTINCT
    -- FROM, not <>, so a MISSING archived key fails instead of passing
    -- silently on a NULL comparison.
    -- Revision columns follow the MERGE convention (same as the prefs
    -- branch, the TS fake server, and the client): local_revision is
    -- the op's base revision, remote_revision the live revision at
    -- merge time, hlc the op's HLC — i.e. the conflict's coordinates,
    -- not the displaced row's identity (that is in local_content and
    -- the op log). The old values here (2/3/2000/tab-a) were the
    -- per-row-LWW displacement convention, superseded by the per-field
    -- merge: the displaced row is now the merge's local side.
    IF (v_receipt->0->>'archived') IS DISTINCT FROM 'true'
       OR (v_receipt->0->'archived_content') IS DISTINCT FROM '{"type":"trendline","price":110}'::jsonb
       OR (v_receipt->0->>'archived_reason') IS DISTINCT FROM 'same-field-both-edited'
       OR (v_receipt->0->>'archived_field_key') IS DISTINCT FROM 'price' THEN
        RAISE EXCEPTION 'win-path merge did not echo the displaced version: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
                   WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d1'
                   AND reason = 'same-field-both-edited'
                   AND field_key = 'price'
                   AND local_content = '{"type":"trendline","price":110}'::jsonb
                   AND remote_content = '{"type":"trendline","price":120}'::jsonb
                   AND local_revision = 1 AND remote_revision = 2
                   AND hlc_ms = 3000 AND hlc_node = 'tab-b'
                   AND status = 'preserved') THEN
        RAISE EXCEPTION 'win-path displaced version not archived';
    END IF;
    -- Stale base (1, row is at 3), OLDER HLC: the op loses, archived, rev stays 3.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',1,
            'base_content','{"type":"trendline","price":100}'::jsonb,
            'hlc_ms',1500,'hlc_counter',0,'hlc_node','tab-c',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":130}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '3' OR v_receipt->0->>'result' <> 'archived-loser' THEN
        RAISE EXCEPTION 'older-HLC op was not archived: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
                   WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d1'
                   AND reason = 'same-field-both-edited'
                   AND field_key = 'price'
                   AND local_content = '{"type":"trendline","price":130}'::jsonb
                   AND status = 'preserved') THEN
        RAISE EXCEPTION 'drawing loser not archived';
    END IF;
    -- Both changed to identical content: no-op, revision unchanged.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',1,
            'base_content','{"type":"trendline","price":100}'::jsonb,
            'hlc_ms',4000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":120}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '3' OR v_receipt->0->>'result' <> 'applied' THEN
        RAISE EXCEPTION 'identical-content merge bumped the revision: %', v_receipt;
    END IF;

    -- A2. Drawings, per-field 3-way merge: different fields union
    -- (revision +1, no sync_conflicts row); same field newer-HLC wins
    -- and the loser's field value is archived per field.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',1000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d2',
                'drawing','{"type":"trendline","price":100,"color":"red","width":1}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '1' THEN RAISE EXCEPTION 'per-field setup insert failed: %', v_receipt; END IF;
    -- Tab A edits colour (green) from base rev 1: fast path, rev 2.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',1,
            'base_content','{"type":"trendline","price":100,"color":"red","width":1}'::jsonb,
            'hlc_ms',2000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d2',
                'drawing','{"type":"trendline","price":100,"color":"green","width":1}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '2' THEN RAISE EXCEPTION 'per-field setup fast path failed: %', v_receipt; END IF;
    -- Tab B edits a DIFFERENT field (width → 2) from the same stale
    -- base (rev 1): the union is the live row at rev 3, result
    -- 'applied', no archive, no sync_conflicts row.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',1,
            'base_content','{"type":"trendline","price":100,"color":"red","width":1}'::jsonb,
            'hlc_ms',3000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d2',
                'drawing','{"type":"trendline","price":100,"color":"red","width":2}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '3' OR v_receipt->0->>'result' <> 'applied'
       OR v_receipt->0->'content' <> '{"type":"trendline","price":100,"color":"green","width":2}'::jsonb
       OR (v_receipt->0->>'archived') IS DISTINCT FROM 'false' THEN
        RAISE EXCEPTION 'different-field drawing edits did not union: %', v_receipt;
    END IF;
    IF EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
               WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d2') THEN
        RAISE EXCEPTION 'different-field union archived a loser';
    END IF;
    -- Same field, both diverged from base: tab C edits colour → blue
    -- from stale base rev 1 with a newer HLC (4000 > row HLC 3000):
    -- blue wins the field, width stays 2, rev 4, result 'merged', and
    -- the loser's green is archived per field.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',1,
            'base_content','{"type":"trendline","price":100,"color":"red","width":1}'::jsonb,
            'hlc_ms',4000,'hlc_counter',0,'hlc_node','tab-c',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d2',
                'drawing','{"type":"trendline","price":100,"color":"blue","width":1}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '4' OR v_receipt->0->>'result' <> 'merged'
       OR v_receipt->0->'content' <> '{"type":"trendline","price":100,"color":"blue","width":2}'::jsonb
       OR (v_receipt->0->>'archived') IS DISTINCT FROM 'true'
       OR (v_receipt->0->>'archived_reason') IS DISTINCT FROM 'same-field-both-edited'
       OR (v_receipt->0->>'archived_field_key') IS DISTINCT FROM 'color'
       OR (v_receipt->0->'archived_content') IS DISTINCT FROM '{"type":"trendline","price":100,"color":"green","width":2}'::jsonb THEN
        RAISE EXCEPTION 'same-field drawing merge failed: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
                   WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d2'
                   AND field_key = 'color' AND reason = 'same-field-both-edited'
                   AND local_content->>'color' = 'green'
                   AND remote_content->>'color' = 'blue'
                   AND base_content->>'color' = 'red'
                   AND local_revision = 1 AND remote_revision = 3
                   AND status = 'preserved') THEN
        RAISE EXCEPTION 'same-field drawing loser not archived per field';
    END IF;
    -- Same field, OLDER HLC: tab D edits colour → yellow from stale
    -- base rev 1 with HLC 1500 (row HLC is 4000): the op loses every
    -- field it changed — result 'archived-loser', revision stays 4,
    -- yellow archived.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',1,
            'base_content','{"type":"trendline","price":100,"color":"red","width":1}'::jsonb,
            'hlc_ms',1500,'hlc_counter',0,'hlc_node','tab-d',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d2',
                'drawing','{"type":"trendline","price":100,"color":"yellow","width":1}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '4' OR v_receipt->0->>'result' <> 'archived-loser'
       OR v_receipt->0->'content' <> '{"type":"trendline","price":100,"color":"blue","width":2}'::jsonb THEN
        RAISE EXCEPTION 'older-HLC same-field op was not archived: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
                   WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d2'
                   AND field_key = 'color' AND reason = 'same-field-both-edited'
                   AND local_content->>'color' = 'yellow') THEN
        RAISE EXCEPTION 'older-HLC same-field loser not archived';
    END IF;

    -- B. Tombstones: delete, idempotent re-delete, edit-vs-delete.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','tombstone','base_revision',3,
            'base_content','{"type":"trendline","price":120}'::jsonb,
            'hlc_ms',5000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":120}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '4' OR v_receipt->0->>'result' <> 'applied' THEN
        RAISE EXCEPTION 'tombstone failed: %', v_receipt;
    END IF;
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','tombstone','base_revision',4,
            'base_content','{"type":"trendline","price":120}'::jsonb,
            'hlc_ms',6000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":120}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '4' THEN
        RAISE EXCEPTION 're-delete was not idempotent: %', v_receipt;
    END IF;
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',3,
            'base_content','{"type":"trendline","price":120}'::jsonb,
            'hlc_ms',7000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":140}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'archived-loser' OR v_receipt->0->>'revision' <> '4' THEN
        RAISE EXCEPTION 'edit-vs-delete did not keep the tombstone: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
                   WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d1'
                   AND reason = 'edit-vs-delete'
                   AND local_content = '{"type":"trendline","price":140}'::jsonb) THEN
        RAISE EXCEPTION 'edit-vs-delete loser not archived';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drawings WHERE symbol = 'V2_TEST' AND drawing_id = 'd1'
                   AND revision = 4 AND deleted_at IS NOT NULL) THEN
        RAISE EXCEPTION 'stale save resurrected a deleted row';
    END IF;

    -- B2. Stale-base tombstone WIN: deleting d2 (live at rev 4, blue /
    -- width 2) from a stale base (rev 1, red / width 1) deletes the row
    -- at rev 5 AND archives the displaced live version
    -- (edit-vs-delete) — the mirror of the merge win path. Without the
    -- archive, the displaced version would vanish: the receipt is the
    -- only other place that sees both versions at once.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','tombstone','base_revision',1,
            'base_content','{"type":"trendline","price":100,"color":"red","width":1}'::jsonb,
            'hlc_ms',8000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d2',
                'drawing','{"type":"trendline","price":100,"color":"blue","width":2}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '5' OR v_receipt->0->>'result' <> 'applied'
       OR (v_receipt->0->>'archived') IS DISTINCT FROM 'true'
       OR (v_receipt->0->'archived_content') IS DISTINCT FROM '{"type":"trendline","price":100,"color":"blue","width":2}'::jsonb
       OR (v_receipt->0->>'archived_reason') IS DISTINCT FROM 'edit-vs-delete' THEN
        RAISE EXCEPTION 'stale-base tombstone did not archive the displaced version: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
                   WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d2'
                   AND reason = 'edit-vs-delete'
                   AND local_content = '{"type":"trendline","price":100,"color":"blue","width":2}'::jsonb
                   AND local_revision = 4 AND remote_revision = 5
                   AND status = 'preserved') THEN
        RAISE EXCEPTION 'tombstone displaced version not archived';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drawings WHERE symbol = 'V2_TEST' AND drawing_id = 'd2'
                   AND revision = 5 AND deleted_at IS NOT NULL) THEN
        RAISE EXCEPTION 'stale-base tombstone did not delete the row';
    END IF;
    -- Tombstone from a CURRENT base archives nothing: the deleter saw
    -- the live version, so there is no displaced version to preserve.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',1000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d3',
                'drawing','{"type":"trendline","price":100}'::jsonb,'deleted_at',NULL))));
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','tombstone','base_revision',1,
            'base_content','{"type":"trendline","price":100}'::jsonb,
            'hlc_ms',2000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d3',
                'drawing','{"type":"trendline","price":100}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '2' OR v_receipt->0->>'result' <> 'applied' THEN
        RAISE EXCEPTION 'current-base tombstone failed: %', v_receipt;
    END IF;
    IF EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
               WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d3') THEN
        RAISE EXCEPTION 'current-base tombstone archived a version nobody displaced';
    END IF;

    -- B3. Resurrection: a pure restore stamped after the delete
    -- resurrects the row; a divergent edit or a stale restore does not.
    -- d1 is tombstoned at rev 4 (HLC 5000, content price 120); the
    -- divergent edit (price 140, HLC 7000) above already proved the
    -- tombstone still wins when the content differs.
    -- (a) A restore re-sending the exact tombstoned content with a
    -- newer HLC resurrects: result 'applied', rev 5, live, and no new
    -- archive row (a pure restore displaces nothing).
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',4,
            'base_content','{"type":"trendline","price":120}'::jsonb,
            'hlc_ms',7000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":120}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'applied' OR v_receipt->0->>'revision' <> '5'
       OR v_receipt->0->'content' <> '{"type":"trendline","price":120}'::jsonb THEN
        RAISE EXCEPTION 'pure restore did not resurrect: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drawings WHERE symbol = 'V2_TEST' AND drawing_id = 'd1'
                   AND revision = 5 AND deleted_at IS NULL) THEN
        RAISE EXCEPTION 'resurrected row is not live';
    END IF;
    IF (SELECT count(*) FROM axionex_private.sync_conflicts
         WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d1'
           AND reason = 'edit-vs-delete') <> 1 THEN
        RAISE EXCEPTION 'pure restore archived a version it did not displace';
    END IF;
    -- (b) Delete it again (HLC 8000, rev 6); a restore stamped BEFORE
    -- that delete (HLC 7000) is stale and loses: archived-loser, the
    -- tombstone stands at rev 6, the loser is archived.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','tombstone','base_revision',5,
            'base_content','{"type":"trendline","price":120}'::jsonb,
            'hlc_ms',8000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":120}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '6' OR v_receipt->0->>'result' <> 'applied' THEN
        RAISE EXCEPTION 're-tombstone failed: %', v_receipt;
    END IF;
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','drawings','kind','upsert','base_revision',6,
            'base_content','{"type":"trendline","price":120}'::jsonb,
            'hlc_ms',7000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','timeframe','1h','drawing_id','d1',
                'drawing','{"type":"trendline","price":120}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'result' <> 'archived-loser' OR v_receipt->0->>'revision' <> '6' THEN
        RAISE EXCEPTION 'stale restore resurrected a deleted row: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drawings WHERE symbol = 'V2_TEST' AND drawing_id = 'd1'
                   AND revision = 6 AND deleted_at IS NOT NULL) THEN
        RAISE EXCEPTION 'stale restore cleared the tombstone';
    END IF;
    IF (SELECT count(*) FROM axionex_private.sync_conflicts
         WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d1'
           AND reason = 'edit-vs-delete') <> 2 THEN
        RAISE EXCEPTION 'stale restore loser not archived';
    END IF;

    -- C. Prefs: disjoint keys merge, same-key divergent archives per key,
    -- base_uncertain: the stored value wins every key the local side
    -- overwrote unseen (A-025), union for one-sided keys.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','chart_preferences','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',1000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','prefs','{"a":1}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '1' THEN RAISE EXCEPTION 'prefs insert failed: %', v_receipt; END IF;
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','chart_preferences','kind','upsert','base_revision',1,
            'base_content','{"a":1}'::jsonb,
            'hlc_ms',2000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','prefs','{"a":1,"b":2}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '2' OR v_receipt->0->>'result' <> 'applied'
       OR v_receipt->0->'content' <> '{"a":1,"b":2}'::jsonb THEN
        RAISE EXCEPTION 'disjoint prefs keys did not merge: %', v_receipt;
    END IF;
    -- Same key, both diverged from base {"a":1,"b":2}: server holds a=2
    -- (rev 3, via a fast-path op), B posts a=99 from base rev 2 with a
    -- newer HLC → B wins, a=2 archived per key.
    PERFORM public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','chart_preferences','kind','upsert','base_revision',2,
            'base_content','{"a":1,"b":2}'::jsonb,
            'hlc_ms',2500,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','prefs','{"a":2,"b":2}'::jsonb,'deleted_at',NULL))));
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','chart_preferences','kind','upsert','base_revision',2,
            'base_content','{"a":1,"b":2}'::jsonb,
            'hlc_ms',3000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','prefs','{"a":99,"b":2}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '4' OR v_receipt->0->>'result' <> 'merged'
       OR v_receipt->0->'content' <> '{"a":99,"b":2}'::jsonb
       OR v_receipt->0->>'archived_field_key' <> 'a'
       OR v_receipt->0->'archived_content' <> '{"a":2}'::jsonb THEN
        RAISE EXCEPTION 'same-key prefs merge failed: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_conflicts
                   WHERE table_name = 'chart_preferences' AND row_key = 'prefs:V2_TEST'
                   AND field_key = 'a' AND reason = 'same-prefs-key-both-edited'
                   AND local_content = '{"a":2}'::jsonb) THEN
        RAISE EXCEPTION 'same-key prefs loser not archived per key';
    END IF;
    -- base_uncertain: base_content NULL with a STALE base_revision
    -- (3, row is at 4) → the merge path runs with the helper's
    -- base-NULL logic (A-025): the stored value wins every key the
    -- local side overwrote unseen — a=99 stays, the local a=7 is
    -- archived 'dead-letter-replay' — and a key the stored row lacks
    -- (c=3) is genuinely new information, so it still wins.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','chart_preferences','kind','upsert','base_revision',3,
            'base_content',NULL,
            'hlc_ms',4000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'symbol','V2_TEST','prefs','{"a":7,"b":2,"c":3}'::jsonb,'deleted_at',NULL))));
    IF v_receipt->0->>'revision' <> '5' OR v_receipt->0->>'result' <> 'merged'
       OR v_receipt->0->'content' <> '{"a":99,"b":2,"c":3}'::jsonb
       OR v_receipt->0->>'archived_field_key' <> 'a'
       OR v_receipt->0->'archived_content' <> '{"a":7}'::jsonb
       OR v_receipt->0->>'archived_reason' <> 'dead-letter-replay' THEN
        RAISE EXCEPTION 'base-uncertain prefs merge failed: %', v_receipt;
    END IF;

    -- D. Paper atomicity: an envelope with a stale account base is
    -- archived whole — nothing applied, balances unchanged.
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','paper_accounts','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',1000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'id',v_paper_acct,'label','V2 paper','balance',1000)),
        jsonb_build_object('table','paper_positions','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',1000,'hlc_counter',0,'hlc_node','tab-a',
            'row', jsonb_build_object('user_id',v_owner,'id',gen_random_uuid(),'account_id',v_paper_acct,
                'symbol','EURUSD','side','LONG','quantity',1,'entry_price',1))));
    IF jsonb_array_length(v_receipt) <> 2 OR v_receipt->0->>'revision' <> '1' OR v_receipt->1->>'revision' <> '1' THEN
        RAISE EXCEPTION 'valid paper envelope failed: %', v_receipt;
    END IF;
    v_receipt := public.axionex_commit_mutations_v2(gen_random_uuid(), jsonb_build_array(
        jsonb_build_object('table','paper_accounts','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',2000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'id',v_paper_acct,
                'label','V2 paper','balance',900)),
        jsonb_build_object('table','paper_positions','kind','upsert','base_revision',0,'base_content',NULL,
            'hlc_ms',2000,'hlc_counter',0,'hlc_node','tab-b',
            'row', jsonb_build_object('user_id',v_owner,'id',gen_random_uuid(),'account_id',v_paper_acct,
                'symbol','EURUSD','side','LONG','quantity',2,'entry_price',1))));
    IF v_receipt->0->>'result' <> 'archived-loser' OR v_receipt->1->>'result' <> 'archived-loser'
       OR v_receipt->0->>'archived_reason' <> 'paper-diverged' THEN
        RAISE EXCEPTION 'diverged paper envelope was not archived whole: %', v_receipt;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.paper_accounts WHERE label = 'V2 paper' AND balance = 1000 AND revision = 1)
       OR EXISTS (SELECT 1 FROM public.paper_positions WHERE quantity = 2) THEN
        RAISE EXCEPTION 'diverged paper envelope partially applied';
    END IF;

    -- F. Op log + conflicts are populated; G. the discard logger works.
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_op_log
                   WHERE table_name = 'drawings' AND row_key = 'drawing:V2_TEST:d1' AND result = 'merged') THEN
        RAISE EXCEPTION 'op log missing the merged drawing op';
    END IF;
    PERFORM public.axionex_log_discarded_op(gen_random_uuid());
    IF NOT EXISTS (SELECT 1 FROM axionex_private.sync_op_log WHERE result = 'discarded-by-owner') THEN
        RAISE EXCEPTION 'discard was not logged';
    END IF;

    -- G. The archive-pull RPC returns the preserved rows, newest
    -- first: a tab that never drained the winning op sees the
    -- same-field loser for d2 and the tombstone-displaced version.
    SELECT public.axionex_list_preserved() INTO v_row;
    IF jsonb_array_length(v_row) < 2 THEN
        RAISE EXCEPTION 'list_preserved returned too few rows: %', v_row;
    END IF;
    -- Newest first: the d2 tombstone archive (created after the d2
    -- same-field archives) sorts before them.
    IF (SELECT min(ord) FROM jsonb_array_elements(v_row) WITH ORDINALITY AS e(row, ord)
        WHERE row->>'row_key' = 'drawing:V2_TEST:d2' AND row->>'reason' = 'edit-vs-delete')
       >=
       (SELECT min(ord) FROM jsonb_array_elements(v_row) WITH ORDINALITY AS e(row, ord)
        WHERE row->>'row_key' = 'drawing:V2_TEST:d2' AND row->>'reason' = 'same-field-both-edited') THEN
        RAISE EXCEPTION 'list_preserved is not newest-first: %', v_row;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_row) AS e(row)
        WHERE row->>'row_key' = 'drawing:V2_TEST:d2'
          AND row->>'field_key' = 'color'
          AND row->>'reason' = 'same-field-both-edited'
          AND row->'local_content'->>'color' = 'green'
    ) THEN
        RAISE EXCEPTION 'list_preserved missing the same-field loser: %', v_row;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_row) AS e(row)
        WHERE row->>'row_key' = 'drawing:V2_TEST:d2'
          AND row->>'reason' = 'edit-vs-delete'
          AND row->'local_content'->>'color' = 'blue'
    ) THEN
        RAISE EXCEPTION 'list_preserved missing the tombstone loser: %', v_row;
    END IF;
END $$;
RESET ROLE;
SELECT 'PASS: sync v2 RPC (per-field drawing merge, tombstone archive, prefs, paper atomicity, archive pull, op log, owner gating)' AS evidence;
