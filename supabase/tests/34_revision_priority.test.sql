-- 決策 0013 E：設定檔的修訂號（trips.revision：可匯出的內容改變時加一，背景更新不加）與地點的優先順序、最短停留
begin;
select plan(13);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000004a1', 'ro@example.test', 'authenticated', 'authenticated');
insert into public.trips (id, name, owner_id, status) values
  ('a4200000-0000-0000-0000-000000000001', '修訂號', '00000000-0000-0000-0000-0000000004a1', 'planning');
insert into public.trip_baselines (trip_id, version, data, confirmed_at) values
  ('a4200000-0000-0000-0000-000000000001', 1, jsonb_build_object('start_date', '2026-12-01', 'end_date', '2026-12-02',
    'fixed_activities', '[]'::jsonb, 'lodgings', '[]'::jsonb), now());

create function pg_temp.rev() returns integer language sql as $$
  select revision from public.trips where id = 'a4200000-0000-0000-0000-000000000001';
$$;
create function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
end;
$$;
create temp table r (step text, v integer);
grant all on r to authenticated;
insert into r values ('start', pg_temp.rev());

select col_default_is('public', 'trips', 'revision', '1', '修訂號從 1 開始');
select is(has_column_privilege('authenticated', 'public.trips', 'revision', 'UPDATE'), false, 'authenticated 不可直接改修訂號');

-- 成員新增地點：加一
select pg_temp.as_user('00000000-0000-0000-0000-0000000004a1');
select lives_ok($$select public.add_trip_item('a4200000-0000-0000-0000-000000000001',
  '{"name_zh": "淺草寺", "type": "attraction", "address": null, "suggested_stay_minutes": 60, "note": null, "place_id": null,
    "place_priority": "required", "min_stay_minutes": 30}', null, '[]')$$, '新增地點（必去、最短 30 分鐘）');
reset role;
select ok(pg_temp.rev() > (select v from r where step = 'start'), '新增地點後修訂號增加');
select results_eq($$select place_priority::text, min_stay_minutes from public.itinerary_items where name_zh = '淺草寺'
  and trip_id = 'a4200000-0000-0000-0000-000000000001'$$, $$values ('required', 30)$$, '優先順序與最短停留寫入');
select col_default_is('public', 'itinerary_items', 'place_priority', 'preferred'::public.place_priority, '預設為 preferred');
select throws_ok($$update public.itinerary_items set min_stay_minutes = 4 where name_zh = '淺草寺'$$, '23514', null, '最短停留 5–600 分鐘');

-- 背景更新（At Risk、座標）不加
insert into r values ('before_bg', pg_temp.rev());
update public.itinerary_items set at_risk = true, standby = true, zone_minutes = 30
  where trip_id = 'a4200000-0000-0000-0000-000000000001';
select is(pg_temp.rev(), (select v from r where step = 'before_bg'), 'At Risk、Standby 與分區資料不改變修訂號');

-- 預訂、清單、清單項目、行程名稱：加一
select pg_temp.as_user('00000000-0000-0000-0000-0000000004a1');
insert into r values ('before_booking', pg_temp.rev());
insert into public.bookings (trip_id, kind, title, starts_at, timezone, created_by)
  values ('a4200000-0000-0000-0000-000000000001', 'ticket', '門票', '2026-12-01T01:00:00Z', 'Asia/Tokyo', '00000000-0000-0000-0000-0000000004a1');
select ok(pg_temp.rev() > (select v from r where step = 'before_booking'), '新增預訂後修訂號增加');
insert into r values ('before_list', pg_temp.rev());
insert into public.checklists (trip_id, kind, title, created_by)
  values ('a4200000-0000-0000-0000-000000000001', 'todo', '出發前', '00000000-0000-0000-0000-0000000004a1');
select ok(pg_temp.rev() > (select v from r where step = 'before_list'), '新增清單後修訂號增加');
insert into r values ('before_settings', pg_temp.rev());
select lives_ok($$select public.update_trip_settings('a4200000-0000-0000-0000-000000000001', '修訂號（改名）', null, '2026-12-01', '2026-12-02')$$,
  '修改行程設定');
reset role;
select ok(pg_temp.rev() > (select v from r where step = 'before_settings'), '修改行程設定後修訂號增加');

-- 地點的優先順序同步到再訪
insert into public.itinerary_items (id, trip_id, name_zh, type, suggested_stay_minutes, priority, weather_dependency, recommendation_reason,
  score_personal_value, score_uniqueness, score_geographic_fit, score_time_cost, score_transport_cost, score_weather_dependency,
  score_time_slot_dependency, score_substitutability, verification_status, lifecycle_status, origin, visit_of, visit_note)
select 'a4400000-0000-0000-0000-000000000002', trip_id, name_zh, type, 60, 3, 'medium', '測試', 3, 3, 3, 3, 3, 3, 3, 3, 'user_confirmed', 'verified', 'user', id, '再訪'
from public.itinerary_items where name_zh = '淺草寺' and trip_id = 'a4200000-0000-0000-0000-000000000001';
update public.itinerary_items set place_priority = 'optional' where name_zh = '淺草寺' and visit_of is null
  and trip_id = 'a4200000-0000-0000-0000-000000000001';
select is((select place_priority::text from public.itinerary_items where id = 'a4400000-0000-0000-0000-000000000002'), 'optional', '優先順序同步到再訪');

select * from finish();
rollback;
