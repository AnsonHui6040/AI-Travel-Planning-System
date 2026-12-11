-- 決策 0014 M1：public.mcp_scrub_values（遠端 MCP 輸出的個資移除，S-07）
-- A：Owner；B：Companion；C：Viewer；D：非成員。所有分享開關維持預設（關閉），仍要回傳全部值（只用於移除文字）。
begin;
select plan(15);

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-0000000035b1', 'sa@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000035b2', 'sb@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000035b3', 'sc@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000035b4', 'sd@example.test', 'authenticated', 'authenticated');
insert into public.trips (id, name, owner_id) values
  ('a3501000-0000-0000-0000-000000000001', '東京', '00000000-0000-0000-0000-0000000035b1'),
  ('a3501000-0000-0000-0000-000000000002', '大阪', '00000000-0000-0000-0000-0000000035b4');
insert into public.trip_members (trip_id, user_id, role) values
  ('a3501000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035b2', 'companion'),
  ('a3501000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035b3', 'viewer');

-- 模擬已登入的使用者；p_client 有值時，JWT 帶 client_id（OAuth client 發出的 token）
create function pg_temp.as_user(p uuid, p_client text default null) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_strip_nulls(json_build_object('sub', p, 'role', 'authenticated', 'client_id', p_client))::text, true);
end;
$$;

-- A 與 B 各自儲存敏感欄位，開關全部維持關閉
select pg_temp.as_user('00000000-0000-0000-0000-0000000035b1');
select public.save_sensitive_field('a3501000-0000-0000-0000-000000000001', 'full_name', '王小明');
select public.save_sensitive_field('a3501000-0000-0000-0000-000000000001', 'phone', '+886 912-345-678');
select pg_temp.as_user('00000000-0000-0000-0000-0000000035b2');
select public.save_sensitive_field('a3501000-0000-0000-0000-000000000001', 'email', 'bee@example.test');
reset role;

-- 結構與權限 ------------------------------------------------------------------
select is_definer('public', 'mcp_scrub_values', array['uuid', 'uuid'], 'security definer');
select function_owner_is('public', 'mcp_scrub_values', array['uuid', 'uuid'], 'atps_pii_keeper', '擁有者為 atps_pii_keeper');
select ok(has_function_privilege('service_role', 'public.mcp_scrub_values(uuid, uuid)', 'execute'), 'service_role 可以執行');
select ok(not has_function_privilege('authenticated', 'public.mcp_scrub_values(uuid, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.mcp_scrub_values(uuid, uuid)', 'execute'), 'authenticated 與 anon 沒有執行權限');

-- service_role：成員請求者取得全部成員的值，包含沒有開放的 --------------------------------
set local role service_role;
select set_eq(
  $$select * from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035b1')$$,
  $$values ('王小明'), ('+886 912-345-678'), ('bee@example.test')$$,
  'Owner 為請求者：取得所有成員的全名、電話與電子郵件（含沒有開放的）');
select is((select count(*)::int from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035b2')),
  3, 'Companion 為請求者：同樣取得全部');
select is((select count(*)::int from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035b3')),
  3, 'Viewer 為請求者：同樣取得全部（只用於移除文字，不回傳給任何人）');
select is((select count(*)::int from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035b4')),
  0, '非成員為請求者：沒有任何值');
select is((select count(*)::int from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000035b1')),
  0, '請求者不是該行程的成員：沒有任何值');
select is((select count(*)::int from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-0000000035b1')),
  0, '行程不存在：沒有任何值');
select is((select count(*)::int from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000001', null)), 0, '沒有請求者：沒有任何值');

-- 其他行程的值不會混入 ---------------------------------------------------------------
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000035b4');
select public.save_sensitive_field('a3501000-0000-0000-0000-000000000002', 'full_name', '林大華');
reset role;
set local role service_role;
select set_eq(
  $$select * from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035b1')$$,
  $$values ('王小明'), ('+886 912-345-678'), ('bee@example.test')$$,
  '只回傳該行程的值');

-- authenticated（一般 session 與 OAuth token）都不能執行 ----------------------------------
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000035b1');
select throws_ok($$select * from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035b1')$$,
  '42501', null, '一般 session 不能執行');
select pg_temp.as_user('00000000-0000-0000-0000-0000000035b1', 'client-1');
select throws_ok($$select * from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035b1')$$,
  '42501', null, 'OAuth token（有 client_id）不能執行');

-- 移除成員時其值一併刪除（SH-07），不再回傳 ----------------------------------------------
reset role;
delete from public.trip_members where trip_id = 'a3501000-0000-0000-0000-000000000001' and user_id = '00000000-0000-0000-0000-0000000035b2';
set local role service_role;
select set_eq(
  $$select * from public.mcp_scrub_values('a3501000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000035b1')$$,
  $$values ('王小明'), ('+886 912-345-678')$$,
  '成員被移除後，其值不再回傳');

select * from finish();
rollback;
