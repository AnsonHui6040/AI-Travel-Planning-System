import "server-only";
import { DEFAULT_TRAVEL_MINUTES, legGapMinutes, type FileState, type LegSource, type StatePlace, type StateVisit } from "@atps/core";
import { SupabaseSensitiveFields } from "@atps/db";
import { availabilitySlot, storedMobilityEstimate, tripBaselineData, uuid, type TripBaselineData } from "@atps/schemas";
import { loadEditContext } from "./item-edit";
import type { EditContext } from "./item-edit-core";
import { makeScrub, resolveKnownValues } from "./scrub-core";
import { resolveAccess, type ServerAccess } from "./session-access";

// 決策 0012：設定檔的目前狀態。以使用者本人的 session（RLS）讀取；預訂不讀取預約碼。
// 匯出的是整個行程中可以排入的地點（已核實、部分核實或使用者確認的 Primary）；未核實的 AI 研究候選不在檔案中，匯入時也不受影響。
// 檔案會交給使用者的對話 AI：自由文字以 buildImportPayload 的規則移除全名、電話、電子郵件（S-07）。
// 差異以同一份處理過的狀態比較，因此未修改的檔案再匯入時沒有差異，也不會把移除標記寫回。
// 決策 0013 A：地點是 visit_of 為空的列，再訪（visit_of 指向地點）只出現在每日；座標只在 30 日內（D28）才讀出，只用於比對。

const PLACE_STATES = ["candidate", "pending_verification", "verified", "approved", "locked", "change_proposed", "modified"];
const USABLE = ["verified", "partially_verified", "user_confirmed"];
const COORD_DAYS = 30;

export interface TripFileContext {
  state: FileState;
  edit: EditContext;
  shortTripId: string;
  role: "owner" | "companion" | "viewer";
}

