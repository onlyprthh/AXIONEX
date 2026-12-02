-- A-025 (3 Dec 2026): a client that never saw the server row must never
-- win ANY key it cannot have observed — not just "".
--
-- Proven live 3 Dec 2026 ~01:39 IST: the drain-gate fix (main 18c8a78)
-- failed verification 3 pass / 3 fail. The A-021 guard held for the
-- base-0 ops (the colours survived), but plain HLC LWW in the
-- base-NULL branch flipped the non-string keys: sessionBreaks,
-- showVolume, sessionBreaksLineStyle and the margins went to the fresh
-- browser's defaults at rev 937, because the fresh browser's newer HLC
-- beat the stored row on every key that was not ""-vs-string. The
-- A-021 guard only covered ""-vs-string; every other differing key
-- fell through to plain LWW.
--
-- New rule, base-NULL branch only: for a key both sides hold with
-- different values, the STORED (remote) value always wins and the
-- local value is archived as the loser (reason 'dead-letter-replay').
-- A client with no observed base cannot have observed ANY stored
-- value, so none of its values is an edit — its "" is ignorance, and
-- so is its false / "dashed" / "10". The A-021 ""-vs-string case is
-- subsumed by this rule. The only local values that still win are
-- keys the server row lacks: genuinely new information, nothing was
-- overwritten unseen. A deliberate overwrite is only possible with a
-- known base, where the 3-way rules below still let the newer HLC win.
--
-- The TypeScript mirror is mergePrefsKeysUncertainBase in
-- src/services/sync/merge.ts — the two must stay in agreement.
-- Per-key 3-way merge for chart_preferences (the client's
-- mergePrefsKeys / mergePrefsKeysUncertainBase, mirrored).
-- p_base NULL means base_uncertain: the stored value wins every key
-- the local side overwrote unseen (archived 'dead-letter-replay');
-- union for one-sided keys.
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
                -- A key the stored row lacks is genuinely new
                -- information from the client: it wins (nothing was
                -- overwritten unseen).
                o_merged := o_merged || jsonb_build_object(v_key, v_l);
            -- A-025: a client with no observed base cannot have
            -- observed ANY stored value, so for every key both sides
            -- hold with different values the stored value wins and
            -- the local value is archived as the loser. This subsumes
            -- the A-021 ""-vs-string rule ("" is just one unseen
            -- value among others: false, "dashed", margins …).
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
