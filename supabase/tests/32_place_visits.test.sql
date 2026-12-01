-- 決策 0013 A：地點與造訪分開。再訪是 visit_of 指向地點那一列的另一列（visit_note 為這次造訪的說明）；
-- visit_of 建立後不可修改、只能指向同一行程的地點；地點的欄位同步到每一次造訪（停留與時段不同步）；
-- 設定檔匯入失敗時整份回復（不留下再訪、預訂或清單）。
-- O：Owner；C：Companion
begin;
select plan(23);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000002a1', 'vo@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000002a2', 'vc@example.test', 'authenticated', 'authenticated');
insert into public.trips (id, name, owner_id, status) values
  ('a2200000-0000-0000-0000-000000000001', '規劃中', '00000000-0000-0000-0000-0000000002a1', 'planning'),
  ('a2200000-0000-0000-0000-000000000002', '已鎖定', '00000000-0000-0000-0000-0000000002a1', 'locked'),
  ('a2200000-0000-0000-0000-000000000003', '別的行程', '00000000-0000-0000-0000-0000000002a1', 'planning');
insert into public.trip_members (trip_id, user_id, role) values
  ('a2200000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000002a2', 'companion'),
  ('a2200000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000002a2', 'companion');
insert into public.trip_baselines (trip_id, version, data, confirmed_at)
select id, 1, jsonb_build_object('start_date', '2026-12-01', 'end_date', '2026-12-03', 'fixed_activities', '[]'::jsonb, 'lodgings', '[]'::jsonb), now()
from public.trips where id in ('a2200000-0000-0000-0000-000000000001', 'a2200000-0000-0000-0000-000000000002', 'a2200000-0000-0000-0000-000000000003');
insert into public.days (trip_id, date, status) values
  ('a2200000-0000-0000-0000-000000000002', '2026-12-01', 'approved'),
  ('a2200000-0000-0000-0000-000000000002', '2026-12-02', 'approved'),
  ('a2200000-0000-0000-0000-000000000002', '2026-12-03', 'approved');

create function pg_temp.item(p_id uuid, p_trip uuid, p_life text) returns void language sql as $$
  insert into public.itinerary_items (id, trip_id, name_zh, type, suggested_stay_minutes, priority, weather_dependency,
    recommendation_reason, score_personal_value, score_uniqueness, score_geographic_fit, score_time_cost, score_transport_cost,
    score_weather_dependency, score_time_slot_dependency, score_substitutability, verification_status, lifecycle_status, candidate_role, origin)
  values (p_id, p_trip, '新宿華盛頓飯店', 'activity', 30, 3, 'medium', '測試', 0, 0, 0, 0, 0, 0, 0, 0,
    'user_confirmed', p_life::public.lifecycle_status, 'primary', 'user');
$$;
select pg_temp.item('a2400000-0000-0000-0000-000000000001', 'a2200000-0000-0000-0000-000000000001', 'verified');
select pg_temp.item('a2400000-0000-0000-0000-000000000011', 'a2200000-0000-0000-0000-000000000002', 'locked');
select pg_temp.item('a2400000-0000-0000-0000-000000000021', 'a2200000-0000-0000-0000-000000000003', 'verified');
update public.itinerary_items set scheduled_date = '2026-12-01', scheduled_start = '09:00', scheduled_end = '09:30'
  where id in ('a2400000-0000-0000-0000-000000000001', 'a2400000-0000-0000-0000-000000000011');

create function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
end;
$$;
create function pg_temp.version(p_trip uuid) returns integer language sql security definer as $$
  select current_version from public.trips where id = p_trip;
$$;
grant execute on function pg_temp.version(uuid) to authenticated;
create function pg_temp.count(p_sql text) returns integer language plpgsql security definer as $$
declare v integer;
begin
  execute p_sql into v;
  return v;
end;
$$;
grant execute on function pg_temp.count(text) to authenticated;
create function pg_temp.visit(p_id text, p_of text, p_note text, p_date text) returns jsonb language sql as $$
  select jsonb_build_object('op', 'add_item', 'itemId', p_id,
    'item', jsonb_build_object('name_zh', '新宿華盛頓飯店', 'type', 'activity', 'address', null, 'suggested_stay_minutes', 30, 'note', null,
      'place_id', null, 'visit_of', p_of, 'visit_note', p_note),
    'date', p_date, 'start', '15:00', 'end', '15:30');
