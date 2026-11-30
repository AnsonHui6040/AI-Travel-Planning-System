-- 決策 0012：行程設定檔往返。項目的新欄位（maps_url、filled_by、source_url、checked_at）與檢查、
-- 成員可填寫的欄位擴充、apply_trip_file 在一個交易內套用（版本已變更或任何一步失敗時行程不變）。
-- O：Owner；C：Companion；V：Viewer
begin;
select plan(32);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000001a1', 'yo@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000001a2', 'yc@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000001a3', 'yv@example.test', 'authenticated', 'authenticated');
insert into public.trips (id, name, owner_id, status) values
  ('a1200000-0000-0000-0000-000000000001', '規劃中', '00000000-0000-0000-0000-0000000001a1', 'planning'),
  ('a1200000-0000-0000-0000-000000000002', '已鎖定', '00000000-0000-0000-0000-0000000001a1', 'locked');
insert into public.trip_members (trip_id, user_id, role) values
  ('a1200000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000001a2', 'companion'),
  ('a1200000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000001a3', 'viewer'),
  ('a1200000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000001a2', 'companion');
insert into public.trip_baselines (trip_id, version, data, confirmed_at) values
  ('a1200000-0000-0000-0000-000000000001', 1, jsonb_build_object('start_date', '2026-12-01', 'end_date', '2026-12-02',
    'fixed_activities', '[]'::jsonb, 'lodgings', '[]'::jsonb), now()),
  ('a1200000-0000-0000-0000-000000000002', 1, jsonb_build_object('start_date', '2026-12-01', 'end_date', '2026-12-02',
    'fixed_activities', '[]'::jsonb, 'lodgings', '[]'::jsonb), now());
insert into public.days (trip_id, date, status) values
  ('a1200000-0000-0000-0000-000000000002', '2026-12-01', 'approved'),
  ('a1200000-0000-0000-0000-000000000002', '2026-12-02', 'approved');

create function pg_temp.item(p_id uuid, p_trip uuid, p_status text, p_life text) returns void language sql as $$
  insert into public.itinerary_items (id, trip_id, name_zh, type, suggested_stay_minutes, priority, weather_dependency,
    recommendation_reason, score_personal_value, score_uniqueness, score_geographic_fit, score_time_cost, score_transport_cost,
    score_weather_dependency, score_time_slot_dependency, score_substitutability, verification_status, lifecycle_status, candidate_role)
  values (p_id, p_trip, '候選', 'attraction', 60, 3, 'medium', '測試', 0, 0, 0, 0, 0, 0, 0, 0,
    p_status::public.verification_status, p_life::public.lifecycle_status, 'primary');
$$;
select pg_temp.item('a1400000-0000-0000-0000-000000000001', 'a1200000-0000-0000-0000-000000000001', 'verified', 'verified');
select pg_temp.item('a1400000-0000-0000-0000-000000000002', 'a1200000-0000-0000-0000-000000000001', 'unverified', 'candidate');
select pg_temp.item('a1400000-0000-0000-0000-000000000011', 'a1200000-0000-0000-0000-000000000002', 'verified', 'locked');
update public.itinerary_items set scheduled_date = '2026-12-01', scheduled_start = '09:00', scheduled_end = '10:00'
  where id = 'a1400000-0000-0000-0000-000000000011';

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
create function pg_temp.item_json(p_name text) returns jsonb language sql as $$
  select jsonb_build_object('name_zh', p_name, 'type', 'restaurant', 'address', null, 'suggested_stay_minutes', 40, 'note', null,
    'place_id', 'ChIJAAAAAAAAAAAAAAAAAAAAAA1', 'area', '淺草',
    'availability', '[{"weekday":1,"start":"10:00","end":"22:00"}]'::jsonb, 'reservation_requirement', 'recommended',
    'maps_url', 'https://www.google.com/maps/search/?api=1&query=a&query_place_id=ChIJAAAAAAAAAAAAAAAAAAAAAA1',
    'source_url', 'https://example.com/ichiran', 'checked_at', '2026-11-30', 'filled_by', 'ai');
$$;
grant execute on function pg_temp.item_json(text) to authenticated;

-- 1 欄位與檢查 ------------------------------------------------------------------------------------
select col_type_is('public', 'itinerary_items', 'maps_url', 'text', 'maps_url 為文字');
select col_type_is('public', 'itinerary_items', 'filled_by', 'item_filled_by', 'filled_by 為 user 或 ai');
select col_default_is('public', 'itinerary_items', 'filled_by', 'user', '預設為使用者填寫');
select col_type_is('public', 'itinerary_items', 'checked_at', 'date', '查詢日期');
select throws_ok($$update public.itinerary_items set maps_url = 'https://evil.example/maps' where id = 'a1400000-0000-0000-0000-000000000001'$$,
  '23514', null, '連結只接受 Google Maps 網域');
select throws_ok($$update public.itinerary_items set maps_url = 'https://maps.google.com@evil.example/' where id = 'a1400000-0000-0000-0000-000000000001'$$,
  '23514', null, '主機名稱後面不可接其他字元');
