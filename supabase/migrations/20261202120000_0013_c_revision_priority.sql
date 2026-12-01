-- 決策 0013 E：設定檔的修訂號與地點的優先順序（2026-12-01 使用者選定）。
-- 1. trips.revision：可匯出的內容（行程設定、旅行基線、可排入的地點與造訪、預訂、清單與清單項目）改變時由 trigger 加一，
--    與 current_version（提案的基準版本）分開：預訂或清單的修改不會讓待批准的提案失效；背景更新（At Risk、座標、評分）不加。
--    擁有者 atps_revision_writer（只可更新 revision）。
-- 2. itinerary_items.place_priority（required 必去、preferred 想去、optional 可刪）與 min_stay_minutes（最短停留，5–600 分鐘）；
--    成員可填寫的欄位加入這兩個欄位，新增、修改、批次與提案的套用一併寫入，地點的同步加入這兩個欄位。RLS 不變。

-- 1 欄位 ------------------------------------------------------------------------------------------
create type public.place_priority as enum ('required', 'preferred', 'optional');
alter table public.itinerary_items add column place_priority public.place_priority not null default 'preferred';
alter table public.itinerary_items add column min_stay_minutes integer check (min_stay_minutes between 5 and 600);
grant update (place_priority, min_stay_minutes) on public.itinerary_items to atps_item_editor, atps_change_writer, atps_place_sync;
alter table public.trips add column revision integer not null default 1 check (revision >= 1);

-- 2 修訂號 ----------------------------------------------------------------------------------------
create role atps_revision_writer nologin;
grant atps_revision_writer to postgres;
grant usage on schema public, private to atps_revision_writer;
grant select, update (revision) on public.trips to atps_revision_writer;
create policy revision_writer_select on public.trips for select to atps_revision_writer using (true);
create policy revision_writer_update on public.trips for update to atps_revision_writer using (true) with check (true);

create function private.bump_trip_revision() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.trips set revision = revision + 1
  where id = case when tg_op = 'DELETE' then old.trip_id else new.trip_id end;
  return null;
end;
$$;
grant create on schema private to atps_revision_writer;
alter function private.bump_trip_revision() owner to atps_revision_writer;
revoke create on schema private from atps_revision_writer;
revoke all on function private.bump_trip_revision() from public, anon, authenticated, service_role;

-- 行程設定（名稱、目的地、日期）：同一列直接加一
create function private.bump_own_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.name is distinct from old.name or new.destination is distinct from old.destination
     or new.start_date is distinct from old.start_date or new.end_date is distinct from old.end_date then
    new.revision := old.revision + 1;
  end if;
  return new;
end;
$$;
revoke all on function private.bump_own_revision() from public, anon, authenticated, service_role;
create trigger bump_own_revision before update on public.trips for each row execute function private.bump_own_revision();

-- 可排入的地點與造訪：新增、刪除（未核實的 AI 研究候選不算），以及設定檔中的欄位改變
create trigger bump_revision_item_insert after insert on public.itinerary_items for each row
  when (new.verification_status in ('verified', 'partially_verified', 'user_confirmed')) execute function private.bump_trip_revision();
create trigger bump_revision_item_delete after delete on public.itinerary_items for each row
  when (old.verification_status in ('verified', 'partially_verified', 'user_confirmed')) execute function private.bump_trip_revision();
create trigger bump_revision_item_update after update of name_zh, type, address, place_id, maps_url, suggested_stay_minutes, availability, area,
  reservation_requirement, note, source_url, checked_at, filled_by, scheduled_date, scheduled_start, scheduled_end, verification_status,
  lifecycle_status, candidate_role, visit_note, place_priority, min_stay_minutes on public.itinerary_items for each row
  when (old.name_zh is distinct from new.name_zh or old.type is distinct from new.type or old.address is distinct from new.address
    or old.place_id is distinct from new.place_id or old.maps_url is distinct from new.maps_url
    or old.suggested_stay_minutes is distinct from new.suggested_stay_minutes or old.availability is distinct from new.availability
    or old.area is distinct from new.area or old.reservation_requirement is distinct from new.reservation_requirement
    or old.note is distinct from new.note or old.source_url is distinct from new.source_url or old.checked_at is distinct from new.checked_at
    or old.filled_by is distinct from new.filled_by or old.scheduled_date is distinct from new.scheduled_date
    or old.scheduled_start is distinct from new.scheduled_start or old.scheduled_end is distinct from new.scheduled_end
    or old.verification_status is distinct from new.verification_status or old.lifecycle_status is distinct from new.lifecycle_status
    or old.candidate_role is distinct from new.candidate_role or old.visit_note is distinct from new.visit_note
    or old.place_priority is distinct from new.place_priority or old.min_stay_minutes is distinct from new.min_stay_minutes)
  execute function private.bump_trip_revision();