$$;
grant execute on function pg_temp.visit(text, text, text, text) to authenticated;

-- 1 欄位 ------------------------------------------------------------------------------------------
select col_type_is('public', 'itinerary_items', 'visit_of', 'uuid', '再訪指向地點那一列');
select col_type_is('public', 'itinerary_items', 'visit_note', 'text', '這次造訪的說明');
select fk_ok('public', 'itinerary_items', 'visit_of', 'public', 'itinerary_items', 'id', 'visit_of 參照 itinerary_items');
select is(has_column_privilege('authenticated', 'public.itinerary_items', 'visit_note', 'UPDATE'), false, 'authenticated 不可直接改造訪說明');
select is(private.item_fields_valid('{"visit_of": "a2400000-0000-0000-0000-000000000001"}'::jsonb, false), false, '修改時不可指定 visit_of');
select is(private.item_fields_valid(jsonb_build_object('visit_note', repeat('字', 81)), false), false, '造訪說明最多 80 字');

-- 2 建立再訪（鎖定前直接寫入）--------------------------------------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000002a2');
select lives_ok($$select public.edit_trip_items('a2200000-0000-0000-0000-000000000001',
  jsonb_build_array(pg_temp.visit('a2400000-0000-0000-0000-000000000002', 'a2400000-0000-0000-0000-000000000001', '領取行李', '2026-12-03')), '[]')$$,
  'Companion 建立再訪');
reset role;
select results_eq($$select visit_of::text, visit_note, scheduled_date::text, verification_status::text from public.itinerary_items
  where id = 'a2400000-0000-0000-0000-000000000002'$$,
  $$values ('a2400000-0000-0000-0000-000000000001', '領取行李', '2026-12-03', 'user_confirmed')$$, '再訪寫入 visit_of、說明與日期');

select pg_temp.as_user('00000000-0000-0000-0000-0000000002a2');
select throws_ok($$select public.edit_trip_items('a2200000-0000-0000-0000-000000000001',
  jsonb_build_array(pg_temp.visit('a2400000-0000-0000-0000-000000000003', 'a2400000-0000-0000-0000-000000000002', '再訪的再訪', '2026-12-02')), '[]')$$,
  '22023', null, '再訪只能指向地點那一列（不能指向另一次再訪）');
select throws_ok($$select public.edit_trip_items('a2200000-0000-0000-0000-000000000001',
  jsonb_build_array(pg_temp.visit('a2400000-0000-0000-0000-000000000004', 'a2400000-0000-0000-0000-000000000021', '別的行程', '2026-12-02')), '[]')$$,
  '22023', null, '再訪只能指向同一行程的地點');
reset role;
select throws_ok($$update public.itinerary_items set visit_of = null where id = 'a2400000-0000-0000-0000-000000000002'$$,
  '22023', null, 'visit_of 建立後不可修改');

-- 3 地點欄位同步到每一次造訪；停留與時段不同步 ------------------------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000002a2');
select lives_ok($$select public.update_trip_item('a2400000-0000-0000-0000-000000000001',
  '{"name_zh": "新宿華盛頓飯店本館", "note": "大廳在 3 樓", "area": "新宿", "suggested_stay_minutes": 20}')$$, '修改地點');
reset role;
select results_eq($$select name_zh, note, area, suggested_stay_minutes, scheduled_date::text from public.itinerary_items
  where id = 'a2400000-0000-0000-0000-000000000002'$$,
  $$values ('新宿華盛頓飯店本館', '大廳在 3 樓', '新宿', 30, '2026-12-03')$$, '名稱、備註、地區同步到再訪；停留與日期不變');
select pg_temp.as_user('00000000-0000-0000-0000-0000000002a2');
select lives_ok($$select public.update_trip_item('a2400000-0000-0000-0000-000000000002', '{"visit_note": "寄放行李", "address": "西新宿 3-2-9"}')$$,
  '修改再訪的說明與地址');
reset role;
select results_eq($$select (select address from public.itinerary_items where id = 'a2400000-0000-0000-0000-000000000001'),
  (select visit_note from public.itinerary_items where id = 'a2400000-0000-0000-0000-000000000001'),
  (select visit_note from public.itinerary_items where id = 'a2400000-0000-0000-0000-000000000002')$$,
  $$values ('西新宿 3-2-9', null::text, '寄放行李')$$, '地址同步回地點；造訪說明各自獨立');

