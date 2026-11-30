-- Exercises the staged implementation against the same isolated PostgreSQL
-- database used by the owner security gate. No production connections.
SET ROLE anon;
DO $$
BEGIN
    BEGIN
        PERFORM public.axionex_commit_mutations(gen_random_uuid(), '[]'::jsonb);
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
        PERFORM public.axionex_commit_mutations(gen_random_uuid(), '[]'::jsonb);
        RAISE EXCEPTION 'nonowner RPC execution allowed';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END $$;
SET request.jwt.claims TO '{"sub":"7d25ea41-6e15-4047-b12c-6aa4f4e17dd7","email":"cyberproggrame@gmail.com","app_metadata":{"nexus_owner":true}}';
DO $$
DECLARE
    v_owner uuid := auth.uid();
    v_first_id uuid := gen_random_uuid();
    v_base jsonb := jsonb_build_object('user_id', v_owner, 'symbol', 'CAS_TEST',
                    'drawing_id', 'one', 'drawing', '{"type":"trendline"}'::jsonb);
    v_first jsonb;
    v_second jsonb;
    v_account uuid := gen_random_uuid();
    v_position uuid := gen_random_uuid();
    v_order uuid := gen_random_uuid();
    v_history uuid := gen_random_uuid();
    v_paper jsonb;
    v_bad jsonb;
    v_paper_id uuid := gen_random_uuid();
    v_receipt jsonb;
BEGIN
    v_first := jsonb_build_array(jsonb_build_object('table','drawings','expected_revision',0,'row',v_base));
    v_receipt := public.axionex_commit_mutations(v_first_id,v_first);
    IF v_receipt->0->>'revision' <> '1' THEN RAISE EXCEPTION 'invalid first receipt'; END IF;
    BEGIN
        PERFORM public.axionex_commit_mutations(gen_random_uuid(),v_first);
        RAISE EXCEPTION 'stale create accepted';
    EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
    END;
    v_second := jsonb_build_array(jsonb_build_object('table','drawings','expected_revision',1,
        'row',v_base || jsonb_build_object('drawing','{"type":"rectangle"}'::jsonb)));
    PERFORM public.axionex_commit_mutations(gen_random_uuid(),v_second);
    IF public.axionex_commit_mutations(v_first_id,v_first) IS DISTINCT FROM v_receipt THEN
        RAISE EXCEPTION 'historical retry lost its receipt';
    END IF;
    BEGIN
        PERFORM public.axionex_commit_mutations(v_first_id,v_second);
        RAISE EXCEPTION 'operation ID reused with different payload';
    EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
    END;
    BEGIN
        PERFORM public.axionex_commit_mutations(gen_random_uuid(),
            jsonb_build_array(jsonb_build_object('table','drawings','expected_revision',99,'row',v_base)));
        RAISE EXCEPTION 'unobserved high base accepted';
    EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
    END;
    IF NOT EXISTS (SELECT 1 FROM public.drawings WHERE symbol='CAS_TEST' AND drawing_id='one'
                   AND revision=2 AND drawing='{"type":"rectangle"}'::jsonb) THEN
        RAISE EXCEPTION 'stale retry modified the latest row';
    END IF;

    v_paper := jsonb_build_array(
        jsonb_build_object('table','paper_accounts','expected_revision',0,'row',
            jsonb_build_object('user_id',v_owner,'id',v_account,'label','CAS paper','balance',1000)),
        jsonb_build_object('table','paper_positions','expected_revision',0,'row',
            jsonb_build_object('user_id',v_owner,'id',v_position,'account_id',v_account,
                'symbol','EURUSD','side','LONG','quantity',1,'entry_price',1)),
        jsonb_build_object('table','paper_orders','expected_revision',0,'row',
            jsonb_build_object('user_id',v_owner,'id',v_order,'account_id',v_account,
                'symbol','EURUSD','side','BUY','type','MARKET','quantity',1)),
        jsonb_build_object('table','paper_history','expected_revision',0,'row',
            jsonb_build_object('user_id',v_owner,'id',v_history,'account_id',v_account,
                'symbol','EURUSD','side','LONG','quantity',1,'entry_price',1,'exit_price',2))
    );
    v_bad := jsonb_set(v_paper,'{3,row,quantity}','null'::jsonb);
    BEGIN
        PERFORM public.axionex_commit_mutations(v_paper_id,v_bad);
        RAISE EXCEPTION 'invalid fourth write accepted';
    EXCEPTION WHEN not_null_violation THEN NULL;
    END;
    IF EXISTS (SELECT 1 FROM public.paper_accounts WHERE id=v_account)
       OR EXISTS (SELECT 1 FROM public.paper_positions WHERE id=v_position)
       OR EXISTS (SELECT 1 FROM public.paper_orders WHERE id=v_order)
       OR EXISTS (SELECT 1 FROM axionex_private.sync_receipts WHERE operation_id=v_paper_id) THEN
        RAISE EXCEPTION 'failed paper transaction was partially committed';
    END IF;
    v_receipt := public.axionex_commit_mutations(v_paper_id,v_paper);
    IF jsonb_array_length(v_receipt) <> 4
       OR public.axionex_commit_mutations(v_paper_id,v_paper) IS DISTINCT FROM v_receipt
       OR NOT EXISTS (SELECT 1 FROM public.paper_accounts WHERE id=v_account AND revision=1)
       OR NOT EXISTS (SELECT 1 FROM public.paper_positions WHERE id=v_position AND revision=1)
       OR NOT EXISTS (SELECT 1 FROM public.paper_orders WHERE id=v_order AND revision=1)
       OR NOT EXISTS (SELECT 1 FROM public.paper_history WHERE id=v_history AND revision=1) THEN
        RAISE EXCEPTION 'paper transaction or idempotency failed';
    END IF;
    BEGIN
        PERFORM public.axionex_commit_mutations(gen_random_uuid(),
            jsonb_set(jsonb_set(v_paper,'{0,expected_revision}','1'::jsonb),
                '{1,row,account_id}',to_jsonb(gen_random_uuid())));
        RAISE EXCEPTION 'cross-account child accepted';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
    IF EXISTS (SELECT 1 FROM public.paper_accounts WHERE id=v_account AND revision<>1) THEN
        RAISE EXCEPTION 'rejected paper transaction advanced account';
    END IF;