create trigger bump_revision after insert or update or delete on public.bookings for each row execute function private.bump_trip_revision();
create trigger bump_revision after insert or update or delete on public.checklists for each row execute function private.bump_trip_revision();
create trigger bump_revision after insert or update or delete on public.checklist_items for each row execute function private.bump_trip_revision();
create trigger bump_revision after insert or update of data, confirmed_at on public.trip_baselines for each row
  execute function private.bump_trip_revision();

-- 3 成員可填寫的欄位、寫入路徑與地點的同步（取代決策 0013 A 的版本，只多寫入 place_priority、min_stay_minutes）--------------
create or replace function private.item_fields_valid(p_fields jsonb, p_all boolean) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(p_fields) = 'object'
    and not exists (select 1 from jsonb_object_keys(p_fields) k
      where k not in ('name_zh', 'type', 'address', 'suggested_stay_minutes', 'note', 'place_id',
        'area', 'availability', 'reservation_requirement', 'maps_url', 'source_url', 'checked_at', 'filled_by',
        'visit_of', 'visit_note', 'place_priority', 'min_stay_minutes'))
    and (not p_all or (p_fields ? 'name_zh' and p_fields ? 'type' and p_fields ? 'suggested_stay_minutes'))
    and (not p_fields ? 'place_id' or jsonb_typeof(p_fields -> 'place_id') = 'null'
      or ((p_fields ->> 'place_id') ~ '^[A-Za-z0-9_-]+$' and char_length(p_fields ->> 'place_id') between 10 and 300))
    and (not p_fields ? 'availability' or private.availability_valid(p_fields -> 'availability'))
    and (not p_fields ? 'reservation_requirement' or p_fields ->> 'reservation_requirement' in ('none', 'recommended', 'required'))
    and (not p_fields ? 'filled_by' or p_fields ->> 'filled_by' in ('user', 'ai'))
    and (not p_fields ? 'checked_at' or jsonb_typeof(p_fields -> 'checked_at') = 'null' or (p_fields ->> 'checked_at') ~ '^\d{4}-\d{2}-\d{2}$')
    and (not p_fields ? 'area' or jsonb_typeof(p_fields -> 'area') in ('null', 'string'))
    and (not p_fields ? 'maps_url' or jsonb_typeof(p_fields -> 'maps_url') in ('null', 'string'))
    and (not p_fields ? 'source_url' or jsonb_typeof(p_fields -> 'source_url') in ('null', 'string'))
    -- 決策 0013 A：再訪只在新增時指定地點（之後不可修改）；造訪說明 1–80 字或 null
    and (not p_fields ? 'visit_of' or (p_all and (jsonb_typeof(p_fields -> 'visit_of') = 'null'
      or (p_fields ->> 'visit_of') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')))
    and (not p_fields ? 'visit_note' or jsonb_typeof(p_fields -> 'visit_note') = 'null'
      or (jsonb_typeof(p_fields -> 'visit_note') = 'string' and char_length(p_fields ->> 'visit_note') between 1 and 80))
    -- 決策 0013 E：優先順序與最短停留
    and (not p_fields ? 'place_priority' or p_fields ->> 'place_priority' in ('required', 'preferred', 'optional'))
    and (not p_fields ? 'min_stay_minutes' or jsonb_typeof(p_fields -> 'min_stay_minutes') = 'null'
      or (jsonb_typeof(p_fields -> 'min_stay_minutes') = 'number' and (p_fields ->> 'min_stay_minutes') ~ '^[0-9]{1,3}$'));
$$;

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
    area, availability, reservation_requirement, maps_url, source_url, checked_at, filled_by, place_priority, min_stay_minutes)
  values (p_trip, p_item ->> 'name_zh', (p_item ->> 'type')::public.item_type, p_item ->> 'address', p_item ->> 'place_id',
    (p_item ->> 'suggested_stay_minutes')::integer, p_item ->> 'note',
    3, 'medium', '成員新增', 3, 3, 3, 3, 3, 3, 3, 3,
    'user_confirmed', 'verified', 'user', private.session_user_id(),
    p_item ->> 'area', coalesce(p_item -> 'availability', '[]'::jsonb),
    coalesce((p_item ->> 'reservation_requirement')::public.reservation_requirement, 'none'),
    p_item ->> 'maps_url', p_item ->> 'source_url', (p_item ->> 'checked_at')::date,
    coalesce((p_item ->> 'filled_by')::public.item_filled_by, 'user'),
    coalesce((p_item ->> 'place_priority')::public.place_priority, 'preferred'), (p_item ->> 'min_stay_minutes')::integer)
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
    visit_note = case when p_fields ? 'visit_note' then p_fields ->> 'visit_note' else visit_note end,
    place_priority = case when p_fields ? 'place_priority' then (p_fields ->> 'place_priority')::public.place_priority else place_priority end,
    min_stay_minutes = case when p_fields ? 'min_stay_minutes' then (p_fields ->> 'min_stay_minutes')::integer else min_stay_minutes end,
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
    area, availability, reservation_requirement, maps_url, source_url, checked_at, filled_by, visit_of, visit_note,
    place_priority, min_stay_minutes)
        values ((v_op ->> 'itemId')::uuid, p_trip, v_op -> 'item' ->> 'name_zh', (v_op -> 'item' ->> 'type')::public.item_type,
          v_op -> 'item' ->> 'address', v_op -> 'item' ->> 'place_id', (v_op -> 'item' ->> 'suggested_stay_minutes')::integer,
          v_op -> 'item' ->> 'note', 3, 'medium', '成員新增', 3, 3, 3, 3, 3, 3, 3, 3,
          'user_confirmed', 'verified', 'user', private.session_user_id(),
    (v_op -> 'item') ->> 'area', coalesce((v_op -> 'item') -> 'availability', '[]'::jsonb),
    coalesce(((v_op -> 'item') ->> 'reservation_requirement')::public.reservation_requirement, 'none'),
    (v_op -> 'item') ->> 'maps_url', (v_op -> 'item') ->> 'source_url', ((v_op -> 'item') ->> 'checked_at')::date,
    coalesce(((v_op -> 'item') ->> 'filled_by')::public.item_filled_by, 'user'),
    ((v_op -> 'item') ->> 'visit_of')::uuid, (v_op -> 'item') ->> 'visit_note',
    coalesce(((v_op -> 'item') ->> 'place_priority')::public.place_priority, 'preferred'), ((v_op -> 'item') ->> 'min_stay_minutes')::integer);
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
        area, availability, reservation_requirement, maps_url, source_url, checked_at, filled_by, visit_of, visit_note,
        place_priority, min_stay_minutes)
      values ((v_op ->> 'itemId')::uuid, v_p.trip_id, v_fields ->> 'name_zh', (v_fields ->> 'type')::public.item_type,
        v_fields ->> 'address', v_fields ->> 'place_id', (v_fields ->> 'suggested_stay_minutes')::integer, v_fields ->> 'note',
        3, 'medium', '成員新增', 3, 3, 3, 3, 3, 3, 3, 3, 'user_confirmed', v_life,
        'user', v_p.proposer_member_id, (v_op ->> 'date')::date, (v_op ->> 'start')::time, (v_op ->> 'end')::time,
    v_fields ->> 'area', coalesce(v_fields -> 'availability', '[]'::jsonb),
    coalesce((v_fields ->> 'reservation_requirement')::public.reservation_requirement, 'none'),
    v_fields ->> 'maps_url', v_fields ->> 'source_url', (v_fields ->> 'checked_at')::date,
    coalesce((v_fields ->> 'filled_by')::public.item_filled_by, 'user'),
    (v_fields ->> 'visit_of')::uuid, v_fields ->> 'visit_note',
    coalesce((v_fields ->> 'place_priority')::public.place_priority, 'preferred'), (v_fields ->> 'min_stay_minutes')::integer);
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
          visit_note = case when v_fields ? 'visit_note' then v_fields ->> 'visit_note' else visit_note end,
          place_priority = case when v_fields ? 'place_priority' then (v_fields ->> 'place_priority')::public.place_priority else place_priority end,
          min_stay_minutes = case when v_fields ? 'min_stay_minutes' then (v_fields ->> 'min_stay_minutes')::integer else min_stay_minutes end,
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