-- 4 失敗的匯入整份回復 -------------------------------------------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000002a2');
select throws_ok($$select public.apply_trip_file('a2200000-0000-0000-0000-000000000001', pg_temp.version('a2200000-0000-0000-0000-000000000001'),
  null, 'direct', jsonb_build_object('operations', jsonb_build_array(
    pg_temp.visit('a2400000-0000-0000-0000-000000000005', 'a2400000-0000-0000-0000-000000000001', '不該存在', '2026-12-02'),
    jsonb_build_object('op', 'update_item', 'itemId', 'a2400000-0000-0000-0000-000000000001', 'fields', '{"suggested_stay_minutes": 0}'::jsonb))),
  '[]', '{2026-12-02}', '{"insert":[{"kind":"ticket","title":"不該存在","starts_at":"2026-12-02T01:00:00Z","timezone":"Asia/Tokyo"}]}',
  '{"insertLists":[{"kind":"todo","title":"不該存在","items":[{"text":"不該存在","checked":false}]}]}')$$,
  '23514', null, '其中一步失敗（停留不合法）');
reset role;
select results_eq($$select (select count(*)::int from public.itinerary_items where visit_note = '不該存在'),
  (select count(*)::int from public.bookings where title = '不該存在'),
  (select count(*)::int from public.checklists where title = '不該存在')$$,
  $$values (0, 0, 0)$$, '失敗時再訪、預訂與清單都沒有寫入');

-- 同一個確認送出兩次：第二次因版本改變而拒絕，不會重複新增
create temp table v0 as select pg_temp.version('a2200000-0000-0000-0000-000000000001') as v;
grant select on v0 to authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000002a2');
select lives_ok($$select public.apply_trip_file('a2200000-0000-0000-0000-000000000001', (select v from v0),
  null, 'direct', jsonb_build_object('operations', jsonb_build_array(
    pg_temp.visit('a2400000-0000-0000-0000-000000000006', 'a2400000-0000-0000-0000-000000000001', '第二次', '2026-12-02'))),
  '[]', '{2026-12-02}', '{}', '{}')$$, '第一次套用');
select throws_ok($$select public.apply_trip_file('a2200000-0000-0000-0000-000000000001', (select v from v0),
  null, 'direct', jsonb_build_object('operations', jsonb_build_array(
    pg_temp.visit('a2400000-0000-0000-0000-000000000007', 'a2400000-0000-0000-0000-000000000001', '第二次', '2026-12-02'))),
  '[]', '{2026-12-02}', '{}', '{}')$$, '40001', null, '同一個確認再送一次被拒絕');
reset role;
select is(pg_temp.count($$select count(*) from public.itinerary_items where visit_note = '第二次'$$), 1, '只有一次再訪');

-- 5 鎖定後 Owner 直接套用再訪（一筆 Change Log）------------------------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000002a1');
select lives_ok($$select public.apply_trip_file('a2200000-0000-0000-0000-000000000002', pg_temp.version('a2200000-0000-0000-0000-000000000002'),
  null, 'applied', jsonb_build_object('changeKind', 'minor_non_incident', 'versionKind', 'minor', 'summary', '匯入設定檔',
    'operations', jsonb_build_array(pg_temp.visit('a2400000-0000-0000-0000-000000000012', 'a2400000-0000-0000-0000-000000000011', '領取行李', '2026-12-03'))),
  null, '{2026-12-03}', '{}', '{}')$$, 'Owner 鎖定後新增再訪');
reset role;
select results_eq($$select visit_of::text, visit_note, lifecycle_status::text from public.itinerary_items where id = 'a2400000-0000-0000-0000-000000000012'$$,
  $$values ('a2400000-0000-0000-0000-000000000011', '領取行李', 'modified')$$, '再訪經提案路徑寫入');

-- 6 刪除地點時再訪一併刪除（外鍵為最後保障）-------------------------------------------------------------
delete from public.itinerary_items where id = 'a2400000-0000-0000-0000-000000000001';
select is(pg_temp.count($$select count(*) from public.itinerary_items where visit_of = 'a2400000-0000-0000-0000-000000000001'$$), 0,
  '地點刪除後沒有留下再訪');

select * from finish();
rollback;
