-- 決策 0014 M1：OAuth client（agent）的 token（JWT 有 client_id）不能讀寫預訂、記帳、記憶與敏感欄位；
-- 同一位使用者的一般 session（沒有 client_id）不受影響；行程、項目、清單與編輯函式對 OAuth token 仍開放（MCP 工具需要）。
-- AS RESTRICTIVE policy 擋資料表；security definer 函式略過 RLS，在函式開頭以 42501 拒絕。
begin;
select plan(30);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000035a1', 'mo@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000035a2', 'mc@example.test', 'authenticated', 'authenticated');
insert into public.trips (id, name, owner_id, status) values
  ('a3500000-0000-0000-0000-000000000001', '東京', '00000000-0000-0000-0000-0000000035a1', 'planning');
insert into public.trip_members (trip_id, user_id, role) values
  ('a3500000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035a2', 'companion');
insert into public.itinerary_items (id, trip_id, name_zh, type, suggested_stay_minutes, priority, weather_dependency,
  recommendation_reason, score_personal_value, score_uniqueness, score_geographic_fit, score_time_cost, score_transport_cost,
  score_weather_dependency, score_time_slot_dependency, score_substitutability) values
  ('a3500000-0000-0000-0000-0000000000a1', 'a3500000-0000-0000-0000-000000000001', '淺草寺', 'attraction', 60, 3, 'low', '測試', 0, 0, 0, 0, 0, 0, 0, 0);

-- 以超級使用者建立各資料表的測試資料（記帳、預訂、記憶、清單）
insert into public.bookings (trip_id, kind, title, starts_at, ends_at, timezone, location, confirmation_code, note, created_by) values
  ('a3500000-0000-0000-0000-000000000001', 'restaurant', '壽司晚餐', '2027-01-10 19:00+09', '2027-01-10 20:30+09', 'Asia/Tokyo', '銀座', 'ZX9QK2', '靠窗',
   '00000000-0000-0000-0000-0000000035a1');
insert into public.expense_settings (trip_id, currency, updated_by) values
  ('a3500000-0000-0000-0000-000000000001', 'TWD', '00000000-0000-0000-0000-0000000035a1');
insert into public.expense_rates (trip_id, currency, rate, updated_by) values
  ('a3500000-0000-0000-0000-000000000001', 'JPY', 0.21, '00000000-0000-0000-0000-0000000035a1');
insert into public.expenses (id, trip_id, amount, currency, paid_by, spent_on, category, created_by) values
  ('a3500000-0000-0000-0000-0000000000e1', 'a3500000-0000-0000-0000-000000000001', 900, 'TWD', '00000000-0000-0000-0000-0000000035a1',
   '2027-01-10', 'food', '00000000-0000-0000-0000-0000000035a1');
insert into public.expense_shares (expense_id, trip_id, user_id, amount) values
  ('a3500000-0000-0000-0000-0000000000e1', 'a3500000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035a1', 450),
  ('a3500000-0000-0000-0000-0000000000e1', 'a3500000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035a2', 450);
insert into public.expense_settlements (trip_id, from_user, to_user, amount, currency, paid_on, recorded_by) values
  ('a3500000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035a2', '00000000-0000-0000-0000-0000000035a1', 450, 'TWD',
   '2027-01-11', '00000000-0000-0000-0000-0000000035a1');
insert into public.memories (owner_id, layer, kind, item, value, unit, source) values
  ('00000000-0000-0000-0000-0000000035a1', 'personal', 'constraint', '每日步行上限', '12', '公里', 'manual');
insert into public.memory_proposals (id, owner_id, trip_id, layer, kind, item, value, reason) values
  ('a3500000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000035a1', 'a3500000-0000-0000-0000-000000000001',
   'personal', 'preference', '早起', '偏好早起', '測試');
insert into public.checklists (trip_id, kind, title, created_by) values
  ('a3500000-0000-0000-0000-000000000001', 'todo', '出發前', '00000000-0000-0000-0000-0000000035a1');