END $$;
RESET ROLE;
SELECT 'PASS: staged expected-base CAS, durable idempotency, atomic paper rollback and owner authorization' AS evidence;

SET ROLE authenticated;
DO $$
DECLARE
    v_owner uuid := auth.uid();
    v_operations jsonb;
    v_updated jsonb;
    v_op jsonb;
    v_receipt jsonb;
BEGIN
    v_operations := jsonb_build_array(
      jsonb_build_object('table','watchlists','expected_revision',0,'row',jsonb_build_object('user_id',v_owner,'name','atomic test')),
      jsonb_build_object('table','watchlist_favorites','expected_revision',0,'row',jsonb_build_object('user_id',v_owner,'symbol','ATOMIC_TEST')),
      jsonb_build_object('table','chart_templates','expected_revision',0,'row',jsonb_build_object('user_id',v_owner,'name','atomic test')),
      jsonb_build_object('table','journal_entries','expected_revision',0,'row',jsonb_build_object('user_id',v_owner,'id',gen_random_uuid())),
      jsonb_build_object('table','alerts','expected_revision',0,'row',jsonb_build_object('user_id',v_owner,'id',gen_random_uuid(),'symbol','ATOMIC_TEST')),
      jsonb_build_object('table','workspaces','expected_revision',0,'row',jsonb_build_object('user_id',v_owner,'name','atomic test')),
      jsonb_build_object('table','indicator_settings','expected_revision',0,'row',jsonb_build_object('user_id',v_owner,'symbol','ATOMIC_TEST','indicator_id','sma')),
      jsonb_build_object('table','replay_configs','expected_revision',0,'row',jsonb_build_object('user_id',v_owner,'name','atomic test')),
      jsonb_build_object('table','replay_profiles','expected_revision',0,'row',jsonb_build_object('user_id',v_owner,'name','atomic test')),
      jsonb_build_object('table','chart_preferences','expected_revision',0,'row',jsonb_build_object('user_id',v_owner,'symbol','ATOMIC_TEST'))
    );
    v_receipt := public.axionex_commit_mutations(gen_random_uuid(),v_operations);
    IF jsonb_array_length(v_receipt) <> 10 THEN RAISE EXCEPTION 'missing collection receipts'; END IF;
    v_updated := '[]'::jsonb;
    FOR v_op IN SELECT value FROM jsonb_array_elements(v_operations) LOOP
      v_updated := v_updated || jsonb_build_array(jsonb_set(
        jsonb_set(v_op,'{expected_revision}','1'::jsonb),'{row,deleted_at}',to_jsonb(now())));
    END LOOP;
    v_receipt := public.axionex_commit_mutations(gen_random_uuid(),v_updated);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_receipt) AS e(r) WHERE r->>'revision' <> '2') THEN
      RAISE EXCEPTION 'collection update did not advance exactly once';
    END IF;
    BEGIN
      PERFORM public.axionex_commit_mutations(gen_random_uuid(),v_operations);
      RAISE EXCEPTION 'stale collection batch accepted';
    EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
    END;
END $$;
RESET ROLE;
SELECT 'PASS: expected-base protocol covers all 15 revisioned tables' AS evidence;

SET ROLE authenticated;
DO $$
DECLARE snap jsonb := public.axionex_read_paper_snapshot();
BEGIN
    IF snap IS NULL OR jsonb_array_length(snap->'accounts') IS DISTINCT FROM 1
       OR jsonb_array_length(snap->'positions') IS DISTINCT FROM 1
       OR jsonb_array_length(snap->'orders') IS DISTINCT FROM 1
       OR jsonb_array_length(snap->'history') IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'atomic read omitted paper entities';
    END IF;
END $$;
SET request.jwt.claims TO '{"sub":"22222222-2222-4222-8222-222222222222","email":"other@example.com","app_metadata":{"nexus_owner":true}}';
DO $$ BEGIN
  IF public.axionex_read_paper_snapshot() IS NOT NULL THEN RAISE EXCEPTION 'nonowner paper snapshot disclosed'; END IF;
END $$;
RESET ROLE;
SELECT 'PASS: consistent paper snapshot and owner isolation' AS evidence;
