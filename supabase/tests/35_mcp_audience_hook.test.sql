-- 決策 0014 M1：Custom Access Token Hook 把 OAuth client 發出的 token 的 aud 改為 atps-mcp。
-- 有 client_id 的 claims 改 aud，其餘 claims 不變；沒有 client_id（一般登入）的 claims 不變。
-- 函式只授權 supabase_auth_admin（Supabase Auth 以此角色呼叫 hook）。
begin;
select plan(11);

-- 權限 ------------------------------------------------------------------------
select has_function('private', 'mcp_access_token_hook', array['jsonb'], 'hook 函式存在於 private schema');
select ok(has_function_privilege('supabase_auth_admin', 'private.mcp_access_token_hook(jsonb)', 'execute'), 'supabase_auth_admin 可以執行 hook');
select ok(has_schema_privilege('supabase_auth_admin', 'private', 'usage'), 'supabase_auth_admin 可以使用 private schema');
select ok(not has_function_privilege('authenticated', 'private.mcp_access_token_hook(jsonb)', 'execute')
  and not has_function_privilege('anon', 'private.mcp_access_token_hook(jsonb)', 'execute')
  and not has_function_privilege('service_role', 'private.mcp_access_token_hook(jsonb)', 'execute'), 'authenticated、anon、service_role 不能執行 hook');

-- OAuth client 的 token ------------------------------------------------------
select is(
  private.mcp_access_token_hook('{"user_id": "u1", "claims": {"aud": "authenticated", "sub": "u1", "role": "authenticated", "client_id": "c1"}}'::jsonb) -> 'claims' ->> 'aud',
  'atps-mcp', '有 client_id 的 token：aud 改為 atps-mcp');
select is(
  private.mcp_access_token_hook('{"claims": {"aud": "authenticated", "sub": "u1", "role": "authenticated", "client_id": "c1"}}'::jsonb) -> 'claims',
  '{"aud": "atps-mcp", "sub": "u1", "role": "authenticated", "client_id": "c1"}'::jsonb, '其他 claims 不變');
select is(
  private.mcp_access_token_hook('{"claims": {"sub": "u1", "role": "authenticated", "client_id": "c1"}}'::jsonb) -> 'claims' ->> 'aud',
  'atps-mcp', '原本沒有 aud 的 OAuth token 也補上 atps-mcp');

-- 一般登入的 token --------------------------------------------------------------
select is(
  private.mcp_access_token_hook('{"claims": {"aud": "authenticated", "sub": "u1", "role": "authenticated"}}'::jsonb),
  '{"claims": {"aud": "authenticated", "sub": "u1", "role": "authenticated"}}'::jsonb, '沒有 client_id：claims 不變');
select is(
  private.mcp_access_token_hook('{"claims": {"aud": "authenticated", "sub": "u1", "client_id": null}}'::jsonb) -> 'claims' ->> 'aud',
  'authenticated', 'client_id 為 null 視為一般登入');

-- 輸出格式 ---------------------------------------------------------------------
select is(jsonb_object_keys(private.mcp_access_token_hook('{"claims": {"sub": "u1"}}'::jsonb)), 'claims', '回傳物件只有 claims');
select is(private.mcp_access_token_hook('{}'::jsonb), '{"claims": {}}'::jsonb, '沒有 claims 時回傳空的 claims');

select * from finish();
rollback;