select lives_ok($$update public.itinerary_items set maps_url = 'https://maps.app.goo.gl/AbCdEf123' where id = 'a1400000-0000-0000-0000-000000000001'$$,
  '短網址可保存（不展開）');
select throws_ok($$update public.itinerary_items set source_url = 'http://example.com/' where id = 'a1400000-0000-0000-0000-000000000001'$$,
  '23514', null, '來源只接受 https');
update public.itinerary_items set maps_url = null where id = 'a1400000-0000-0000-0000-000000000001';

-- 2 權限：RLS 不變；使用者不能直接更新新欄位，只經資料庫函式 ---------------------------------------------
select is(has_column_privilege('authenticated', 'public.itinerary_items', 'maps_url', 'UPDATE'), false, 'authenticated 不可直接改連結');
select is(has_column_privilege('authenticated', 'public.itinerary_items', 'filled_by', 'UPDATE'), false, 'authenticated 不可直接改 filled_by');
select is(has_function_privilege('anon', 'public.apply_trip_file(uuid, integer, jsonb, text, jsonb, jsonb, date[], jsonb, jsonb)', 'execute'), false,
  'anon 不可匯入');
select is(has_function_privilege('service_role', 'public.apply_trip_file(uuid, integer, jsonb, text, jsonb, jsonb, date[], jsonb, jsonb)', 'execute'), false,
  'service_role（AI 背景 job）不可匯入');
select is(private.item_fields_valid('{"maps_url": 1}'::jsonb, false), false, 'maps_url 須為文字');
select is(private.item_fields_valid('{"availability": [{"weekday": 7, "start": "10:00", "end": "11:00"}]}'::jsonb, false), false, '營業時間格式');
select is(private.item_fields_valid('{"rating": 4.5}'::jsonb, false), false, '不接受其他欄位（例如評分）');

-- 3 新增與修改寫入新欄位 -----------------------------------------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000001a2');
select lives_ok($$select public.add_trip_item('a1200000-0000-0000-0000-000000000001', pg_temp.item_json('一蘭'), null, '[]')$$,
  'Companion 新增 AI 填寫的地點');
reset role;
select results_eq($$select filled_by::text, area, reservation_requirement::text, checked_at::text, place_id, jsonb_array_length(availability)
  from public.itinerary_items where name_zh = '一蘭' and trip_id = 'a1200000-0000-0000-0000-000000000001'$$,
  $$values ('ai', '淺草', 'recommended', '2026-11-30', 'ChIJAAAAAAAAAAAAAAAAAAAAAA1', 1)$$, '新欄位寫入，place_id 為使用者提供的值');
select pg_temp.as_user('00000000-0000-0000-0000-0000000001a2');
select lives_ok($$select public.update_trip_item('a1400000-0000-0000-0000-000000000001',
  '{"source_url": "https://example.com/a", "checked_at": "2026-11-29", "filled_by": "ai"}')$$, '修改來源與查詢日期');
reset role;
select is((select filled_by::text from public.itinerary_items where id = 'a1400000-0000-0000-0000-000000000001'), 'ai', '修改後為 AI 填寫');

-- 4 apply_trip_file：一個交易 ---------------------------------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000001a3');
select throws_ok($$select public.apply_trip_file('a1200000-0000-0000-0000-000000000001', pg_temp.version('a1200000-0000-0000-0000-000000000001'),
  null, 'none', null, null, null, '{}', '{}')$$, '42501', null, 'Viewer 不可匯入');

select pg_temp.as_user('00000000-0000-0000-0000-0000000001a2');
select throws_ok($$select public.apply_trip_file('a1200000-0000-0000-0000-000000000001', pg_temp.version('a1200000-0000-0000-0000-000000000001') - 1,
  null, 'none', null, null, null, '{"insert":[{"kind":"ticket","title":"門票","starts_at":"2026-12-01T01:00:00Z","timezone":"Asia/Tokyo"}]}', '{}')$$,
  '40001', null, '行程版本已變更時整份不套用（SH-04）');
select throws_ok($$select public.apply_trip_file('a1200000-0000-0000-0000-000000000001', pg_temp.version('a1200000-0000-0000-0000-000000000001'),
  '{"name":"改名","destination":null,"start":"2026-12-01","end":"2026-12-02"}', 'none', null, null, null, '{}', '{}')$$,
  '42501', null, 'Companion 不可修改行程設定');

-- 失敗的一步（排入未核實的項目）讓同一份檔案的預訂也不寫入
select throws_ok($$select public.apply_trip_file('a1200000-0000-0000-0000-000000000001', pg_temp.version('a1200000-0000-0000-0000-000000000001'),
  null, 'direct', '{"operations":[{"op":"schedule_item","itemId":"a1400000-0000-0000-0000-000000000002","date":"2026-12-01","start":"09:00","end":"10:00"}]}',
  '[]', '{2026-12-01}', '{"insert":[{"kind":"ticket","title":"不該存在","starts_at":"2026-12-01T01:00:00Z","timezone":"Asia/Tokyo"}]}', '{}')$$,
  '55000', null, '未核實的項目不可排入');
