-- 決策 0014 M1：OAuth client（agent）的 token 不能讀寫預訂、記帳、記憶與敏感欄位。
-- OAuth access token 是一般的使用者 JWT，agent 可以繞過 MCP 直接呼叫 PostgREST，因此在資料庫層限制：
--   private.is_oauth_client()：JWT 的 client_id 有值（只有 OAuth client 發出的 token 有這個 claim）。
--   AS RESTRICTIVE policy：與既有 policy 同時成立才放行，OAuth client 的 token 讀不到也寫不進這些資料表。
--   security definer 函式會略過 RLS，因此在函式開頭檢查並以 42501 拒絕。
-- 不限制行程、項目、提案、清單與編輯、批准函式（MCP 工具需要）；直接呼叫時權限與使用者的 App session 相同，列為殘餘風險。
-- 以 create or replace 重新定義函式：擁有者與授權沿用，內容與原定義相同，只加上開頭的檢查。

create function private.is_oauth_client() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'client_id', '') <> '';
$$;
revoke all on function private.is_oauth_client() from public, anon, service_role;
-- policy 以查詢者（authenticated）的權限評估；security definer 函式的擁有者各自呼叫
grant execute on function private.is_oauth_client() to authenticated, atps_pii_keeper, atps_memory_writer, atps_expense_writer;

-- 資料表：預訂、五張記帳資料表、記憶、旅後記憶提案、敏感欄位
create policy deny_oauth_client on public.bookings as restrictive for all to authenticated
  using (not private.is_oauth_client()) with check (not private.is_oauth_client());
create policy deny_oauth_client on public.expense_settings as restrictive for all to authenticated
  using (not private.is_oauth_client()) with check (not private.is_oauth_client());
create policy deny_oauth_client on public.expense_rates as restrictive for all to authenticated
  using (not private.is_oauth_client()) with check (not private.is_oauth_client());
create policy deny_oauth_client on public.expenses as restrictive for all to authenticated
  using (not private.is_oauth_client()) with check (not private.is_oauth_client());
create policy deny_oauth_client on public.expense_shares as restrictive for all to authenticated
  using (not private.is_oauth_client()) with check (not private.is_oauth_client());
create policy deny_oauth_client on public.expense_settlements as restrictive for all to authenticated
  using (not private.is_oauth_client()) with check (not private.is_oauth_client());
create policy deny_oauth_client on public.memories as restrictive for all to authenticated
  using (not private.is_oauth_client()) with check (not private.is_oauth_client());
create policy deny_oauth_client on public.memory_proposals as restrictive for all to authenticated
  using (not private.is_oauth_client()) with check (not private.is_oauth_client());
create policy deny_oauth_client on public.member_sensitive_fields as restrictive for all to authenticated
  using (not private.is_oauth_client()) with check (not private.is_oauth_client());