-- 模擬已登入的使用者；p_client 有值時，JWT 帶 client_id（OAuth client 發出的 token）
create function pg_temp.as_user(p uuid, p_client text default null) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_strip_nulls(json_build_object('sub', p, 'role', 'authenticated', 'client_id', p_client))::text, true);
end;
$$;

-- 執行一段 SQL，回傳影響的列數（RLS 擋下時為 0）
create function pg_temp.affected(p_sql text) returns integer language plpgsql as $$
declare v integer;
begin
  execute p_sql;
  get diagnostics v = row_count;
  return v;
end;
$$;

-- 結構與權限 ------------------------------------------------------------------
select is((select count(*)::int from pg_policies where schemaname = 'public' and policyname = 'deny_oauth_client' and permissive = 'RESTRICTIVE'
  and tablename in ('bookings', 'expense_settings', 'expense_rates', 'expenses', 'expense_shares', 'expense_settlements', 'memories',
    'memory_proposals', 'member_sensitive_fields')), 9, '九張資料表各有一個 RESTRICTIVE policy');
select ok(not has_function_privilege('anon', 'private.is_oauth_client()', 'execute')
  and not has_function_privilege('service_role', 'private.is_oauth_client()', 'execute'), 'anon 與 service_role 不能執行 is_oauth_client');

-- 一般 session（沒有 client_id）：全部可用 -------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000035a1');
select is(private.is_oauth_client(), false, '沒有 client_id：不是 OAuth client');
select lives_ok($$select public.save_sensitive_field('a3500000-0000-0000-0000-000000000001', 'full_name', '王小明')$$, '一般 session 可以儲存敏感欄位');
select ok((select count(*) from public.bookings) > 0 and (select count(*) from public.expenses) > 0 and (select count(*) from public.expense_shares) > 0
  and (select count(*) from public.expense_settings) > 0 and (select count(*) from public.expense_rates) > 0
  and (select count(*) from public.expense_settlements) > 0 and (select count(*) from public.memories) > 0
  and (select count(*) from public.memory_proposals) > 0 and (select count(*) from public.member_sensitive_fields) > 0,
  '一般 session 讀得到預訂、記帳、記憶與敏感欄位');
select is((select count(*)::int from public.list_trip_sensitive_fields('a3500000-0000-0000-0000-000000000001')), 1, '一般 session 讀得到敏感欄位函式的結果');
select is((select count(*)::int from public.trip_memories('a3500000-0000-0000-0000-000000000001')), 1, '一般 session 讀得到行程記憶');

-- OAuth client 的 token：資料表讀不到 -------------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000035a1', 'client-1');
select is(private.is_oauth_client(), true, '有 client_id：是 OAuth client');
select is((select count(*)::int from public.bookings), 0, 'OAuth token 讀不到預訂');
select is((select count(*)::int from public.expenses) + (select count(*)::int from public.expense_shares) + (select count(*)::int from public.expense_settings)
  + (select count(*)::int from public.expense_rates) + (select count(*)::int from public.expense_settlements), 0, 'OAuth token 讀不到任何記帳資料');
select is((select count(*)::int from public.memories) + (select count(*)::int from public.memory_proposals), 0, 'OAuth token 讀不到記憶與旅後記憶提案');
select is((select count(*)::int from public.member_sensitive_fields), 0, 'OAuth token 讀不到敏感欄位資料表');

-- 行程、項目、清單仍可讀 ------------------------------------------------------------
select is((select count(*)::int from public.trips), 1, 'OAuth token 讀得到行程');
select is((select count(*)::int from public.itinerary_items), 1, 'OAuth token 讀得到項目');
select is((select count(*)::int from public.checklists), 1, 'OAuth token 讀得到清單');

-- OAuth client 的 token：資料表寫不進 ---------------------------------------------------
select throws_ok($$insert into public.bookings (trip_id, kind, title, starts_at, timezone, created_by)
  values ('a3500000-0000-0000-0000-000000000001', 'ticket', '門票', '2027-01-10 10:00+09', 'Asia/Tokyo', '00000000-0000-0000-0000-0000000035a1')$$,
  '42501', null, 'OAuth token 不能新增預訂');