// access：遠端 MCP 注入以 OAuth token 建立的 client（OAuth token 讀不到預訂與敏感欄位，這兩項在檔案中為空，見決策 0014 第 5 節）。
// 移除個資用的已知值：App 以本人 session 讀取；MCP 的 OAuth token 呼叫不了該函式，改由 access.knownSensitiveValues 注入，
// 注入的提供者失敗時整個載入失敗（fail closed），不退回空值
export async function loadTripFileContext(tripId: string, injected?: ServerAccess): Promise<TripFileContext | null> {
  if (!uuid.safeParse(tripId).success) return null;
  const access = await resolveAccess(injected);
  if (!access) return null;
  const { session } = access;
  const [{ data: trip }, { data: member }, { data: stored }] = await Promise.all([
    session.from("trips").select("id, name, destination, timezone, status, revision").eq("id", tripId).maybeSingle(),
    session.from("trip_members").select("role").eq("trip_id", tripId).eq("user_id", access.userId).maybeSingle(),
    session.from("trip_baselines").select("data, confirmed_at").eq("trip_id", tripId).eq("version", 1).maybeSingle(),
  ]);
  if (!trip || !member) return null;
  const parsedBaseline = stored?.confirmed_at ? tripBaselineData.safeParse(stored.data) : null;
  if (!parsedBaseline?.success) return null;
  const edit = await loadEditContext(tripId, access);
  if (!edit) return null;

  const [{ data: rows }, { data: bookingRows }, { data: listRows }, { data: listItemRows }, { data: legRows }, { data: segmentRows }, known] = await Promise.all([
    session
      .from("itinerary_items")
      .select(
        "id, name_zh, type, maps_url, place_id, address, coord_lat, coord_lng, coord_fetched_at, suggested_stay_minutes, availability, area, reservation_requirement, note, source_url, checked_at, filled_by, visit_of, visit_note, place_priority, min_stay_minutes, created_at",
      )
      .eq("trip_id", tripId)
      .in("lifecycle_status", PLACE_STATES)
      .in("verification_status", USABLE)
      .eq("candidate_role", "primary")
      .order("created_at")
      .limit(300),
    session.from("bookings").select("id, kind, title, starts_at, ends_at, timezone, location, note, item_id, buffer_minutes").eq("trip_id", tripId).order("starts_at").limit(300),
    session.from("checklists").select("id, kind, title, created_at").eq("trip_id", tripId).order("created_at").limit(30),
    session.from("checklist_items").select("id, list_id, text, checked, created_at").eq("trip_id", tripId).order("created_at").limit(2000),
    session.from("travel_legs").select("from_item_id, to_item_id, mode, minutes").eq("trip_id", tripId).limit(500),
    session.from("mobility_segments").select("from_item_id, to_item_id, estimates").eq("trip_id", tripId).limit(500),
    resolveKnownValues(access.knownSensitiveValues, async () => (await new SupabaseSensitiveFields(session).listForTrip(tripId)).map((s) => s.value), tripId),
  ]);

  const scrub = makeScrub(known);
  const scrubOrNull = (text: unknown) => (typeof text === "string" && text !== "" ? scrub(text) : null);

  const fresh = (fetched: unknown) => typeof fetched === "string" && Date.now() - Date.parse(fetched) <= COORD_DAYS * 86_400_000;
  const placeRows = (rows ?? []).filter((r) => r.visit_of === null);
  const places: StatePlace[] = placeRows.map((r) => {
    const availability = availabilitySlot.array().safeParse(r.availability);
    return {
      id: String(r.id),
      name: scrub(String(r.name_zh)).slice(0, 80),
      type: r.type as StatePlace["type"],
      mapsUrl: (r.maps_url as string | null) ?? null,
      placeId: (r.place_id as string | null) ?? null,
      stayMinutes: Number(r.suggested_stay_minutes),
      availability: availability.success ? availability.data : [],
      area: scrubOrNull(r.area),
      reservation: r.reservation_requirement as StatePlace["reservation"],
      note: scrubOrNull(r.note),
      sourceUrl: (r.source_url as string | null) ?? null,
      checkedAt: (r.checked_at as string | null) ?? null,
      filledBy: r.filled_by === "ai" ? "ai" : "user",
      address: scrubOrNull(r.address)?.slice(0, 200) ?? null,
      coords: r.coord_lat !== null && r.coord_lng !== null && fresh(r.coord_fetched_at) ? { lat: Number(r.coord_lat), lng: Number(r.coord_lng) } : null,
      visitNote: scrubOrNull(r.visit_note)?.slice(0, 80) ?? null,
      priority: r.place_priority === "required" || r.place_priority === "optional" ? r.place_priority : "preferred",
      minStayMinutes: typeof r.min_stay_minutes === "number" ? r.min_stay_minutes : null,
    };
  });
  const placeIds = new Set(places.map((p) => p.id));
  const visits: StateVisit[] = (rows ?? [])
    .filter((r) => r.visit_of !== null && placeIds.has(String(r.visit_of)))
    .map((r) => ({ id: String(r.id), place: String(r.visit_of), note: scrubOrNull(r.visit_note)?.slice(0, 80) ?? null, stayMinutes: Number(r.suggested_stay_minutes) }));
  const exported = new Set([...placeIds, ...visits.map((v) => v.id)]);

  const legs = new Map<string, number>();
  const modes = new Map<string, string>();
  // 交通的來源：成員輸入（travel_legs）或 AI 估算（mobility_segments）；都沒有時為預設
  const sources = new Map<string, LegSource>();
  for (const l of legRows ?? []) {
    legs.set(`${String(l.from_item_id)}>${String(l.to_item_id)}`, legGapMinutes({ source: "user", minutes: Number(l.minutes) }));
    sources.set(`${String(l.from_item_id)}>${String(l.to_item_id)}`, "user");
    if (typeof l.mode === "string") modes.set(`${String(l.from_item_id)}>${String(l.to_item_id)}`, l.mode);
  }
  for (const s of segmentRows ?? []) {
    const estimates = storedMobilityEstimate.array().safeParse(s.estimates);
    const best = estimates.success ? estimates.data[0] : undefined;
    const key = `${String(s.from_item_id)}>${String(s.to_item_id)}`;
    if (best && !legs.has(key)) {
      legs.set(key, best.total_minutes);
      modes.set(key, best.mode);
      sources.set(key, "estimate");
    }
  }

  const baseline: TripBaselineData = parsedBaseline.data;
  const state: FileState = {
    trip: {
      id: String(trip.id),
      name: scrub(String(trip.name)).slice(0, 120),
      destination: scrubOrNull(trip.destination)?.slice(0, 120) ?? null,
      timezone: String(trip.timezone),
      status: edit.tripStatus,
      revision: typeof trip.revision === "number" ? trip.revision : 1,
    },
    baseline,
    places,
    visits,
    days: edit.days.map((d) => ({ date: d.date, status: d.status, placements: d.placements.filter((p) => exported.has(p.itemId)) })),
    bookings: (bookingRows ?? []).map((b) => ({
      id: String(b.id),
      kind: b.kind as FileState["bookings"][number]["kind"],
      title: scrub(String(b.title)).slice(0, 80),
      starts_at: String(b.starts_at),
      ends_at: b.ends_at ? String(b.ends_at) : null,
      timezone: String(b.timezone),
      location: scrubOrNull(b.location)?.slice(0, 200) ?? null,
      note: scrubOrNull(b.note)?.slice(0, 500) ?? null,
      item_id: b.item_id ? String(b.item_id) : null,
      buffer_minutes: typeof b.buffer_minutes === "number" ? b.buffer_minutes : null,
    })),
    checklists: (listRows ?? []).map((c) => ({
      id: String(c.id),
      kind: c.kind === "packing" ? "packing" : "todo",
      title: scrub(String(c.title)).slice(0, 40),
      items: (listItemRows ?? [])
        .filter((i) => String(i.list_id) === String(c.id))
        .map((i) => ({ id: String(i.id), text: scrub(String(i.text)).slice(0, 120), checked: i.checked === true })),
    })),
    gap: (from, to) => legs.get(`${from}>${to}`) ?? legs.get(`${to}>${from}`) ?? DEFAULT_TRAVEL_MINUTES,
    legMode: (from, to) => modes.get(`${from}>${to}`) ?? modes.get(`${to}>${from}`) ?? null,
    legSource: (from, to) => sources.get(`${from}>${to}`) ?? sources.get(`${to}>${from}`) ?? null,
  };
  const role = member.role === "owner" ? "owner" : member.role === "companion" ? "companion" : "viewer";
  return { state, edit, shortTripId: String(trip.id).replace(/-/g, "").slice(0, 8), role };
}
