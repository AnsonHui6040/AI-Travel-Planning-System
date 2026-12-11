-- 決策 0014 M1：遠端 MCP 輸出的個資移除（S-07）。
-- App 以使用者 session 呼叫 list_trip_sensitive_fields，取得「看得到的」敏感欄位值，從自由文字中移除後才交給對話 AI。
-- OAuth client（agent）的 token 不能呼叫該函式（42501），若沿用同一條路，MCP 的輸出會在沒有任何已知值的情況下被「清理」。
-- 這個函式讓伺服器（只有 service_role）取得同一行程所有成員的敏感欄位值，唯一用途是從 MCP 輸出的文字中移除：
--   - 與分享開關無關：不論成員是否開放，這些值都不應出現在給 agent 的輸出中；
--   - 值只在伺服器內存在於記憶體、用來取代文字，不回傳給任何使用者或 agent，也不寫 log；
--   - 請求者必須是該行程的成員（任何角色），否則回傳空集合。

create function public.mcp_scrub_values(p_trip uuid, p_requester uuid)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select d.decrypted_secret
    from public.member_sensitive_fields f
    join vault.decrypted_secrets d on d.id = f.vault_secret_id
    where f.trip_id = p_trip
      and d.decrypted_secret is not null
      and exists (
        select 1 from public.trip_members m
          where m.trip_id = p_trip and m.user_id = p_requester
      )
    order by f.user_id, f.field;
$$;

comment on function public.mcp_scrub_values(uuid, uuid) is
  '只供伺服器移除遠端 MCP 輸出中的個資：回傳行程所有成員的敏感欄位值（不看分享開關），值不離開伺服器、不回傳給使用者或 agent；請求者須為該行程成員。';

-- 擁有者、權限與 ai_sensitive_fields 相同：只具備 Vault 與本表所需的權限，只授權 service_role
grant create on schema public to atps_pii_keeper;
alter function public.mcp_scrub_values(uuid, uuid) owner to atps_pii_keeper;
revoke create on schema public from atps_pii_keeper;
revoke all on function public.mcp_scrub_values(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mcp_scrub_values(uuid, uuid) to service_role;