select throws_ok($$insert into public.expense_settings (trip_id, currency, updated_by)
  values ('a3500000-0000-0000-0000-000000000001', 'JPY', '00000000-0000-0000-0000-0000000035a1')$$, '42501', null, 'OAuth token 不能寫入記帳設定');
select throws_ok($$insert into public.memories (owner_id, layer, kind, item, value, source)
  values ('00000000-0000-0000-0000-0000000035a1', 'personal', 'preference', '飲食', '不吃牛肉', 'manual')$$, '42501', null, 'OAuth token 不能新增記憶');
select is(pg_temp.affected($$update public.bookings set note = '改'$$), 0, 'OAuth token 不能修改預訂');
select is(pg_temp.affected($$delete from public.expenses$$), 0, 'OAuth token 不能刪除花費');

-- OAuth client 的 token：函式拒絕 ------------------------------------------------------
select throws_ok($$select public.save_sensitive_field('a3500000-0000-0000-0000-000000000001', 'phone', '+886 912-345-678')$$,
  '42501', 'agent 授權（OAuth）不能存取敏感欄位', 'OAuth token 不能儲存敏感欄位');
select throws_ok($$select public.set_sensitive_sharing('a3500000-0000-0000-0000-000000000001', 'full_name', true, true, true)$$,
  '42501', 'agent 授權（OAuth）不能存取敏感欄位', 'OAuth token 不能修改敏感欄位的分享設定');
select throws_ok($$select * from public.list_trip_sensitive_fields('a3500000-0000-0000-0000-000000000001')$$,
  '42501', 'agent 授權（OAuth）不能存取敏感欄位', 'OAuth token 不能列出敏感欄位');
select throws_ok($$select * from public.trip_memories('a3500000-0000-0000-0000-000000000001')$$,
  '42501', 'agent 授權（OAuth）不能存取行程記憶', 'OAuth token 不能讀取行程記憶');
select throws_ok($$select public.save_expense('a3500000-0000-0000-0000-000000000001', null,
  '{"amount": 100, "currency": "TWD", "paid_by": "00000000-0000-0000-0000-0000000035a1", "spent_on": "2027-01-10", "category": "food",
    "shares": [{"user_id": "00000000-0000-0000-0000-0000000035a1", "amount": 100}]}'::jsonb)$$,
  '42501', 'agent 授權（OAuth）不能存取記帳資料', 'OAuth token 不能新增花費');
select throws_ok($$select public.create_post_trip_memory_proposals('a3500000-0000-0000-0000-000000000001', '[]'::jsonb)$$,
  '42501', 'agent 授權（OAuth）不能存取記憶', 'OAuth token 不能建立旅後記憶提案');
select throws_ok($$select public.decide_memory_proposal('a3500000-0000-0000-0000-0000000000b1', true)$$,
  '42501', 'agent 授權（OAuth）不能存取記憶', 'OAuth token 不能決定旅後記憶提案');

-- 編輯函式對 OAuth token 仍開放 ------------------------------------------------------
select lives_ok($$select public.add_trip_item('a3500000-0000-0000-0000-000000000001',
  '{"name_zh": "東京車站", "type": "attraction", "address": null, "suggested_stay_minutes": 60, "note": null, "place_id": null}', null, '[]')$$,
  'OAuth token 仍可呼叫編輯函式（add_trip_item）');

-- 同一位使用者回到一般 session：不受影響 -----------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000035a1');
select lives_ok($$select public.save_expense('a3500000-0000-0000-0000-000000000001', null,
  '{"amount": 100, "currency": "TWD", "paid_by": "00000000-0000-0000-0000-0000000035a1", "spent_on": "2027-01-10", "category": "food",
    "shares": [{"user_id": "00000000-0000-0000-0000-0000000035a1", "amount": 100}]}'::jsonb)$$, '一般 session 仍可新增花費');
select lives_ok($$select public.decide_memory_proposal('a3500000-0000-0000-0000-0000000000b1', true)$$, '一般 session 仍可決定旅後記憶提案');

select * from finish();
rollback;
