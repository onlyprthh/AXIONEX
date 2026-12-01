-- Sync v2 repair (2 Dec 2026): resurrect the EURUSD drawings lost in the
-- 2 Dec ~01:04 IST marquee test. The v2 RPC resolved every edit-vs-delete
-- in favour of the delete, so 15 undo-restores were archived as losers and
-- a 16th restore never reached the server. The RPC now resurrects a pure
-- restore (newer HLC + identical content); this migration replays the 15
-- archived restores through the same rule and restores the 16th from its
-- own tombstoned row (which still carries the full pre-delete content).
--
-- This is a MERGE-PATH resurrection, not a raw `deleted_at = NULL`: each
-- row gets revision +1 and a strictly newer HLC, an op-log entry, and its
-- conflict marked restored — so the next client pull adopts the live row
-- instead of re-deleting it. (A bare undelete leaves the old revision and
-- delete HLC in place, so the client's baseline — the tombstone — still
-- wins on pull and the row is re-deleted.)
--
-- Idempotent: part 1 only touches conflicts with status 'preserved' whose
-- rows are still tombstoned; part 2 is guarded the same way. Re-running
-- after a successful repair finds nothing to do. Safe on a fresh database
-- (no conflicts, no tombstones → no-op).

DO $$
DECLARE
    v_conflict record;
    v_row record;
    v_new_revision bigint;
    v_repaired int := 0;
    v_skipped_stale int := 0;
    v_restored_16th boolean := false;
    v_repair_op_id uuid;
    v_now_ms bigint := (extract(epoch FROM now()) * 1000)::bigint;
BEGIN
    -- Part 1: replay preserved edit-vs-delete losers whose restore is
    -- causally newer than the delete (the same gate the fixed RPC
    -- applies: restore HLC strictly newer than the delete's HLC).
    -- All 15 incident restores carry content identical to the
    -- tombstoned row (verified live), so the resurrection is a pure
    -- undelete: nothing is displaced, nothing is archived.
    FOR v_conflict IN
        SELECT c.id, c.user_id, c.row_key, c.local_content,
               c.hlc_ms, c.hlc_counter, c.hlc_node
          FROM axionex_private.sync_conflicts c
         WHERE c.table_name = 'drawings'
           AND c.reason = 'edit-vs-delete'
           AND c.status = 'preserved'
         ORDER BY c.created_at
    LOOP
        SELECT d.id, d.user_id, d.symbol, d.drawing_id, d.drawing,
               d.revision, d.deleted_at, d.hlc_ms, d.hlc_counter, d.hlc_node
          INTO v_row
          FROM public.drawings d
         WHERE 'drawing:' || d.symbol || ':' || d.drawing_id = v_conflict.row_key;
        IF NOT FOUND THEN CONTINUE; END IF;
        -- Already live (a later restore beat the repair to it): the
        -- archive entry is resolved without touching the row.
        IF v_row.deleted_at IS NULL THEN
            UPDATE axionex_private.sync_conflicts
               SET status = 'restored', resolved_at = now()
             WHERE id = v_conflict.id;
            CONTINUE;
        END IF;
        -- HLC gate: a restore stamped before (or at) the delete is a
        -- stale save, not a resurrection — leave it preserved.
        IF (v_conflict.hlc_ms, v_conflict.hlc_counter, v_conflict.hlc_node)
           <= (v_row.hlc_ms, v_row.hlc_counter, v_row.hlc_node) THEN
            v_skipped_stale := v_skipped_stale + 1;
            CONTINUE;
        END IF;
        v_new_revision := v_row.revision + 1;
        UPDATE public.drawings
           SET drawing = v_conflict.local_content,
               deleted_at = NULL,
               revision = v_new_revision,
               hlc_ms = v_conflict.hlc_ms,
               hlc_counter = v_conflict.hlc_counter,
               hlc_node = v_conflict.hlc_node,
               last_op_id = v_conflict.id,
               last_device = 'resurrect-repair',
               updated_at = now()
         WHERE id = v_row.id AND deleted_at IS NOT NULL;
        IF NOT FOUND THEN CONTINUE; END IF;
        INSERT INTO axionex_private.sync_op_log
            (op_id, user_id, table_name, row_key, kind, base_revision,
             base_content, new_content, hlc_ms, hlc_counter, hlc_node,
             result_revision, result)
          VALUES
            (v_conflict.id, v_conflict.user_id, 'drawings', v_conflict.row_key,
             'upsert', v_row.revision, v_row.drawing, v_conflict.local_content,
             v_conflict.hlc_ms, v_conflict.hlc_counter, v_conflict.hlc_node,
             v_new_revision, 'applied')
          ON CONFLICT (op_id, table_name, row_key) DO NOTHING;
        UPDATE axionex_private.sync_conflicts
           SET status = 'restored', resolved_at = now()
         WHERE id = v_conflict.id;
        v_repaired := v_repaired + 1;
    END LOOP;

    -- Part 2: the 16th marquee-test deletion (drawing
    -- 128e4ba7-b13a-4c65-ba05-e325fca3d678, trendline, FX:EURUSD) has no
    -- preserved conflict — its restore never reached the server — so it
    -- is restored from its own tombstoned row, which still carries the
    -- full pre-delete content. Stamped with a fresh HLC strictly newer
    -- than the delete's (wall-clock now on the same node), so the next
    -- client pull adopts it. Guarded by the tombstone still being set,
    -- so re-running is a no-op.
    SELECT d.id, d.user_id, d.symbol, d.drawing_id, d.drawing,
           d.revision, d.deleted_at, d.hlc_ms, d.hlc_counter, d.hlc_node
      INTO v_row
      FROM public.drawings d
     WHERE d.symbol = 'FX:EURUSD'
       AND d.drawing_id = '128e4ba7-b13a-4c65-ba05-e325fca3d678';
    IF FOUND AND v_row.deleted_at IS NOT NULL THEN
        v_new_revision := v_row.revision + 1;
        v_repair_op_id := gen_random_uuid();
        UPDATE public.drawings
           SET drawing = v_row.drawing,
               deleted_at = NULL,
               revision = v_new_revision,
               hlc_ms = GREATEST(v_row.hlc_ms, v_now_ms),
               hlc_counter = CASE WHEN v_now_ms > v_row.hlc_ms THEN 0 ELSE v_row.hlc_counter + 1 END,
               hlc_node = v_row.hlc_node,
               last_op_id = v_repair_op_id,
               last_device = 'resurrect-repair',
               updated_at = now()
         WHERE id = v_row.id AND deleted_at IS NOT NULL;
        IF FOUND THEN
            INSERT INTO axionex_private.sync_op_log
                (op_id, user_id, table_name, row_key, kind, base_revision,
                 base_content, new_content, hlc_ms, hlc_counter, hlc_node,
                 result_revision, result)
              VALUES
                (v_repair_op_id, v_row.user_id, 'drawings',
                 'drawing:FX:EURUSD:128e4ba7-b13a-4c65-ba05-e325fca3d678',
                 'upsert', v_row.revision, v_row.drawing, v_row.drawing,
                 GREATEST(v_row.hlc_ms, v_now_ms),
                 CASE WHEN v_now_ms > v_row.hlc_ms THEN 0 ELSE v_row.hlc_counter + 1 END,
                 v_row.hlc_node, v_new_revision, 'applied')
              ON CONFLICT (op_id, table_name, row_key) DO NOTHING;
            v_restored_16th := true;
        END IF;
    END IF;

    RAISE NOTICE 'resurrect repair: % conflict rows resurrected, % skipped stale, 16th restored: %',
        v_repaired, v_skipped_stale, v_restored_16th;
END $$;
