-- 決策 0013 B：航班日的排程（2026-12-01 使用者選定）。
-- 每個航班（國際與國內相同）預設起飛前 120 分鐘報到，可在每筆航班預訂修改（bookings.buffer_minutes，null 為預設）。
-- 只有航班可以填寫；計算在 core 的 withBookings（報到時段併入固定活動），資料庫只保存數值。
-- apply_trip_file 一併寫入設定檔中的 buffer_minutes（取代決策 0012 的版本，其餘不變）。RLS 不變。

alter table public.bookings add column buffer_minutes integer
  check (buffer_minutes is null or (buffer_minutes between 0 and 600 and kind = 'flight'));
-- 成員以本人 session 經 RLS 寫入（與其他欄位相同）
grant insert (buffer_minutes), update (buffer_minutes) on public.bookings to authenticated;

create or replace function public.apply_trip_file(p_trip uuid, p_base_version integer, p_settings jsonb, p_mode text, p_change jsonb,
  p_draft jsonb, p_dates date[], p_bookings jsonb, p_lists jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_version integer;
  v_result jsonb := '{}'::jsonb;
  v_row jsonb;
  v_data jsonb;
  v_list uuid;
  v_count integer;
begin
  if v_actor is null or p_trip is null or not private.can_edit_trip(p_trip) then
    raise exception '只有 Owner 與 Companion 可以匯入' using errcode = '42501';
  end if;
  select current_version into v_version from public.trips where id = p_trip;
  if v_version is distinct from p_base_version then
    raise exception '行程剛被修改，請重新匯入' using errcode = '40001';
  end if;
  if p_mode not in ('none', 'direct', 'applied', 'proposal') then
    raise exception '套用方式不正確' using errcode = '22023';
  end if;

  if p_settings is not null then
    perform public.update_trip_settings(p_trip, p_settings ->> 'name', p_settings ->> 'destination',
      (p_settings ->> 'start')::date, (p_settings ->> 'end')::date);
  end if;

  select current_version into v_version from public.trips where id = p_trip;
  case p_mode
    when 'direct' then
      perform public.edit_trip_items(p_trip, p_change -> 'operations', coalesce(p_draft, '[]'::jsonb));
    when 'applied' then
      v_result := public.apply_owner_change(p_trip, v_version, p_change, p_dates);
      if v_result ->> 'outcome' <> 'applied' then
        raise exception '行程剛被修改，請重新匯入' using errcode = '40001';
      end if;
    when 'proposal' then
      insert into public.proposals (trip_id, proposer_member_id, base_version, change, impact_scope)
      values (p_trip, v_actor, v_version, p_change, jsonb_build_object('dates', to_jsonb(coalesce(p_dates, '{}'))));
    else
      null;
  end case;

  -- 預訂（RLS：Owner、Companion）。預約碼只在有提供時寫入
  for v_row in select value from jsonb_array_elements(coalesce(p_bookings -> 'insert', '[]')) loop
    insert into public.bookings (trip_id, kind, title, starts_at, ends_at, timezone, location, confirmation_code, note, item_id, created_by,
      buffer_minutes)
    values (p_trip, (v_row ->> 'kind')::public.booking_kind, v_row ->> 'title', (v_row ->> 'starts_at')::timestamptz,
      (v_row ->> 'ends_at')::timestamptz, v_row ->> 'timezone', v_row ->> 'location', v_row ->> 'confirmation_code',
      v_row ->> 'note', (v_row ->> 'item_id')::uuid, v_actor, (v_row ->> 'buffer_minutes')::integer);
  end loop;
  for v_row in select value from jsonb_array_elements(coalesce(p_bookings -> 'update', '[]')) loop
    v_data := v_row -> 'data';
    update public.bookings set
      kind = case when v_data ? 'kind' then (v_data ->> 'kind')::public.booking_kind else kind end,
      title = case when v_data ? 'title' then v_data ->> 'title' else title end,
      starts_at = case when v_data ? 'starts_at' then (v_data ->> 'starts_at')::timestamptz else starts_at end,
      ends_at = case when v_data ? 'ends_at' then (v_data ->> 'ends_at')::timestamptz else ends_at end,
      timezone = case when v_data ? 'timezone' then v_data ->> 'timezone' else timezone end,
      location = case when v_data ? 'location' then v_data ->> 'location' else location end,
      confirmation_code = case when v_data ? 'confirmation_code' then v_data ->> 'confirmation_code' else confirmation_code end,
      note = case when v_data ? 'note' then v_data ->> 'note' else note end,
      item_id = case when v_data ? 'item_id' then (v_data ->> 'item_id')::uuid else item_id end,
      buffer_minutes = case when v_data ? 'buffer_minutes' then (v_data ->> 'buffer_minutes')::integer else buffer_minutes end,
      updated_at = now()
    where id = (v_row ->> 'id')::uuid and trip_id = p_trip;
    get diagnostics v_count = row_count;
    if v_count <> 1 then
      raise exception '找不到預訂' using errcode = '42501';
    end if;
  end loop;
  for v_row in select value from jsonb_array_elements(coalesce(p_bookings -> 'remove', '[]')) loop
    delete from public.bookings where id = (v_row #>> '{}')::uuid and trip_id = p_trip;
    get diagnostics v_count = row_count;
    if v_count <> 1 then
      raise exception '找不到預訂' using errcode = '42501';
    end if;
  end loop;

  -- 清單（RLS：Owner、Companion）
  for v_row in select value from jsonb_array_elements(coalesce(p_lists -> 'removeItems', '[]')) loop
    delete from public.checklist_items where id = (v_row #>> '{}')::uuid and trip_id = p_trip;
  end loop;
  for v_row in select value from jsonb_array_elements(coalesce(p_lists -> 'removeLists', '[]')) loop
    delete from public.checklists where id = (v_row #>> '{}')::uuid and trip_id = p_trip;
    get diagnostics v_count = row_count;
    if v_count <> 1 then
      raise exception '找不到清單' using errcode = '42501';
    end if;
  end loop;
  for v_row in select value from jsonb_array_elements(coalesce(p_lists -> 'updateLists', '[]')) loop
    update public.checklists set title = v_row ->> 'title' where id = (v_row ->> 'id')::uuid and trip_id = p_trip;
  end loop;
  for v_row in select value from jsonb_array_elements(coalesce(p_lists -> 'updateItems', '[]')) loop
    update public.checklist_items set
      text = case when v_row ? 'text' then v_row ->> 'text' else text end,
      checked = case when v_row ? 'checked' then (v_row ->> 'checked')::boolean else checked end
    where id = (v_row ->> 'id')::uuid and trip_id = p_trip;
  end loop;
  for v_row in select value from jsonb_array_elements(coalesce(p_lists -> 'insertItems', '[]')) loop
    insert into public.checklist_items (list_id, trip_id, text, checked, created_by)
    values ((v_row ->> 'listId')::uuid, p_trip, v_row ->> 'text', coalesce((v_row ->> 'checked')::boolean, false), v_actor);
  end loop;
  for v_row in select value from jsonb_array_elements(coalesce(p_lists -> 'insertLists', '[]')) loop
    insert into public.checklists (trip_id, kind, title, created_by)
    values (p_trip, (v_row ->> 'kind')::public.checklist_kind, v_row ->> 'title', v_actor) returning id into v_list;
    insert into public.checklist_items (list_id, trip_id, text, checked, created_by)
    select v_list, p_trip, i.value ->> 'text', coalesce((i.value ->> 'checked')::boolean, false), v_actor
    from jsonb_array_elements(coalesce(v_row -> 'items', '[]')) i;
  end loop;

  return jsonb_build_object('mode', p_mode) || v_result;
end;
$$;
