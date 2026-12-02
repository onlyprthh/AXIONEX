-- A-021 (2 Dec 2026): an "unset" ("") from a client that never saw the
-- server row must never blank a stored preference value.
--
-- Proven 2 Dec 2026 ~23:05 IST: a fresh browser signed in, and its very
-- first chart_preferences op (base_content NULL = base_uncertain, full
-- 188-key all-defaults snapshot) merged against the stored preset via
-- per-key LWW — its newer HLC let "" overwrite colorBackground
-- "#9092aa" and candleUpColor "#90bff926", wiping the owner's preset
-- from the server. A second live session then echoed the blank back
-- with a known base, cementing it.
--
-- "" means "not set / use the theme default". A client with no observed
-- base cannot have deliberately cleared the key — its "" is ignorance,
-- not an edit. So in the base-uncertain branch only: an empty-string
-- local value loses to a non-empty-string remote value, and the "" is
-- archived as the loser (reason 'dead-letter-replay', as for the other
-- unseen-overwrite losers in this branch). A deliberate clear is only
-- possible with a known base, where the 3-way rules below still let ""
-- win when the sender observed the stored value first.
--
-- The TypeScript mirror is mergePrefsKeysUncertainBase in
-- src/services/sync/merge.ts — the two must stay in agreement.
-- Per-key 3-way merge for chart_preferences (the client's
-- mergePrefsKeys / mergePrefsKeysUncertainBase, mirrored).
-- p_base NULL means base_uncertain: per-key LWW by HLC, union for
-- one-sided keys, and any key the local side overwrote unseen is
-- archived with reason 'dead-letter-replay'.
-- Returns the merged prefs and a jsonb array of archived losers:
-- [{field_key, content: {key: losing value}, reason}].
-- A loser's value is JSON null (not absent) when the losing side had
-- deleted the key; the TS mirror drops such a key from the archived
-- object instead. The field_key + reason are identical either way.
CREATE OR REPLACE FUNCTION public.axionex_merge_prefs_keys(
    p_base jsonb,
    p_local jsonb,
    p_remote jsonb,
    p_local_ms bigint, p_local_counter integer, p_local_node text,
    p_remote_ms bigint, p_remote_counter integer, p_remote_node text,
    OUT o_merged jsonb,
    OUT o_archived jsonb
) LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    v_key text;
    v_b jsonb;
    v_l jsonb;
    v_r jsonb;
    v_local_wins boolean;
BEGIN
    o_merged := '{}'::jsonb;
    o_archived := '[]'::jsonb;
    v_local_wins := (p_local_ms, p_local_counter, p_local_node) >= (p_remote_ms, p_remote_counter, p_remote_node);
    FOR v_key IN
        SELECT DISTINCT k FROM (
            SELECT jsonb_object_keys(COALESCE(p_base, '{}'::jsonb)) AS k
            UNION SELECT jsonb_object_keys(COALESCE(p_local, '{}'::jsonb))
            UNION SELECT jsonb_object_keys(COALESCE(p_remote, '{}'::jsonb))
        ) s
    LOOP
        v_b := CASE WHEN p_base IS NOT NULL AND (p_base ? v_key) THEN p_base->v_key ELSE NULL END;
        v_l := CASE WHEN p_local ? v_key THEN p_local->v_key ELSE NULL END;
        v_r := CASE WHEN p_remote ? v_key THEN p_remote->v_key ELSE NULL END;
        IF v_l IS NOT DISTINCT FROM v_r THEN
            IF v_l IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_l); END IF;
            CONTINUE;
        END IF;
        IF p_base IS NULL THEN
            IF v_l IS NULL THEN
                o_merged := o_merged || jsonb_build_object(v_key, v_r);
            ELSIF v_r IS NULL THEN
                o_merged := o_merged || jsonb_build_object(v_key, v_l);
            -- A-021: an empty-string local ("unset") never blanks a
            -- stored non-empty string it never saw. The stored value
            -- wins; the "" is archived as the loser.
            ELSIF v_l = '""'::jsonb AND jsonb_typeof(v_r) = 'string' AND (v_r #>> '{}') <> '' THEN
                o_merged := o_merged || jsonb_build_object(v_key, v_r);
                o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_l), 'reason', 'dead-letter-replay'));
            ELSIF v_local_wins THEN
                o_merged := o_merged || jsonb_build_object(v_key, v_l);
                o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_r), 'reason', 'dead-letter-replay'));
            ELSE
                o_merged := o_merged || jsonb_build_object(v_key, v_r);
                o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_l), 'reason', 'dead-letter-replay'));
            END IF;
            CONTINUE;
        END IF;
        IF v_l IS NOT DISTINCT FROM v_b THEN
            IF v_r IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_r); END IF;
            CONTINUE;
        END IF;
        IF v_r IS NOT DISTINCT FROM v_b THEN
            IF v_l IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_l); END IF;
            CONTINUE;
        END IF;
        IF v_local_wins THEN
            IF v_l IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_l); END IF;
            o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_r), 'reason', 'same-prefs-key-both-edited'));
        ELSE
            IF v_r IS NOT NULL THEN o_merged := o_merged || jsonb_build_object(v_key, v_r); END IF;
            o_archived := o_archived || jsonb_build_array(jsonb_build_object('field_key', v_key, 'content', jsonb_build_object(v_key, v_l), 'reason', 'same-prefs-key-both-edited'));
        END IF;
    END LOOP;
END;
$$;
