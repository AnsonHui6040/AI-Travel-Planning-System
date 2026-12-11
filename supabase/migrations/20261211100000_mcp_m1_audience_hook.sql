-- 決策 0014 M1：OAuth client 發出的 access token 的 aud 固定為 atps-mcp。
-- M0 實測：Supabase 的 OAuth 伺服器不理會 RFC 8707 的 resource 參數，token 的 aud 是 authenticated；
-- Custom Access Token Hook 可以改 aud，PostgREST 不檢查 aud（RLS 照常以 sub 與 role 判斷）。
-- /api/mcp 只接受 aud 含 atps-mcp 的 token（guardMcpRequest），同一專案其他用途的 token 不能呼叫 MCP。
-- 只有 OAuth client 的 token（claims 有 client_id）改 aud；一般登入的 token 不變。
-- 函式放在 private schema（不經 PostgREST 公開），依 Supabase 文件只授權 supabase_auth_admin 執行。
create function private.mcp_access_token_hook(event jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_claims jsonb := coalesce(event -> 'claims', '{}'::jsonb);
begin
  if v_claims ->> 'client_id' is not null then
    v_claims := jsonb_set(v_claims, '{aud}', to_jsonb('atps-mcp'::text));
  end if;
  return jsonb_build_object('claims', v_claims);
end;
$$;

grant usage on schema private to supabase_auth_admin;
revoke all on function private.mcp_access_token_hook(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.mcp_access_token_hook(jsonb) to supabase_auth_admin;
