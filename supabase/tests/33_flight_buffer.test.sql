-- 決策 0013 B：航班起飛前的報到緩衝（bookings.buffer_minutes，null 為預設 120）。只有航班可以填寫，0–600 分鐘；
-- 成員以本人 session 經 RLS 修改，設定檔匯入經 apply_trip_file 寫入。
begin;
select plan(7);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000003a1', 'fo@example.test', 'authenticated', 'authenticated');
insert into public.trips (id, name, owner_id, status) values
  ('a3200000-0000-0000-0000-000000000001', '航班', '00000000-0000-0000-0000-0000000003a1', 'planning');
insert into public.trip_baselines (trip_id, version, data, confirmed_at) values
  ('a3200000-0000-0000-0000-000000000001', 1, jsonb_build_object('start_date', '2026-12-01', 'end_date', '2026-12-02',
    'fixed_activities', '[]'::jsonb, 'lodgings', '[]'::jsonb), now());
insert into public.bookings (id, trip_id, kind, title, starts_at, ends_at, timezone, created_by) values
  ('a3300000-0000-0000-0000-000000000001', 'a3200000-0000-0000-0000-000000000001', 'flight', 'BR197', '2026-12-02T06:00:00Z',
    '2026-12-02T08:30:00Z', 'Asia/Tokyo', '00000000-0000-0000-0000-0000000003a1'),
  ('a3300000-0000-0000-0000-000000000002', 'a3200000-0000-0000-0000-000000000001', 'restaurant', '壽司', '2026-12-01T10:00:00Z',
    null, 'Asia/Tokyo', '00000000-0000-0000-0000-0000000003a1');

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

select col_type_is('public', 'bookings', 'buffer_minutes', 'integer', '報到緩衝（分鐘）');
select throws_ok($$update public.bookings set buffer_minutes = 30 where id = 'a3300000-0000-0000-0000-000000000002'$$, '23514', null,
  '只有航班可以填寫緩衝');
select throws_ok($$update public.bookings set buffer_minutes = 601 where id = 'a3300000-0000-0000-0000-000000000001'$$, '23514', null,
  '緩衝最多 600 分鐘');

select pg_temp.as_user('00000000-0000-0000-0000-0000000003a1');
select lives_ok($$update public.bookings set buffer_minutes = 60 where id = 'a3300000-0000-0000-0000-000000000001'$$, 'Owner 以本人 session 修改緩衝');
select lives_ok($$select public.apply_trip_file('a3200000-0000-0000-0000-000000000001', pg_temp.version('a3200000-0000-0000-0000-000000000001'),
  null, 'none', null, null, null,
  '{"update":[{"id":"a3300000-0000-0000-0000-000000000001","data":{"buffer_minutes":90}}],
    "insert":[{"kind":"flight","title":"CI 101","starts_at":"2026-12-01T00:00:00Z","ends_at":null,"timezone":"Asia/Tokyo","location":null,"note":null,"item_id":null,"buffer_minutes":150}]}',
  '{}')$$, '設定檔匯入寫入緩衝');
reset role;
select is((select buffer_minutes from public.bookings where id = 'a3300000-0000-0000-0000-000000000001'), 90, '修改後為 90 分鐘');
select is((select buffer_minutes from public.bookings where title = 'CI 101'), 150, '新增的航班為 150 分鐘');

select * from finish();
rollback;
