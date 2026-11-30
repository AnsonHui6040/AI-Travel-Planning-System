-- 決策 0012：AI 為主的編輯與行程設定檔往返（2026-12-01 使用者選定 YAML、差異確認、整個行程、AI 填寫標示）。
-- 1. 行程項目新增欄位：使用者提供的 Google Maps 連結（maps_url）、由誰填寫（filled_by）、來源（source_url）與查詢日期（checked_at）。
--    D28 不變：只保存使用者提供的連結與可解析的 place_id，不經 Google API 取得名稱、地址、評分。RLS 不變。
-- 2. 成員可填寫的欄位（item_fields_valid）加入地區、營業時間、預約需求與上述欄位；新增、修改與提案的套用一併寫入。
--    營業時間除了 set_item_availability（AI 核實），也可由成員匯入的設定檔寫入（使用者確認的資料）。
-- 3. apply_trip_file：一份設定檔的確認在一個交易內套用（行程設定、項目、預訂、清單），任何一步失敗時行程不變。
--    security invoker：每一步都經既有的寫入路徑與使用者本人的權限（update_trip_settings、edit_trip_items、
--    apply_owner_change、提案、預訂與清單的 RLS）。

-- 1 欄位 ------------------------------------------------------------------------------------------
create type public.item_filled_by as enum ('user', 'ai');
alter table public.itinerary_items add column maps_url text check (
  char_length(maps_url) <= 2048 and maps_url !~ '\s'
  and maps_url ~ '^https://(maps\.google\.com([/?#]|$)|www\.google\.com/maps([/?#]|$)|maps\.app\.goo\.gl([/?#]|$)|goo\.gl/maps([/?#]|$))');
alter table public.itinerary_items add column filled_by public.item_filled_by not null default 'user';
alter table public.itinerary_items add column source_url text check (char_length(source_url) <= 2048 and source_url ~ '^https://[^\s]+$');
alter table public.itinerary_items add column checked_at date;

grant update (area, availability, reservation_requirement, maps_url, source_url, checked_at, filled_by)
  on public.itinerary_items to atps_item_editor, atps_change_writer;