create or replace function private.sync_place_fields() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_place uuid := coalesce(new.visit_of, new.id);
begin
  -- 同步本身觸發的更新不再往下同步
  if pg_trigger_depth() > 1 then
    return null;
  end if;
  update public.itinerary_items set
    name_zh = new.name_zh, type = new.type, address = new.address, place_id = new.place_id, maps_url = new.maps_url,
    area = new.area, availability = new.availability, reservation_requirement = new.reservation_requirement, note = new.note,
    source_url = new.source_url, checked_at = new.checked_at, filled_by = new.filled_by,
    place_priority = new.place_priority, min_stay_minutes = new.min_stay_minutes
  where (id = v_place or visit_of = v_place) and id <> new.id;
  return null;
end;
$$;

drop trigger sync_place_fields on public.itinerary_items;
create trigger sync_place_fields after update of name_zh, type, address, place_id, maps_url, area, availability,
  reservation_requirement, note, source_url, checked_at, filled_by, place_priority, min_stay_minutes on public.itinerary_items
  for each row when (
    old.name_zh is distinct from new.name_zh or old.type is distinct from new.type or old.address is distinct from new.address
    or old.place_id is distinct from new.place_id or old.maps_url is distinct from new.maps_url or old.area is distinct from new.area
    or old.availability is distinct from new.availability or old.reservation_requirement is distinct from new.reservation_requirement
    or old.note is distinct from new.note or old.source_url is distinct from new.source_url or old.checked_at is distinct from new.checked_at
    or old.filled_by is distinct from new.filled_by or old.place_priority is distinct from new.place_priority
    or old.min_stay_minutes is distinct from new.min_stay_minutes)
  execute function private.sync_place_fields();