-- security definer 函式 -------------------------------------------------------
create or replace function public.save_sensitive_field(p_trip uuid, p_field public.sensitive_field, p_value text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.session_user_id();
  v_value text := btrim(coalesce(p_value, ''));
  v_secret uuid;
begin
  if private.is_oauth_client() then
    raise exception 'agent 授權（OAuth）不能存取敏感欄位' using errcode = '42501';
  end if;
  if v_user is null or not exists (
    select 1 from public.trip_members m where m.trip_id = p_trip and m.user_id = v_user
  ) then
    raise exception '不是此行程的成員' using errcode = '42501';
  end if;

  select f.vault_secret_id into v_secret
    from public.member_sensitive_fields f
    where f.trip_id = p_trip and f.user_id = v_user and f.field = p_field
    for update;

  if v_value = '' then
    delete from public.member_sensitive_fields
      where trip_id = p_trip and user_id = v_user and field = p_field;
    return;
  end if;

  if not private.valid_sensitive_value(p_field, v_value) then
    raise exception '敏感欄位格式不正確' using errcode = '22023';
  end if;

  if v_secret is null then
    v_secret := vault.create_secret(v_value, 'pii:' || p_trip || ':' || v_user || ':' || p_field, 'member sensitive field');
    insert into public.member_sensitive_fields (trip_id, user_id, field, vault_secret_id)
      values (p_trip, v_user, p_field, v_secret);
  else
    perform vault.update_secret(v_secret, v_value);
    update public.member_sensitive_fields set updated_at = now()
      where trip_id = p_trip and user_id = v_user and field = p_field;
  end if;
end;
$$;

create or replace function public.set_sensitive_sharing(
  p_trip uuid,
  p_field public.sensitive_field,
  p_share_ai boolean,
  p_share_members boolean,
  p_share_viewers boolean
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.is_oauth_client() then
    raise exception 'agent 授權（OAuth）不能存取敏感欄位' using errcode = '42501';
  end if;
  update public.member_sensitive_fields
    set share_ai = coalesce(p_share_ai, false),
        share_members = coalesce(p_share_members, false),
        share_viewers = coalesce(p_share_viewers, false),
        updated_at = now()
    where trip_id = p_trip and user_id = private.session_user_id() and field = p_field;
  if not found then
    raise exception '沒有這個欄位' using errcode = 'P0002';
  end if;
end;
$$;

create or replace function public.list_trip_sensitive_fields(p_trip uuid)
returns table (
  user_id uuid,
  field public.sensitive_field,
  value text,
  share_ai boolean,
  share_members boolean,
  share_viewers boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if private.is_oauth_client() then
    raise exception 'agent 授權（OAuth）不能存取敏感欄位' using errcode = '42501';
  end if;
  return query
    with me as (
      select m.role from public.trip_members m where m.trip_id = p_trip and m.user_id = private.session_user_id()
    )
    select f.user_id,
           f.field,
           d.decrypted_secret,
           case when f.user_id = private.session_user_id() then f.share_ai end,
           case when f.user_id = private.session_user_id() then f.share_members end,
           case when f.user_id = private.session_user_id() then f.share_viewers end
      from public.member_sensitive_fields f
      join vault.decrypted_secrets d on d.id = f.vault_secret_id
      cross join me
      where f.trip_id = p_trip
        and (
          f.user_id = private.session_user_id()
          or (me.role in ('owner', 'companion') and f.share_members)
          or (me.role = 'viewer' and f.share_viewers)
        )
      order by f.user_id, f.field;
end;
$$;

create or replace function public.trip_memories(p_trip uuid)
returns table (layer public.memory_layer, kind public.memory_kind, item text, value text, unit text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if private.is_oauth_client() then
    raise exception 'agent 授權（OAuth）不能存取行程記憶' using errcode = '42501';
  end if;
  if p_trip is null or not private.is_trip_member(p_trip) then
    raise exception '只有成員可以讀取行程記憶' using errcode = '42501';
  end if;
  return query
    select m.layer, m.kind, m.item, m.value, m.unit
    from public.memories m
    where m.owner_id in (select tm.user_id from public.trip_members tm where tm.trip_id = p_trip)
      and (m.layer in ('personal', 'planning_rules') or (m.layer = 'trip_context' and m.trip_id = p_trip))
    order by m.layer, m.kind, m.item, m.created_at;
end;
$$;

create or replace function public.create_post_trip_memory_proposals(p_trip uuid, p_items jsonb)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.session_user_id();
  v_status public.trip_status;
  v_count integer := 0;
  v_item jsonb;
begin
  if private.is_oauth_client() then
    raise exception 'agent 授權（OAuth）不能存取記憶' using errcode = '42501';
  end if;
  if v_actor is null or p_trip is null or not exists (select 1 from public.trip_members m where m.trip_id = p_trip and m.user_id = v_actor) then
    raise exception '只有成員可以建立旅後記憶提案' using errcode = '42501';
  end if;
  select t.status into v_status from public.trips t where t.id = p_trip;
  if v_status not in ('ended', 'archived') then
    raise exception '行程結束後才能建立旅後記憶提案' using errcode = '55000';
  end if;
  if coalesce(jsonb_typeof(p_items), '') <> 'array' or jsonb_array_length(p_items) > 20 then
    raise exception '旅後記憶提案格式不正確' using errcode = '22023';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    if coalesce(jsonb_typeof(v_item), '') <> 'object'
       or private.identity_violation(v_item ->> 'item', v_item ->> 'value') then
      raise exception '旅後記憶提案不可包含身分與聯絡資料' using errcode = '22023';
    end if;
  end loop;
  -- 同一行程重新產生時，取代本人尚未決定的提案
  delete from public.memory_proposals where owner_id = v_actor and trip_id = p_trip and status = 'pending';
  insert into public.memory_proposals (owner_id, trip_id, layer, kind, item, value, unit, reason)
  select v_actor, p_trip, (e ->> 'layer')::public.memory_layer, (e ->> 'kind')::public.memory_kind,
    e ->> 'item', e ->> 'value', nullif(e ->> 'unit', ''), e ->> 'reason'
  from jsonb_array_elements(p_items) e;
  get diagnostics v_count = row_count;
  return v_count;
exception
  when invalid_text_representation or not_null_violation or check_violation then
    raise exception '旅後記憶提案格式不正確' using errcode = '22023';
end;
$$;

create or replace function public.decide_memory_proposal(p_proposal uuid, p_approve boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.session_user_id();
  v_p public.memory_proposals;
  v_memory uuid;
begin
  if private.is_oauth_client() then
    raise exception 'agent 授權（OAuth）不能存取記憶' using errcode = '42501';
  end if;
  select * into v_p from public.memory_proposals where id = p_proposal and owner_id = v_actor for update;
  if v_actor is null or v_p.id is null then
    raise exception '只有擁有者可以決定自己的旅後記憶提案' using errcode = '42501';
  end if;
  if v_p.status <> 'pending' or p_approve is null then
    raise exception '這個提案已經決定' using errcode = '55000';
  end if;
  update public.memory_proposals
    set status = (case when p_approve then 'approved' else 'rejected' end)::public.memory_proposal_status, decided_at = now()
  where id = p_proposal;
  if p_approve then
    insert into public.memories (owner_id, layer, kind, item, value, unit, source, source_proposal_id)
    values (v_actor, v_p.layer, v_p.kind, v_p.item, v_p.value, v_p.unit, 'post_trip_proposal', v_p.id)
    returning id into v_memory;
  end if;
  return jsonb_build_object('status', case when p_approve then 'approved' else 'rejected' end, 'memory_id', v_memory);
end;
$$;

create or replace function public.save_expense(p_trip uuid, p_expense uuid, p_data jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.session_user_id();
  v_id uuid;
  v_amount numeric;
  v_currency text;
  v_paid_by uuid;
  v_item uuid;
  v_decimals integer;
  v_shares jsonb;
  v_share jsonb;
  v_users uuid[] := '{}';
  v_user uuid;
  v_share_amount numeric;
  v_sum numeric := 0;
begin
  if private.is_oauth_client() then
    raise exception 'agent 授權（OAuth）不能存取記帳資料' using errcode = '42501';
  end if;
  if v_actor is null or p_trip is null or not private.can_edit_trip(p_trip) then
    raise exception '只有 Owner 與 Companion 可以記帳' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_data), '') <> 'object' or pg_column_size(p_data) > 16384 then
    raise exception '花費格式不正確' using errcode = '22023';
  end if;
  v_amount := (p_data ->> 'amount')::numeric;
  v_currency := p_data ->> 'currency';
  v_paid_by := (p_data ->> 'paid_by')::uuid;
  v_item := nullif(p_data ->> 'item_id', '')::uuid;
  v_shares := p_data -> 'shares';
  if v_amount is null or v_currency is null or v_currency !~ '^[A-Z]{3}$' then
    raise exception '花費格式不正確' using errcode = '22023';
  end if;
  v_decimals := private.currency_decimals(v_currency);
  if v_amount <= 0 or v_amount <> round(v_amount, v_decimals) then
    raise exception '金額不符合幣別的小數位數' using errcode = '22023';
  end if;
  if v_paid_by is null or not private.is_member_user(p_trip, v_paid_by) then
    raise exception '付款人必須是行程成員' using errcode = '22023';
  end if;
  if v_item is not null and not private.item_in_trip(v_item, p_trip) then
    raise exception '關聯項目必須屬於同一行程' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(v_shares), '') <> 'array' or jsonb_array_length(v_shares) not between 1 and 50 then
    raise exception '至少要有一位分攤成員' using errcode = '22023';
  end if;
  for v_share in select value from jsonb_array_elements(v_shares) loop
    v_user := (v_share ->> 'user_id')::uuid;
    v_share_amount := (v_share ->> 'amount')::numeric;
    if v_user is null or v_share_amount is null or v_share_amount < 0 or v_share_amount <> round(v_share_amount, v_decimals)
       or v_user = any (v_users) or not private.is_member_user(p_trip, v_user) then
      raise exception '分攤成員必須是行程成員，金額不可為負' using errcode = '22023';
    end if;
    v_users := v_users || v_user;
    v_sum := v_sum + v_share_amount;
  end loop;
  if v_sum <> v_amount then
    raise exception '分攤總和必須等於金額' using errcode = '22023';
  end if;

  if p_expense is null then
    if (select count(*) from public.expenses e where e.trip_id = p_trip) >= 5000 then
      raise exception '花費已達上限' using errcode = '54000';
    end if;
    insert into public.expenses (trip_id, amount, currency, paid_by, spent_on, category, item_id, note, created_by)
    values (p_trip, v_amount, v_currency, v_paid_by, (p_data ->> 'spent_on')::date, (p_data ->> 'category')::public.expense_category,
      v_item, nullif(p_data ->> 'note', ''), v_actor)
    returning id into v_id;
  else
    update public.expenses set amount = v_amount, currency = v_currency, paid_by = v_paid_by,
      spent_on = (p_data ->> 'spent_on')::date, category = (p_data ->> 'category')::public.expense_category,
      item_id = v_item, note = nullif(p_data ->> 'note', ''), updated_at = now()
    where id = p_expense and trip_id = p_trip
    returning id into v_id;
    if v_id is null then
      raise exception '找不到這筆花費' using errcode = '42501';
    end if;
    delete from public.expense_shares where expense_id = v_id;
  end if;
  insert into public.expense_shares (expense_id, trip_id, user_id, amount)
  select v_id, p_trip, (s ->> 'user_id')::uuid, (s ->> 'amount')::numeric from jsonb_array_elements(v_shares) s;
  return v_id;
exception
  when invalid_text_representation or not_null_violation or check_violation or invalid_datetime_format or datetime_field_overflow then
    raise exception '花費格式不正確' using errcode = '22023';
end;
$$;