-- 2 成員可填寫的欄位 ----------------------------------------------------------------------------------
create function private.availability_valid(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(p) = 'array' and jsonb_array_length(p) <= 50
    and not exists (
      select 1 from jsonb_array_elements(p) s
      where jsonb_typeof(s.value) <> 'object'
        or coalesce(s.value ->> 'start', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        or coalesce(s.value ->> 'end', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        or s.value ->> 'start' >= s.value ->> 'end'
        or (s.value ? 'weekday' and (jsonb_typeof(s.value -> 'weekday') <> 'number' or (s.value ->> 'weekday') !~ '^[0-6]$'))
        or (s.value ? 'date' and coalesce(s.value ->> 'date', '') !~ '^\d{4}-\d{2}-\d{2}$')
        or exists (select 1 from jsonb_object_keys(s.value) k where k not in ('date', 'weekday', 'start', 'end')));
$$;

create or replace function private.item_fields_valid(p_fields jsonb, p_all boolean) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(p_fields) = 'object'
    and not exists (select 1 from jsonb_object_keys(p_fields) k
      where k not in ('name_zh', 'type', 'address', 'suggested_stay_minutes', 'note', 'place_id',
        'area', 'availability', 'reservation_requirement', 'maps_url', 'source_url', 'checked_at', 'filled_by'))
    and (not p_all or (p_fields ? 'name_zh' and p_fields ? 'type' and p_fields ? 'suggested_stay_minutes'))
    and (not p_fields ? 'place_id' or jsonb_typeof(p_fields -> 'place_id') = 'null'
      or ((p_fields ->> 'place_id') ~ '^[A-Za-z0-9_-]+$' and char_length(p_fields ->> 'place_id') between 10 and 300))
    and (not p_fields ? 'availability' or private.availability_valid(p_fields -> 'availability'))
    and (not p_fields ? 'reservation_requirement' or p_fields ->> 'reservation_requirement' in ('none', 'recommended', 'required'))
    and (not p_fields ? 'filled_by' or p_fields ->> 'filled_by' in ('user', 'ai'))
    and (not p_fields ? 'checked_at' or jsonb_typeof(p_fields -> 'checked_at') = 'null' or (p_fields ->> 'checked_at') ~ '^\d{4}-\d{2}-\d{2}$')
    and (not p_fields ? 'area' or jsonb_typeof(p_fields -> 'area') in ('null', 'string'))
    and (not p_fields ? 'maps_url' or jsonb_typeof(p_fields -> 'maps_url') in ('null', 'string'))
    and (not p_fields ? 'source_url' or jsonb_typeof(p_fields -> 'source_url') in ('null', 'string'));
$$;
grant execute on function private.availability_valid(jsonb) to atps_item_editor, atps_change_writer;

-- 新增、修改、批次與提案的套用（取代決策 0010 E、0011 的版本，只多寫入上述欄位）
create or replace function public.add_trip_item(p_trip uuid, p_item jsonb, p_slot jsonb, p_draft jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_trip public.trips;
  v_id uuid;
  v_date date := (p_slot ->> 'date')::date;
begin
  v_trip := private.item_edit_trip(p_trip, array[v_date]);
  if p_item is null or not private.item_fields_valid(p_item, true) then
    raise exception '項目內容不正確' using errcode = '22023';
  end if;
  insert into public.itinerary_items (trip_id, name_zh, type, address, place_id, suggested_stay_minutes, note,
    priority, weather_dependency, recommendation_reason, score_personal_value, score_uniqueness, score_geographic_fit,
    score_time_cost, score_transport_cost, score_weather_dependency, score_time_slot_dependency, score_substitutability,
    verification_status, lifecycle_status, origin, added_by,
    area, availability, reservation_requirement, maps_url, source_url, checked_at, filled_by)
  values (p_trip, p_item ->> 'name_zh', (p_item ->> 'type')::public.item_type, p_item ->> 'address', p_item ->> 'place_id',
    (p_item ->> 'suggested_stay_minutes')::integer, p_item ->> 'note',
    3, 'medium', '成員新增', 3, 3, 3, 3, 3, 3, 3, 3,
    'user_confirmed', 'verified', 'user', private.session_user_id(),
    p_item ->> 'area', coalesce(p_item -> 'availability', '[]'::jsonb),
    coalesce((p_item ->> 'reservation_requirement')::public.reservation_requirement, 'none'),
    p_item ->> 'maps_url', p_item ->> 'source_url', (p_item ->> 'checked_at')::date,
    coalesce((p_item ->> 'filled_by')::public.item_filled_by, 'user'))
  returning id into v_id;
  if v_date is not null then
    perform private.begin_manual_schedule(v_trip, p_draft);
    perform private.apply_item_slots(v_trip, jsonb_build_array(jsonb_build_object('itemId', v_id, 'date', p_slot -> 'date',
      'start', p_slot -> 'start', 'end', p_slot -> 'end')));
  end if;
  update public.trips set current_version = current_version + 1 where id = p_trip;
  return v_id;
end;
$$;

create or replace function public.update_trip_item(p_item uuid, p_fields jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_item public.itinerary_items;
  v_end time;
begin
  select * into v_item from public.itinerary_items where id = p_item;
  if v_item.id is null then
    raise exception '沒有編輯權限' using errcode = '42501';
  end if;
  perform private.item_edit_trip(v_item.trip_id, array[v_item.scheduled_date]);
  if p_fields is null or not private.item_fields_valid(p_fields, false) or p_fields = '{}'::jsonb then
    raise exception '項目內容不正確' using errcode = '22023';
  end if;
  if v_item.lifecycle_status not in ('candidate', 'pending_verification', 'verified') then
    raise exception '已批准的項目請改為提出變更' using errcode = '55000';
  end if;
  if v_item.scheduled_start is not null and p_fields ? 'suggested_stay_minutes' then
    if extract(hour from v_item.scheduled_start) * 60 + extract(minute from v_item.scheduled_start)
       + (p_fields ->> 'suggested_stay_minutes')::integer > 23 * 60 + 59 then
      raise exception '停留時間超過當天' using errcode = '22023';
    end if;
    v_end := v_item.scheduled_start + make_interval(mins => (p_fields ->> 'suggested_stay_minutes')::integer);
  end if;
  update public.itinerary_items set
    name_zh = case when p_fields ? 'name_zh' then p_fields ->> 'name_zh' else name_zh end,
    type = case when p_fields ? 'type' then (p_fields ->> 'type')::public.item_type else type end,
    address = case when p_fields ? 'address' then p_fields ->> 'address' else address end,
    place_id = case when p_fields ? 'place_id' then p_fields ->> 'place_id' else place_id end,
    suggested_stay_minutes = case when p_fields ? 'suggested_stay_minutes' then (p_fields ->> 'suggested_stay_minutes')::integer else suggested_stay_minutes end,
    note = case when p_fields ? 'note' then p_fields ->> 'note' else note end,
    area = case when p_fields ? 'area' then p_fields ->> 'area' else area end,
    availability = case when p_fields ? 'availability' then p_fields -> 'availability' else availability end,
    reservation_requirement = case when p_fields ? 'reservation_requirement'
      then (p_fields ->> 'reservation_requirement')::public.reservation_requirement else reservation_requirement end,
    maps_url = case when p_fields ? 'maps_url' then p_fields ->> 'maps_url' else maps_url end,
    source_url = case when p_fields ? 'source_url' then p_fields ->> 'source_url' else source_url end,
    checked_at = case when p_fields ? 'checked_at' then (p_fields ->> 'checked_at')::date else checked_at end,
    filled_by = case when p_fields ? 'filled_by' then (p_fields ->> 'filled_by')::public.item_filled_by else filled_by end,
    scheduled_end = coalesce(v_end, scheduled_end)
  where id = p_item;
  update public.trips set current_version = current_version + 1 where id = v_item.trip_id;
end;
$$;

create or replace function public.edit_trip_items(p_trip uuid, p_ops jsonb, p_draft jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_trip public.trips;
  v_op jsonb;
  v_dates date[] := '{}';
  v_slots jsonb := '[]';
  v_current date;
  v_count integer := 0;
begin
  if coalesce(jsonb_typeof(p_ops), '') <> 'array' or jsonb_array_length(p_ops) not between 1 and 100 then
    raise exception '變更內容不完整' using errcode = '22023';
  end if;
  for v_op in select value from jsonb_array_elements(p_ops) loop
    if v_op ->> 'op' not in ('add_item', 'update_item', 'remove_item', 'schedule_item') then
      raise exception '不支援的操作' using errcode = '22023';
    end if;
    if v_op ->> 'date' is not null then
      v_dates := v_dates || (v_op ->> 'date')::date;
    end if;
    if v_op ->> 'op' <> 'add_item' then
      v_current := (select scheduled_date from public.itinerary_items where id = (v_op ->> 'itemId')::uuid and trip_id = p_trip);
      if v_current is not null then
        v_dates := v_dates || v_current;
      end if;
    end if;
  end loop;
  v_trip := private.item_edit_trip(p_trip, v_dates);

  if exists (select 1 from jsonb_array_elements(p_ops) o where o.value ->> 'op' in ('schedule_item', 'add_item')) then
    perform private.begin_manual_schedule(v_trip, p_draft);
  end if;

  for v_op in select value from jsonb_array_elements(p_ops) loop
    case v_op ->> 'op'
      when 'add_item' then
        if not private.item_fields_valid(v_op -> 'item', true) then
          raise exception '項目內容不正確' using errcode = '22023';
        end if;
        insert into public.itinerary_items (id, trip_id, name_zh, type, address, place_id, suggested_stay_minutes, note,
          priority, weather_dependency, recommendation_reason, score_personal_value, score_uniqueness, score_geographic_fit,
          score_time_cost, score_transport_cost, score_weather_dependency, score_time_slot_dependency, score_substitutability,
          verification_status, lifecycle_status, origin, added_by,
    area, availability, reservation_requirement, maps_url, source_url, checked_at, filled_by)
        values ((v_op ->> 'itemId')::uuid, p_trip, v_op -> 'item' ->> 'name_zh', (v_op -> 'item' ->> 'type')::public.item_type,
          v_op -> 'item' ->> 'address', v_op -> 'item' ->> 'place_id', (v_op -> 'item' ->> 'suggested_stay_minutes')::integer,
          v_op -> 'item' ->> 'note', 3, 'medium', '成員新增', 3, 3, 3, 3, 3, 3, 3, 3,
          'user_confirmed', 'verified', 'user', private.session_user_id(),
    (v_op -> 'item') ->> 'area', coalesce((v_op -> 'item') -> 'availability', '[]'::jsonb),
    coalesce(((v_op -> 'item') ->> 'reservation_requirement')::public.reservation_requirement, 'none'),
    (v_op -> 'item') ->> 'maps_url', (v_op -> 'item') ->> 'source_url', ((v_op -> 'item') ->> 'checked_at')::date,
    coalesce(((v_op -> 'item') ->> 'filled_by')::public.item_filled_by, 'user'));
        if v_op ->> 'date' is not null then
          v_slots := v_slots || jsonb_build_object('itemId', v_op -> 'itemId', 'date', v_op -> 'date', 'start', v_op -> 'start', 'end', v_op -> 'end');
        end if;
      when 'update_item' then
        perform public.update_trip_item((v_op ->> 'itemId')::uuid, v_op -> 'fields');
      when 'remove_item' then
        perform public.delete_trip_item((v_op ->> 'itemId')::uuid);
      when 'schedule_item' then
        v_slots := v_slots || jsonb_build_object('itemId', v_op -> 'itemId', 'date', v_op -> 'date', 'start', v_op -> 'start', 'end', v_op -> 'end');
    end case;
    v_count := v_count + 1;
  end loop;
  if jsonb_array_length(v_slots) > 0 then
    perform private.apply_item_slots(v_trip, v_slots);
  end if;
  update public.trips set current_version = current_version + 1 where id = p_trip;
  return v_count;
end;
$$;

create or replace function private.commit_proposal(p_proposal_id uuid, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_p public.proposals;
  v_trip_id uuid;
  v_trip_status public.trip_status;
  v_current integer;
  v_kind public.version_kind;
  v_op jsonb;
  v_fields jsonb;
  v_item public.itinerary_items;
  v_old jsonb := '[]';
  v_new jsonb := '[]';
  v_major integer;
  v_minor integer;
  v_invalidated uuid[];
  v_id uuid;
  v_end time;
  v_life public.lifecycle_status;
begin
  select trip_id into v_trip_id from public.proposals where id = p_proposal_id;
  if not found then
    raise exception '找不到提案' using errcode = '42501';
  end if;
  select current_version, status into v_current, v_trip_status from public.trips where id = v_trip_id for update;
  select * into v_p from public.proposals where id = p_proposal_id for update;
  if v_p.status <> 'pending' then
    raise exception '只有待批准的提案可以批准' using errcode = '22023';
  end if;

  if v_p.base_version <> v_current then
    update public.proposals set status = 'invalidated', decided_by = p_actor, decided_at = now() where id = v_p.id;
    perform private.notify_members(v_p.trip_id, 'proposal_invalidated', v_p.id, p_actor);
    return jsonb_build_object('outcome', 'invalidated');
  end if;

  v_kind := (v_p.change ->> 'versionKind')::public.version_kind;
  if v_kind is null or jsonb_typeof(v_p.change -> 'operations') <> 'array'
     or jsonb_array_length(v_p.change -> 'operations') = 0 then
    raise exception '提案內容不完整' using errcode = '22023';
  end if;

  for v_op in select value from jsonb_array_elements(v_p.change -> 'operations') loop
    if v_op ->> 'op' in ('add_item', 'update_item', 'remove_item') and v_p.proposer_member_id is null then
      raise exception '只有成員可以提出新增、修改或刪除' using errcode = '42501';
    end if;

    if v_op ->> 'op' = 'add_item' then
      v_fields := v_op -> 'item';
      if v_fields is null or not private.item_fields_valid(v_fields, true) then
        raise exception '提案內容不完整' using errcode = '22023';
      end if;
      v_life := case
        when v_op ->> 'date' is null then 'verified'
        when v_trip_status in ('locked', 'in_progress') then 'modified'
        when exists (select 1 from public.days d where d.trip_id = v_p.trip_id and d.date = (v_op ->> 'date')::date and d.status <> 'draft')
          then 'approved'
        else 'verified' end;
      insert into public.itinerary_items (id, trip_id, name_zh, type, address, place_id, suggested_stay_minutes, note,
        priority, weather_dependency, recommendation_reason, score_personal_value, score_uniqueness, score_geographic_fit,
        score_time_cost, score_transport_cost, score_weather_dependency, score_time_slot_dependency, score_substitutability,
        verification_status, lifecycle_status, origin, added_by, scheduled_date, scheduled_start, scheduled_end,
        area, availability, reservation_requirement, maps_url, source_url, checked_at, filled_by)
      values ((v_op ->> 'itemId')::uuid, v_p.trip_id, v_fields ->> 'name_zh', (v_fields ->> 'type')::public.item_type,
        v_fields ->> 'address', v_fields ->> 'place_id', (v_fields ->> 'suggested_stay_minutes')::integer, v_fields ->> 'note',
        3, 'medium', '成員新增', 3, 3, 3, 3, 3, 3, 3, 3, 'user_confirmed', v_life,
        'user', v_p.proposer_member_id, (v_op ->> 'date')::date, (v_op ->> 'start')::time, (v_op ->> 'end')::time,
    v_fields ->> 'area', coalesce(v_fields -> 'availability', '[]'::jsonb),
    coalesce((v_fields ->> 'reservation_requirement')::public.reservation_requirement, 'none'),
    v_fields ->> 'maps_url', v_fields ->> 'source_url', (v_fields ->> 'checked_at')::date,
    coalesce((v_fields ->> 'filled_by')::public.item_filled_by, 'user'));
      v_new := v_new || jsonb_build_object('itemId', v_op -> 'itemId', 'added', v_fields ->> 'name_zh',
        'date', v_op -> 'date', 'start', v_op -> 'start', 'end', v_op -> 'end');
      continue;
    end if;

    select * into v_item from public.itinerary_items
      where id = (v_op ->> 'itemId')::uuid and trip_id = v_p.trip_id for update;
    if not found then
      raise exception '提案只能修改同一行程的項目' using errcode = '42501';
    end if;

    case v_op ->> 'op'
      when 'schedule_item' then
        v_old := v_old || jsonb_build_object('itemId', v_item.id, 'date', v_item.scheduled_date,
          'start', v_item.scheduled_start, 'end', v_item.scheduled_end);
        update public.itinerary_items set
          scheduled_date = (v_op ->> 'date')::date,
          scheduled_start = (v_op ->> 'start')::time,
          scheduled_end = (v_op ->> 'end')::time
        where id = v_item.id;
        v_new := v_new || jsonb_build_object('itemId', v_item.id, 'date', v_op -> 'date',
          'start', v_op -> 'start', 'end', v_op -> 'end');
      when 'set_at_risk' then
        v_old := v_old || jsonb_build_object('itemId', v_item.id, 'atRisk', v_item.at_risk);
        update public.itinerary_items set at_risk = (v_op ->> 'atRisk')::boolean where id = v_item.id;
        v_new := v_new || jsonb_build_object('itemId', v_item.id, 'atRisk', v_op -> 'atRisk');
      when 'update_item' then
        v_fields := v_op -> 'fields';
        if v_fields is null or v_fields = '{}'::jsonb or not private.item_fields_valid(v_fields, false) then
          raise exception '提案內容不完整' using errcode = '22023';
        end if;
        v_end := null;
        if v_item.scheduled_start is not null and v_fields ? 'suggested_stay_minutes' then
          if extract(hour from v_item.scheduled_start) * 60 + extract(minute from v_item.scheduled_start)
             + (v_fields ->> 'suggested_stay_minutes')::integer > 23 * 60 + 59 then
            raise exception '停留時間超過當天' using errcode = '22023';
          end if;
          v_end := v_item.scheduled_start + make_interval(mins => (v_fields ->> 'suggested_stay_minutes')::integer);
        end if;
        v_old := v_old || jsonb_build_object('itemId', v_item.id, 'fields', (
          select coalesce(jsonb_object_agg(k, to_jsonb(v_item) -> k), '{}'::jsonb) from jsonb_object_keys(v_fields) k));
        update public.itinerary_items set
          name_zh = case when v_fields ? 'name_zh' then v_fields ->> 'name_zh' else name_zh end,
          type = case when v_fields ? 'type' then (v_fields ->> 'type')::public.item_type else type end,
          address = case when v_fields ? 'address' then v_fields ->> 'address' else address end,
          place_id = case when v_fields ? 'place_id' then v_fields ->> 'place_id' else place_id end,
          suggested_stay_minutes = case when v_fields ? 'suggested_stay_minutes'
            then (v_fields ->> 'suggested_stay_minutes')::integer else suggested_stay_minutes end,
          note = case when v_fields ? 'note' then v_fields ->> 'note' else note end,
          area = case when v_fields ? 'area' then v_fields ->> 'area' else area end,
          availability = case when v_fields ? 'availability' then v_fields -> 'availability' else availability end,
          reservation_requirement = case when v_fields ? 'reservation_requirement'
          then (v_fields ->> 'reservation_requirement')::public.reservation_requirement else reservation_requirement end,
          maps_url = case when v_fields ? 'maps_url' then v_fields ->> 'maps_url' else maps_url end,
          source_url = case when v_fields ? 'source_url' then v_fields ->> 'source_url' else source_url end,
          checked_at = case when v_fields ? 'checked_at' then (v_fields ->> 'checked_at')::date else checked_at end,
          filled_by = case when v_fields ? 'filled_by' then (v_fields ->> 'filled_by')::public.item_filled_by else filled_by end,
          scheduled_end = coalesce(v_end, scheduled_end)
        where id = v_item.id;
        v_new := v_new || jsonb_build_object('itemId', v_item.id, 'fields', v_fields);
      when 'remove_item' then
        v_old := v_old || jsonb_build_object('itemId', v_item.id, 'name', v_item.name_zh, 'date', v_item.scheduled_date,
          'start', v_item.scheduled_start, 'end', v_item.scheduled_end);
        if v_item.lifecycle_status in ('candidate', 'pending_verification', 'verified') then
          delete from public.itinerary_items where id = v_item.id;
        else
          update public.itinerary_items set lifecycle_status = 'cancelled', scheduled_date = null, scheduled_start = null,
            scheduled_end = null where id = v_item.id;
        end if;
        v_new := v_new || jsonb_build_object('itemId', v_item.id, 'removed', true);
      else
        raise exception '未知的變更操作' using errcode = '22023';
    end case;
  end loop;

  select v.major, v.minor into v_major, v_minor from public.versions v
    where v.trip_id = v_p.trip_id order by v.major desc, v.minor desc limit 1;
  if v_major is null then
    v_major := 1; v_minor := 0;
  elsif v_kind = 'major' then
    v_major := v_major + 1; v_minor := 0;
  else
    v_minor := v_minor + 1;
  end if;

  update public.trips set current_version = current_version + 1 where id = v_p.trip_id;
  insert into public.versions (trip_id, major, minor, kind, summary, reason, proposal_id, approved_by,
    impact_scope, old_arrangement, new_arrangement, base_version)
  values (v_p.trip_id, v_major, v_minor, v_kind, v_p.change ->> 'summary', v_p.change ->> 'reason', v_p.id, p_actor,
    v_p.impact_scope, v_old, v_new, v_p.base_version);
  update public.proposals set status = 'applied', decided_by = p_actor, decided_at = now() where id = v_p.id;
  perform private.notify_members(v_p.trip_id, 'proposal_applied', v_p.id, p_actor);

  with invalidated as (
    update public.proposals set status = 'invalidated', decided_at = now()
    where v_p.live_branch_id is not null and live_branch_id = v_p.live_branch_id
      and status = 'pending' and id <> v_p.id
    returning id
  )
  select coalesce(array_agg(id order by id), '{}') into v_invalidated from invalidated;
  foreach v_id in array v_invalidated loop
    perform private.notify_members(v_p.trip_id, 'proposal_invalidated', v_id, p_actor);
  end loop;

  return jsonb_build_object('outcome', 'applied', 'major', v_major, 'minor', v_minor,
    'invalidated_ids', to_jsonb(v_invalidated));
end;
$$;

-- 3 一份設定檔在一個交易內套用 ---------------------------------------------------------------------
-- p_mode：none（沒有項目變更）、direct（鎖定前，edit_trip_items）、applied（Owner，apply_owner_change）、proposal（Companion，待批准提案）。
-- p_base_version 為使用者看到差異時的行程版本（SH-04）：已變更時整份不套用。
create function public.apply_trip_file(p_trip uuid, p_base_version integer, p_settings jsonb, p_mode text, p_change jsonb,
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
    insert into public.bookings (trip_id, kind, title, starts_at, ends_at, timezone, location, confirmation_code, note, item_id, created_by)
    values (p_trip, (v_row ->> 'kind')::public.booking_kind, v_row ->> 'title', (v_row ->> 'starts_at')::timestamptz,
      (v_row ->> 'ends_at')::timestamptz, v_row ->> 'timezone', v_row ->> 'location', v_row ->> 'confirmation_code',
      v_row ->> 'note', (v_row ->> 'item_id')::uuid, v_actor);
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

revoke all on function public.apply_trip_file(uuid, integer, jsonb, text, jsonb, jsonb, date[], jsonb, jsonb) from public, anon, service_role;
grant execute on function public.apply_trip_file(uuid, integer, jsonb, text, jsonb, jsonb, date[], jsonb, jsonb) to authenticated;