select is(pg_temp.count($$select count(*) from public.bookings where title = '不該存在'$$), 0, '失敗時預訂沒有寫入（行程不變）');

select lives_ok($$select public.apply_trip_file('a1200000-0000-0000-0000-000000000001', pg_temp.version('a1200000-0000-0000-0000-000000000001'),
  null, 'direct', jsonb_build_object('operations', jsonb_build_array(
    jsonb_build_object('op', 'add_item', 'itemId', 'a1400000-0000-0000-0000-000000000003', 'item', pg_temp.item_json('匯入的店'),
      'date', '2026-12-02', 'start', '12:00', 'end', '12:40'),
    jsonb_build_object('op', 'schedule_item', 'itemId', 'a1400000-0000-0000-0000-000000000001', 'date', '2026-12-02', 'start', '09:00', 'end', '10:00'))),
  '[]', '{2026-12-02}',
  '{"insert":[{"kind":"ticket","title":"晴空塔門票","starts_at":"2026-12-02T01:00:00Z","ends_at":null,"timezone":"Asia/Tokyo","location":null,"note":null,"item_id":null,"confirmation_code":"ABC123"}]}',
  '{"insertLists":[{"kind":"packing","title":"行李","items":[{"text":"護照","checked":false}]}]}')$$, 'Companion 鎖定前直接套用');
reset role;
select results_eq($$select (select scheduled_start::text from public.itinerary_items where id = 'a1400000-0000-0000-0000-000000000003'),
  (select filled_by::text from public.itinerary_items where id = 'a1400000-0000-0000-0000-000000000003'),
  (select confirmation_code from public.bookings where title = '晴空塔門票'),
  (select count(*)::int from public.checklist_items i join public.checklists l on l.id = i.list_id where l.title = '行李')$$,
  $$values ('12:00:00', 'ai', 'ABC123', 1)$$, '項目、預訂（含使用者提供的預約碼）與清單在同一個交易寫入');

-- 鎖定後：Companion 成為提案、Owner 直接套用並留下一筆 Change Log
select pg_temp.as_user('00000000-0000-0000-0000-0000000001a2');
select lives_ok($$select public.apply_trip_file('a1200000-0000-0000-0000-000000000002', pg_temp.version('a1200000-0000-0000-0000-000000000002'),
  null, 'proposal', '{"changeKind":"minor_non_incident","versionKind":"minor","summary":"匯入設定檔",
    "operations":[{"op":"update_item","itemId":"a1400000-0000-0000-0000-000000000011","fields":{"note":"Companion 的修改"}}]}',
  null, '{2026-12-01}', '{}', '{}')$$, 'Companion 鎖定後送出提案');
reset role;
select is((select note from public.itinerary_items where id = 'a1400000-0000-0000-0000-000000000011'), null, '提案批准前項目不變');
select is(pg_temp.count($$select count(*) from public.proposals where trip_id = 'a1200000-0000-0000-0000-000000000002' and status = 'pending'$$), 1,
  '一個待批准提案');

select pg_temp.as_user('00000000-0000-0000-0000-0000000001a1');
select lives_ok($$select public.apply_trip_file('a1200000-0000-0000-0000-000000000002', pg_temp.version('a1200000-0000-0000-0000-000000000002'),
  '{"name":"已鎖定（改名）","destination":"東京","start":"2026-12-01","end":"2026-12-02"}', 'applied',
  jsonb_build_object('changeKind', 'minor_non_incident', 'versionKind', 'minor', 'summary', '匯入設定檔', 'operations', jsonb_build_array(
    jsonb_build_object('op', 'update_item', 'itemId', 'a1400000-0000-0000-0000-000000000011',
      'fields', jsonb_build_object('source_url', 'https://example.com/b', 'checked_at', '2026-11-30', 'filled_by', 'ai')),
    jsonb_build_object('op', 'add_item', 'itemId', 'a1400000-0000-0000-0000-000000000012', 'item', pg_temp.item_json('鎖定後新增'),
      'date', '2026-12-01', 'start', '11:00', 'end', '11:40'))),
  null, '{2026-12-01}', '{}', '{}')$$, 'Owner 鎖定後直接套用（行程設定與項目）');
reset role;
select results_eq($$select (select name from public.trips where id = 'a1200000-0000-0000-0000-000000000002'),
  (select filled_by::text from public.itinerary_items where id = 'a1400000-0000-0000-0000-000000000011'),
  (select lifecycle_status::text from public.itinerary_items where id = 'a1400000-0000-0000-0000-000000000012'),
  (select count(*)::int from public.versions where trip_id = 'a1200000-0000-0000-0000-000000000002')$$,
  $$values ('已鎖定（改名）', 'ai', 'modified', 1)$$, '設定與項目已套用，只有一筆 Change Log');
select is(pg_temp.count($$select count(*) from public.proposals where trip_id = 'a1200000-0000-0000-0000-000000000002' and status = 'invalidated'$$), 0,
  'Companion 的提案仍待批准（批准時才依版本判定）');

select * from finish();
rollback;
