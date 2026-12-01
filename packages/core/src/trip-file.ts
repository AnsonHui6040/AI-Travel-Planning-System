import {
  WEEKDAY_KEYS,
  mapsUrlForPlaceId,
  placeIdFromMapsUrl,
  type ChangeOperation,
  type FileFixedActivity,
  type FileLodging,
  type FileOpeningHours,
  type FilePlace,
  type FileVisit,
  type Row,
  type TripBaselineData,
  type TripFileBooking,
  type TripFileData,
  type UserItemFields,
} from "@atps/schemas";
import { checkBaseline } from "./baseline";
import { bookingLocal, tripFlightSegments, withBookings, type BookingConstraint, type BookingKind } from "./bookings";
import { FIXED_ACTIVITY_BUFFER_MINUTES } from "./feasibility";
import type { Placement } from "./item-edit";
import { DEFAULT_TRAVEL_MINUTES } from "./schedule";
import { duplicateGroups, matchPlace, normalizeName, normalizeText, splitVisitNote, type Coords, type MatchCandidate } from "./place-match";
import { zonedTime, type DayStatus, type TripStatus } from "./states";

// 決策 0012：行程設定檔往返（純函式）。
// 1. exportTripFile：目前的行程 → 檔案內容（id 為資料庫編號的前 8 碼）
// 2. diffTripFile：以 id 比對檔案與目前的行程，列出新增、修改、刪除；格式以外的錯誤附上檔案位置（path），行程不變
// 3. planTripFileApply：只套用使用者勾選的項目，轉成既有的寫入路徑（項目編輯操作、預訂、清單、行程設定）
// 比較一律在「檔案的表示」上進行：未修改的檔案再匯入時差異為空。
// 決策 0013 A：地點與造訪分開。地點是 visit_of 為空的那一列，再訪是 visit_of 指向地點的另一列；
// 沒有 id 的地點、預訂、清單與項目依 place-match 與正規化後的內容比對已有紀錄（只有名稱相同時為「可能重複」，由使用者選擇），
// 同一份檔案重複匯入沒有差異。

type ItemType = Row<"itinerary_items">["type"];
type Reservation = Row<"itinerary_items">["reservation_requirement"];
type Slot = Row<"itinerary_items">["availability"][number];
type ChecklistKind = Row<"checklists">["kind"];
type PlacePriority = Row<"itinerary_items">["place_priority"];

export const AI_FILLED_STALE_DAYS = 14;
export const DEFAULT_DAY_START = "09:00";
export const NEW_PLACE_STAY_MINUTES = 60;

export interface StatePlace {
  id: string;
  name: string;
  type: ItemType;
  mapsUrl: string | null;
  placeId: string | null;
  stayMinutes: number;
  availability: Slot[];
  area: string | null;
  reservation: Reservation;
  note: string | null;
  sourceUrl: string | null;
  checkedAt: string | null;
  filledBy: "user" | "ai";
  // 決策 0013 A：地址、30 日內的座標（D28，只用於比對）、地點那一列這次造訪的說明
  address?: string | null;
  coords?: Coords | null;
  visitNote?: string | null;
  // 決策 0013 E：優先順序（預設 preferred）與最短停留
  priority?: PlacePriority;
  minStayMinutes?: number | null;
}

// 再訪：同一個地點的另一列（visit_of 指向地點）
export interface StateVisit {
  id: string;
  place: string;
  note: string | null;
  stayMinutes: number;
}

export interface StateBooking extends BookingConstraint {
  note: string | null;
}

export interface StateChecklist {
  id: string;
  kind: ChecklistKind;
  title: string;
  items: Array<{ id: string; text: string; checked: boolean }>;
}

export interface FileState {
  // revision：設定檔的修訂號（決策 0013 E）
  trip: { id: string; name: string; destination: string | null; timezone: string; status: TripStatus; revision?: number };
  baseline: TripBaselineData;
  places: StatePlace[];
  // 決策 0013 A：再訪（地點本身不在這裡）
  visits?: StateVisit[];
  // 每天畫面上的排程（依時間順序；只含 places 與 visits 中的項目）
  days: Array<{ date: string; status: DayStatus; placements: Placement[] }>;
  bookings: StateBooking[];
  checklists: StateChecklist[];
  // 兩個項目之間排程用的間隔（已含緩衝，legGapMinutes）；沒有資料時用預設
  gap: (from: string, to: string) => number;
  // 兩個項目之間的交通方式（成員輸入或 AI 估算）；沒有資料時為 null
  legMode?: (from: string, to: string) => string | null;
  // 兩個項目之間交通的來源：user（成員輸入）、estimate（AI 估算）；沒有資料（預設）時為 null
  legSource?: (from: string, to: string) => LegSource | null;
}

export type LegSource = "user" | "estimate";
// schedule 與驗證報告的交通來源：same_place 為同一地點（沒有交通資料時不加交通）
export type TravelSource = LegSource | "default" | "same_place";

// 決策 0013 C：錯誤代碼（驗證報告交給對話 AI 修改）
export type FileIssueCode =
  | "INVALID_FIELD"
  | "OTHER_TRIP"
  | "READONLY_CHANGED"
  | "UNKNOWN_ID"
  | "DUPLICATE_ID"
  | "UNKNOWN_PLACE_REF"
  | "REPEAT_VISIT_NOTE"
  | "DUPLICATE_PLACE"
  | "DUPLICATE_BOOKING"
  | "DUPLICATE_LIST"
  | "MISSING_DAY"
  | "DAY_OVERFLOW"
  | "FLIGHT_BUFFER"
  | "STALE_REVISION";

// 排不下時可以調整的地點（id 為地點的短 id，新地點為名稱）
export interface AdjustRef {
  id: string;
  name: string;
}

export interface OverflowAdjust {
  duplicates: AdjustRef[];
  optional: AdjustRef[];
  movable: AdjustRef[];
  trim: Array<AdjustRef & { minutes: number }>;
}

export interface FileIssue {
  path: Array<string | number>;
  message: string;
  code: FileIssueCode;
  // 決策 0013 C：App 計算的數字（驗證報告交給對話 AI）
  detail?: OverflowDetail & { date: string; name: string; ids: string[]; adjust: OverflowAdjust };
  // 可能重複：已有紀錄的短 id
  ids?: string[];
  name?: string;
  // 資料庫中已有的重複地點或清單：建議保留的短 id
  keep?: string;
  // 檔案屬於另一個行程：檔案與目前行程的名稱、id、日期與修訂號
  trips?: { file: TripRef; current: TripRef };
}

export interface TripRef {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  revision: number | null;
}

// ---------- id ----------

const compact = (uuid: string) => uuid.replace(/-/g, "").toLowerCase();

// 每一區各自不重複：預設 8 碼，前綴相同時加長
export function shortIds(ids: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of ids) {
    const full = compact(id);
    let length = 8;
    while (length < full.length && ids.some((other) => other !== id && compact(other).startsWith(full.slice(0, length)))) length += 1;
    out.set(id, full.slice(0, length));
  }
  return out;
}

function resolver(ids: readonly string[]) {
  return (short: string): string | null => {
    const hits = ids.filter((id) => compact(id).startsWith(short));
    return hits.length === 1 ? (hits[0] ?? null) : null;
  };
}

// ---------- 檔案的表示 ----------

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function openingHoursOf(slots: readonly Slot[]): FileOpeningHours[] {
  const weekly = new Map<string, number[]>();
  const dated: FileOpeningHours[] = [];
  for (const s of slots) {
    if (s.date !== undefined) {
      dated.push({ date: s.date, open: s.start, close: s.end });
      continue;
    }
    const days = s.weekday === undefined ? WEEKDAY_ORDER : [s.weekday];
    const key = `${s.start}-${s.end}`;
    weekly.set(key, [...(weekly.get(key) ?? []), ...days]);
  }
  const weeklyHours = [...weekly.entries()]
    .map(([key, days]) => {
      const unique = WEEKDAY_ORDER.filter((d) => days.includes(d));
      return { days: unique.map((d) => WEEKDAY_KEYS[d] as (typeof WEEKDAY_KEYS)[number]), open: key.slice(0, 5), close: key.slice(6) };
    })
    .sort((a, b) => WEEKDAY_ORDER.indexOf(WEEKDAY_KEYS.indexOf(a.days[0] ?? "sun")) - WEEKDAY_ORDER.indexOf(WEEKDAY_KEYS.indexOf(b.days[0] ?? "sun")) || a.open.localeCompare(b.open));
  return [...weeklyHours, ...dated.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.open.localeCompare(b.open))];
}

export function slotsOf(hours: readonly FileOpeningHours[]): Slot[] {
  return hours.flatMap((h): Slot[] =>
    h.date !== undefined
      ? [{ date: h.date, start: h.open, end: h.close }]
      : [...new Set(h.days ?? [])].map((d) => ({ weekday: WEEKDAY_KEYS.indexOf(d), start: h.open, end: h.close })),
  );
}

// 比較用：展開成「星期或日期 開始-結束」的集合
const hoursKey = (hours: readonly FileOpeningHours[]) =>
  [...new Set(slotsOf(hours).map((s) => `${s.date ?? `w${s.weekday}`} ${s.start}-${s.end}`))].sort().join(",");

const localStamp = (iso: string, timeZone: string) => {
  const l = bookingLocal(iso, timeZone);
  return `${l.date} ${l.time}`;
};
const stampToIso = (stamp: string, timeZone: string) => zonedTime(stamp.slice(0, 10), stamp.slice(11, 16), timeZone).toISOString();

// 每一列（地點或再訪）所屬的地點
export function rowPlaces(state: Pick<FileState, "places" | "visits">): Map<string, string> {
  const out = new Map<string, string>(state.places.map((p) => [p.id, p.id]));
  for (const v of state.visits ?? []) out.set(v.id, v.place);
  return out;
}

const rowNotes = (state: Pick<FileState, "places" | "visits">) =>
  new Map<string, string | null>([...state.places.map((p): [string, string | null] => [p.id, p.visitNote ?? null]), ...(state.visits ?? []).map((v): [string, string | null] => [v.id, v.note])]);

export function exportTripFile(state: FileState): TripFileData {
  const placeIds = shortIds(state.places.map((p) => p.id));
  const placeOfRow = rowPlaces(state);
  const noteOfRow = rowNotes(state);
  const bookingIds = shortIds(state.bookings.map((b) => b.id));
  const listIds = shortIds(state.checklists.map((c) => c.id));
  const itemIds = shortIds(state.checklists.flatMap((c) => c.items.map((i) => i.id)));
  const b = state.baseline;
  return {
    version: 1,
    ...(state.trip.revision !== undefined ? { revision: state.trip.revision } : {}),
    trip: {
      id: shortIds([state.trip.id]).get(state.trip.id) ?? "",
      name: state.trip.name,
      destination: state.trip.destination,
      start_date: b.start_date,
      end_date: b.end_date,
      timezone: state.trip.timezone,
    },
    lodgings: b.lodgings.map((l) => ({ name: l.name, area: l.area, check_in: l.check_in, check_out: l.check_out, check_in_time: l.check_in_time })),
    fixed_activities: b.fixed_activities.map((a) => ({ name: a.name, date: a.date, start: a.start, end: a.end, area: a.area })),
    bookings: state.bookings.map((bk) => ({
      id: bookingIds.get(bk.id) ?? "",
      kind: bk.kind,
      title: bk.title,
      start: localStamp(bk.starts_at, bk.timezone),
      end: bk.ends_at ? localStamp(bk.ends_at, bk.timezone) : null,
      timezone: bk.timezone,
      location: bk.location,
      note: bk.note,
      place: bk.item_id ? (placeIds.get(placeOfRow.get(bk.item_id) ?? bk.item_id) ?? null) : null,
      // 決策 0013 B：航班起飛前的緩衝（null 為預設 120 分鐘）
      ...(bk.kind === "flight" ? { buffer_minutes: bk.buffer_minutes ?? null } : {}),
    })),
    places: state.places.map((p) => exportPlace(p, placeIds.get(p.id) ?? "")),
    days: state.days.map((d) => ({
      date: d.date,
      start: d.placements[0]?.start ?? null,
      places: d.placements.flatMap((pl): Array<string | FileVisit> => {
        const short = placeIds.get(placeOfRow.get(pl.itemId) ?? "");
        if (!short) return [];
        const note = noteOfRow.get(pl.itemId) ?? null;
        return [note ? { place: short, note } : short];
      }),
    })),
    checklists: state.checklists.map((c) => ({
      id: listIds.get(c.id) ?? "",
      kind: c.kind,
      title: c.title,
      items: c.items.map((i) => ({ id: itemIds.get(i.id) ?? "", text: i.text, checked: i.checked })),
    })),
    schedule: exportSchedule(state, placeIds, placeOfRow, noteOfRow),
  };
}

// 決策 0013 D：App 計算的每日時間（唯讀）。對話 AI 以同一份數字規劃：開始、最晚結束（離開的航班為報到開始）、
// 每個地點的到達與離開、到下一站的交通分鐘（含緩衝）、方式與來源、固定活動與預訂的緩衝。
// revision 為計算時行程的修訂號：對話 AI 修改地點後 schedule 不再準確，以匯入的驗證報告為準
export type ScheduleEntry =
  | {
      place: string;
      name: string;
      note?: string;
      arrive: string;
      leave: string;
      travel_minutes: number | null;
      travel_mode: string | null;
      travel_source: TravelSource | null;
    }
  | { fixed: string; start: string; end: string; buffer_minutes: number; place?: string };

export interface ScheduleDay {
  date: string;
  start: string | null;
  latest_end: string;
  entries: ScheduleEntry[];
}

export interface TripSchedule {
  revision: number | null;
  days: ScheduleDay[];
}

// 兩列之間的交通：同一地點且沒有交通資料時為 0（不加預設交通）；與固定活動之間另加 15 分鐘緩衝，
// 固定活動關聯的地點（機場）與這一列是同一地點時為 0
export function legBetween(placeOf: (row: string) => string, gap: FileState["gap"], legSource: FileState["legSource"]) {
  const travel = (from: string, to: string): { minutes: number; source: TravelSource } => {
    const source = legSource?.(from, to) ?? null;
    if (source === null && placeOf(from) === placeOf(to)) return { minutes: 0, source: "same_place" };
    return { minutes: gap(from, to), source: source ?? "default" };
  };
  const fixed = (row: string, f: Pick<FixedSlot, "place">, direction: "before" | "after"): { minutes: number; source: TravelSource } => {
    if (!f.place) return { minutes: FIXED_GAP_MINUTES, source: "default" };
    if (placeOf(row) === f.place) return { minutes: 0, source: "same_place" };
    const t = direction === "before" ? travel(row, f.place) : travel(f.place, row);
    return { minutes: t.minutes + FIXED_ACTIVITY_BUFFER_MINUTES, source: t.source };
  };
  return { travel, fixed };
}

function exportSchedule(state: FileState, placeIds: Map<string, string>, placeOfRow: Map<string, string>, noteOfRow: Map<string, string | null>): TripSchedule {
  const flights = tripFlightSegments(state.baseline, state.bookings);
  const nameOf = new Map(state.places.map((p) => [p.id, p.name]));
  const placeOf = (row: string) => placeOfRow.get(row) ?? row;
  const leg = legBetween(placeOf, state.gap, state.legSource);
  const days = state.days.map((d): ScheduleDay => {
    const pinned = new Set(state.bookings.flatMap((b) => (b.kind !== "flight" && b.item_id && d.placements.some((p) => p.itemId === b.item_id) ? [b.item_id] : [])));
    const fixed = fixedOn(state.baseline, state.bookings, d.date, pinned, placeOf);
    type Slot = { kind: "place"; row: string; start: string; end: string } | { kind: "fixed"; slot: FixedSlot };
    const slots: Slot[] = [
      ...d.placements.map((p): Slot => ({ kind: "place", row: p.itemId, start: p.start, end: p.end })),
      ...fixed.map((f): Slot => ({ kind: "fixed", slot: f })),
    ].sort((a, b) => (a.kind === "place" ? a.start : a.slot.start).localeCompare(b.kind === "place" ? b.start : b.slot.start));
    const leaving = flights.find((f) => f.date === d.date && f.leaving);
    const entries = slots.map((slot, k): ScheduleEntry => {
      if (slot.kind === "fixed") {
        const flight = flights.find((f) => f.date === d.date && f.name === slot.slot.name && f.start === slot.slot.start);
        const place = slot.slot.place ? placeIds.get(slot.slot.place) : undefined;
        return {
          fixed: slot.slot.name,
          start: slot.slot.start,
          end: slot.slot.end,
          buffer_minutes: flight && slot.slot.name.includes("報到") ? flight.buffer : FIXED_ACTIVITY_BUFFER_MINUTES,
          ...(place ? { place } : {}),
        };
      }
      const next = slots[k + 1];
      const place = placeOf(slot.row);
      const note = noteOfRow.get(slot.row) ?? null;
      const t = !next ? null : next.kind === "fixed" ? leg.fixed(slot.row, next.slot, "before") : leg.travel(slot.row, next.row);
      return {
        place: placeIds.get(place) ?? "",
        name: nameOf.get(place) ?? "",
        ...(note ? { note } : {}),
        arrive: slot.start,
        leave: slot.end,
        travel_minutes: t?.minutes ?? null,
        travel_mode: next?.kind === "place" ? (state.legMode?.(slot.row, next.row) ?? null) : null,
        travel_source: t?.source ?? null,
      };
    });
    return { date: d.date, start: d.placements[0]?.start ?? null, latest_end: leaving?.start ?? "23:59", entries };
  });
  return { revision: state.trip.revision ?? null, days };
}

function exportPlace(p: StatePlace, id: string): FilePlace {
  return {
    id,
    name: p.name,
    type: p.type,
    maps_url: p.mapsUrl ?? (p.placeId ? mapsUrlForPlaceId(p.placeId) : null),
    place_id: p.placeId,
    address: p.address ?? null,
    stay_minutes: p.stayMinutes,
    opening_hours: openingHoursOf(p.availability),
    area: p.area,
    reservation: p.reservation,
    note: p.note,
    source: p.sourceUrl,
    checked: p.checkedAt,
    priority: p.priority ?? "preferred",
    min_stay_minutes: p.minStayMinutes ?? null,
  };
}

// ---------- 差異 ----------

export type DiffSection = "trip" | "places" | "days" | "bookings" | "checklists";
export type DiffAction = "add" | "change" | "remove";

export interface FieldDiff {
  field: string;
  before: string;
  after: string;
}

export interface DiffEntry {
  key: string;
  section: DiffSection;
  action: DiffAction;
  title: string;
  fields: FieldDiff[];
  // 地點：有來源或查詢日期（AI 填寫）
  aiFilled: { source: string | null; checked: string | null } | null;
  // 不能套用的原因（例如 Companion 修改行程設定）
  disabled: string | null;
  // 刪除預設不勾選，需要使用者明確勾選
  defaultSelected: boolean;
  path: Array<string | number>;
  // 決策 0013 A：可能重複（只有名稱相同）。candidates 為已有紀錄的 id 與名稱；choice 為使用者的選擇（已有紀錄的 id 或 add），沒有選擇時不能套用
  match: { candidates: Array<{ id: string; name: string }>; choice: string | null } | null;
  // 刪除資料庫中已有的重複地點或清單（預設勾選）：保留的那一筆
  duplicateOf?: { id: string; name: string } | null;
}

// warnings：可以套用但需要使用者或對話 AI 注意（較舊的修訂、可能重複）；revision：檔案與目前的修訂號。
// selected：這次計算用的勾選（確認時送回同一份）；blocking：以這份勾選計算時不能套用的問題（排不下、航班報到前放不下）
export type DiffResult =
  | {
      ok: true;
      entries: DiffEntry[];
      warnings: FileIssue[];
      revision: { file: number | null; current: number | null };
      selected: string[];
      blocking: FileIssue[];
    }
  | { ok: false; issues: FileIssue[] };

export const FIELD_LABELS: Record<string, string> = {
  name: "名稱",
  destination: "目的地",
  start_date: "開始日期",
  end_date: "結束日期",
  type: "類型",
  maps_url: "Google Maps",
  place_id: "place_id",
  address: "地址",
  stay_minutes: "停留（分鐘）",
  opening_hours: "營業時間",
  area: "地區",
  reservation: "預約",
  note: "備註",
  source: "來源",
  checked: "查詢日期",
  kind: "類型",
  title: "標題",
  start: "開始",
  end: "結束",
  timezone: "時區",
  location: "地點",
  place: "關聯地點",
  buffer_minutes: "報到緩衝（分鐘）",
  priority: "優先順序",
  min_stay_minutes: "最短停留（分鐘）",
  places: "地點順序",
  items: "項目",
  duplicate_of: "重複，保留",
};

const PRIORITY_LABELS: Record<string, string> = { required: "必去", preferred: "想去", optional: "可刪" };
const WEEKDAY_LABELS: Record<string, string> = { sun: "日", mon: "一", tue: "二", wed: "三", thu: "四", fri: "五", sat: "六" };
const VALUE_LABELS: Record<string, string> = {
  attraction: "景點",
  restaurant: "餐飲",
  shopping: "購物",
  photography: "攝影",
  activity: "活動",
  none: "不需要",
  recommended: "建議預約",
  required: "需要預約",
  flight: "航班",
  lodging: "住宿",
  ticket: "票券",
  transport: "交通",
  other: "其他",
  packing: "打包",
  todo: "待辦",
};

function show(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "（空）";
  if (field === "opening_hours") {
    const hours = value as FileOpeningHours[];
    if (hours.length === 0) return "（空）";
    return hours.map((h) => `${h.date ?? `週${(h.days ?? []).map((d) => WEEKDAY_LABELS[d]).join("")}`} ${h.open}–${h.close}`).join("；");
  }
  if (field === "priority" && typeof value === "string") return PRIORITY_LABELS[value] ?? value;
  if (typeof value === "string") return VALUE_LABELS[value] && ["type", "reservation", "kind"].includes(field) ? (VALUE_LABELS[value] ?? value) : value;
  return String(value);
}

const same = (field: string, a: unknown, b: unknown) => {
  if (field === "opening_hours") return hoursKey((a as FileOpeningHours[] | undefined) ?? []) === hoursKey((b as FileOpeningHours[] | undefined) ?? []);
  return (a ?? null) === (b ?? null);
};

// 檔案中有寫的欄位才比較（省略表示不變）
function fieldDiffs<T extends Record<string, unknown>>(current: T, incoming: Partial<T>, fields: readonly (keyof T & string)[]): FieldDiff[] {
  return fields.flatMap((f) => {
    if (incoming[f] === undefined || same(f, current[f], incoming[f])) return [];
    return [{ field: f, before: show(f, current[f]), after: show(f, incoming[f]) }];
  });
}

const PLACE_FIELDS = ["name", "type", "maps_url", "place_id", "address", "stay_minutes", "opening_hours", "area", "reservation", "note", "source", "checked", "priority", "min_stay_minutes"] as const;
const BOOKING_FIELDS = ["kind", "title", "start", "end", "timezone", "location", "note", "place", "buffer_minutes"] as const;

const datesBetween = (start: string, end: string): string[] => {
  const out: string[] = [];
  for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`) && out.length < 400; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const LAST_MINUTE = 23 * 60 + 59;

// 每日的一個參照：地點（已有的 existing:<id> 或檔案中新地點 new:<index>）與這次造訪的說明（undefined 為沒有寫）
interface DayRef {
  key: string;
  note: string | null | undefined;
  path: Array<string | number>;
}

// 檔案中清單的去向：已有的清單（byId：以 id 指定），或檔案中第 primary 筆新清單（同類型同標題的副本併入）
type ListTarget = { kind: "existing"; id: string; byId: boolean } | { kind: "new"; primary: number };

interface Resolved {
  exported: TripFileData;
  ids: { place: (s: string) => string | null; booking: (s: string) => string | null; list: (s: string) => string | null; item: (s: string) => string | null };
  short: { place: Map<string, string>; booking: Map<string, string>; list: Map<string, string> };
  // 檔案中每個地點對應的已有地點（以 id 指定或比對；新地點為 null）
  placeOf: Array<string | null>;
  // 沒有 id、與檔案中已有 id 的地點相同的副本：欄位不套用，每日的參照指向該地點
  copyOf: Array<string | null>;
  // 名稱結尾的括號說明（比對為已有地點時成為造訪的 note，不改名稱）
  defaultNote: Array<string | null>;
  // 只有名稱相同的地點：候選與使用者的選擇
  placeMatch: Map<number, { candidates: string[]; choice: string | null }>;
  bookingOf: Array<string | null>;
  bookingCopy: boolean[];
  bookingMatch: Map<number, { candidates: string[]; choice: string | null }>;
  listTarget: Array<ListTarget | null>;
  // 每個清單項目對應的已有項目；drop 為同一份檔案中重複的項目
  itemOf: Array<Array<string | null>>;
  itemDrop: boolean[][];
  dayRefs: Map<string, DayRef[]>;
  dayStart: Map<string, string | null | undefined>;
  range: { start: string; end: string };
  // 資料庫中已有的重複地點與清單（五日 YAML 報告修正）：檔案中沒有的那一筆 → 保留的那一筆；兩筆都在檔案中時為警告
  dupOf: Map<string, string>;
  dupListOf: Map<string, string>;
  dupWarnings: FileIssue[];
}

export interface MatchOptions {
  // 可能重複的選擇：key 為 place:new:<index> 或 booking:new:<index>，值為已有紀錄的 id（更新）或 add（新增）
  choices?: ReadonlyMap<string, string>;
  // 確認時：可能重複都要有選擇
  requireChoices?: boolean;
}

// 檔案中有寫的欄位都與已有地點相同（名稱、類型以外至少再一項）：重複匯入同一份檔案
function sameContent(current: StatePlace, p: FilePlace): boolean {
  const written = PLACE_FIELDS.filter((f) => p[f] !== undefined);
  if (written.length < 3 || p.name === undefined || p.type === undefined) return false;
  return fieldDiffs(exportPlace(current, "") as Record<string, unknown>, p as Record<string, unknown>, PLACE_FIELDS).length === 0;
}

const bookingTitleSame = (a: string, b: string) => {
  const x = normalizeText(a);
  const y = normalizeText(b);
  return x !== "" && y !== "" && (x === y || x.includes(y) || y.includes(x));
};

function resolve(state: FileState, file: TripFileData, ctx: { today: string } & MatchOptions): { ok: true; r: Resolved } | { ok: false; issues: FileIssue[] } {
  const issues: FileIssue[] = [];
  const issue = (path: Array<string | number>, message: string, code: FileIssueCode = "INVALID_FIELD") => issues.push({ path, message, code });
  const exported = exportTripFile(state);
  const ids = {
    place: resolver(state.places.map((p) => p.id)),
    booking: resolver(state.bookings.map((b) => b.id)),
    list: resolver(state.checklists.map((c) => c.id)),
    item: resolver(state.checklists.flatMap((c) => c.items.map((i) => i.id))),
  };
  const short = {
    place: shortIds(state.places.map((p) => p.id)),
    booking: shortIds(state.bookings.map((b) => b.id)),
    list: shortIds(state.checklists.map((c) => c.id)),
  };
  const choices = ctx.choices ?? new Map<string, string>();

  // 五日 YAML 報告修正：檔案屬於另一個行程時只報這一項（其他錯誤都是連帶的），附上兩個行程的名稱、id、日期與修訂號
  if (file.trip.id !== exported.trip.id) {
    const trips = {
      file: { id: file.trip.id, name: file.trip.name, start_date: file.trip.start_date, end_date: file.trip.end_date, revision: file.revision ?? null },
      current: { id: exported.trip.id, name: state.trip.name, start_date: state.baseline.start_date, end_date: state.baseline.end_date, revision: state.trip.revision ?? null },
    };
    const describe = (t: TripRef) => `「${t.name}」（${t.id}，${t.start_date} 至 ${t.end_date}${t.revision !== null ? `，第 ${t.revision} 版` : ""}）`;
    return {
      ok: false,
      issues: [
        {
          path: ["trip", "id"],
          code: "OTHER_TRIP",
          message: `這個檔案屬於另一個行程${describe(trips.file)}，目前的行程是${describe(trips.current)}：請到檔案所屬的行程匯入，或從這個行程重新匯出`,
          trips,
        },
      ],
    };
  }
  if (file.trip.timezone !== state.trip.timezone) issue(["trip", "timezone"], "時區不可修改", "READONLY_CHANGED");
  if (file.trip.end_date < file.trip.start_date) issue(["trip", "end_date"], "結束日期不可早於開始日期");
  else if (datesBetween(file.trip.start_date, file.trip.end_date).length > 60) issue(["trip", "end_date"], "行程最多 60 天");
  const range = { start: file.trip.start_date, end: file.trip.end_date };
  if ((range.start !== state.baseline.start_date || range.end !== state.baseline.end_date) && file.trip.end_date >= file.trip.start_date) {
    const before = new Set(checkBaseline(state.baseline).filter((i) => i.severity === "conflict").map((i) => i.message));
    const after = checkBaseline({ ...state.baseline, start_date: range.start, end_date: range.end }).filter((i) => i.severity === "conflict" && !before.has(i.message));
    if (after.length > 0) issue(["trip", "start_date"], `請先在 App 修改旅行基線：${after.map((i) => i.message).join("、")}`);
  }

  // 唯讀：住宿與固定活動
  const norm = (rows: readonly (FileLodging | FileFixedActivity)[]) =>
    JSON.stringify(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]): [string, unknown] => [k, v ?? null]).sort(([a], [b]) => a.localeCompare(b)))));
  if (file.lodgings !== undefined && norm(file.lodgings) !== norm(exported.lodgings ?? [])) issue(["lodgings"], "住宿是唯讀的，請在 App 的旅行基線修改", "READONLY_CHANGED");
  if (file.fixed_activities !== undefined && norm(file.fixed_activities) !== norm(exported.fixed_activities ?? [])) {
    issue(["fixed_activities"], "固定活動是唯讀的，請在 App 的旅行基線修改", "READONLY_CHANGED");
  }

  const mapIds = <T extends { id?: string | undefined }>(rows: readonly T[], section: string, find: (s: string) => string | null, sub: Array<string | number> = []) => {
    const seen = new Set<string>();
    return rows.map((row, i) => {
      if (row.id === undefined) return null;
      const id = find(row.id);
      if (!id) {
        issue([...sub, section, i, "id"], "找不到這個 id：已有的紀錄請保留匯出的 id，新的紀錄不要寫 id", "UNKNOWN_ID");
        return null;
      }
      if (seen.has(id)) issue([...sub, section, i, "id"], "id 重複", "DUPLICATE_ID");
      seen.add(id);
      return id;
    });
  };
  const placeOf = mapIds(file.places, "places", ids.place);
  const bookingOf = mapIds(file.bookings, "bookings", ids.booking);
  const listIds = mapIds(file.checklists, "checklists", ids.list);
  const itemOf = file.checklists.map((c, li) => mapIds(c.items, "items", ids.item, ["checklists", li]));

  // 沒有 id 的地點：依 place_id、連結、地址、座標與名稱比對已有地點（決策 0013 A）
  const copyOf: Array<string | null> = file.places.map(() => null);
  const defaultNote: Array<string | null> = file.places.map(() => null);
  const placeMatch = new Map<number, { candidates: string[]; choice: string | null }>();
  const claimed = new Set(placeOf.filter((id): id is string => id !== null));
  const candidates: MatchCandidate[] = state.places.map((p) => ({ id: p.id, name: p.name, address: p.address ?? null, mapsUrl: p.mapsUrl, placeId: p.placeId, coords: p.coords ?? null }));
  file.places.forEach((p, i) => {
    if (p.id !== undefined || p.name === undefined) return;
    const m = matchPlace(
      { name: p.name, address: p.address, mapsUrl: p.maps_url, placeId: p.place_id, sameContent: state.places.filter((c) => sameContent(c, p)).map((c) => c.id) },
      candidates,
    );
    let target: string | null = null;
    if (m.kind === "same") target = m.id;
    else if (m.kind === "maybe") {
      const raw = choices.get(`place:new:${i}`) ?? null;
      const chosen = raw && raw !== "add" ? ids.place(raw) : null;
      const choice = raw === "add" ? "add" : chosen && m.ids.includes(chosen) ? (short.place.get(chosen) ?? null) : null;
      placeMatch.set(i, { candidates: m.ids, choice });
      if (choice && choice !== "add") target = chosen;
      else if (!choice && ctx.requireChoices) issue(["places", i], `「${p.name}」可能與已有地點重複，請選擇更新或新增`, "DUPLICATE_PLACE");
    }
    if (!target) return;
    const split = splitVisitNote(p.name);
    const current = state.places.find((c) => c.id === target);
    if (split.note && current && normalizeName(current.name) === normalizeText(split.base) && normalizeText(current.name) !== normalizeText(p.name)) defaultNote[i] = split.note;
    if (claimed.has(target)) copyOf[i] = target;
    else {
      placeOf[i] = target;
      claimed.add(target);
    }
  });

  // 資料庫中已有的重複地點：檔案只保留其中一筆時，其他筆標為重複（刪除預設勾選，參照改指向保留的那一筆）；
  // 兩筆以上都在檔案中時以警告列出（未修改的匯出沒有差異）
  const dupOf = new Map<string, string>();
  const dupWarnings: FileIssue[] = [];
  const placeInFile = new Set([...placeOf, ...copyOf].filter((id): id is string => id !== null));
  for (const group of duplicateGroups(candidates)) {
    const kept = group.filter((id) => placeInFile.has(id));
    const keeper = kept[0];
    if (keeper === undefined) continue;
    for (const id of group) if (!placeInFile.has(id)) dupOf.set(id, keeper);
    if (kept.length > 1) {
      const name = state.places.find((p) => p.id === keeper)?.name ?? "";
      const shorts = kept.map((id) => short.place.get(id) ?? "");
      dupWarnings.push({ path: ["places"], code: "DUPLICATE_PLACE", message: `已有 ${kept.length} 筆相同的地點「${name}」（${shorts.join("、")}）`, ids: shorts, name, keep: shorts[0] ?? "" });
    }
  }

  // 新地點：名稱與類型必填；查詢日期不可晚於今天
  file.places.forEach((p, i) => {
    if (p.checked !== undefined && p.checked !== null && p.checked > ctx.today) issue(["places", i, "checked"], "查詢日期不可晚於今天");
    if (p.id !== undefined || placeOf[i] || copyOf[i]) return;
    if (p.name === undefined) issue(["places", i], "新地點要有 name");
    const pending = placeMatch.get(i);
    if (p.type === undefined && (!pending || pending.choice === "add")) issue(["places", i], "新地點要有 type");
  });
  file.places.forEach((p, i) => {
    const current = placeOf[i] ? state.places.find((s) => s.id === placeOf[i]) : undefined;
    const url = p.maps_url !== undefined ? p.maps_url : (current?.mapsUrl ?? null);
    const parsed = url ? placeIdFromMapsUrl(url) : null;
    if (p.place_id && parsed && parsed !== p.place_id) issue(["places", i, "place_id"], "place_id 與 maps_url 中的 place_id 不一致");
    // 決策 0013 E：最短停留不可大於停留
    const stay = p.stay_minutes ?? current?.stayMinutes ?? NEW_PLACE_STAY_MINUTES;
    const minStay = p.min_stay_minutes !== undefined ? p.min_stay_minutes : (current?.minStayMinutes ?? null);
    if (minStay !== null && minStay > stay) issue(["places", i, "min_stay_minutes"], `min_stay_minutes（${minStay}）不可大於 stay_minutes（${stay}）`);
  });

  // 預訂：沒有 id 時，類型與開始時間相同、標題相同或互相包含為同一筆；標題不同為可能重複
  const bookingCopy = file.bookings.map(() => false);
  const bookingMatch = new Map<number, { candidates: string[]; choice: string | null }>();
  const claimedBookings = new Set(bookingOf.filter((id): id is string => id !== null));
  const newBookings: Array<{ i: number; kind: string; at: number; title: string }> = [];
  file.bookings.forEach((bk, i) => {
    if (bk.id !== undefined || bk.kind === undefined || bk.start === undefined || bk.title === undefined) return;
    const at = Date.parse(stampToIso(bk.start, bk.timezone ?? state.trip.timezone));
    const sameStart = state.bookings.filter((b) => b.kind === bk.kind && Date.parse(b.starts_at) === at);
    const sameTitle = sameStart.filter((b) => bookingTitleSame(b.title, bk.title ?? ""));
    let target: string | null = null;
    if (sameTitle.length === 1) target = sameTitle[0]?.id ?? null;
    else if (sameStart.length > 0) {
      const ids2 = (sameTitle.length > 1 ? sameTitle : sameStart).map((b) => b.id);
      const raw = choices.get(`booking:new:${i}`) ?? null;
      const chosen = raw && raw !== "add" ? ids.booking(raw) : null;
      const choice = raw === "add" ? "add" : chosen && ids2.includes(chosen) ? (short.booking.get(chosen) ?? null) : null;
      bookingMatch.set(i, { candidates: ids2, choice });
      if (choice && choice !== "add") target = chosen;
      else if (!choice && ctx.requireChoices) issue(["bookings", i], `「${bk.title}」可能與已有預訂重複，請選擇更新或新增`, "DUPLICATE_BOOKING");
    } else if (newBookings.some((n) => n.kind === bk.kind && n.at === at && bookingTitleSame(n.title, bk.title ?? ""))) {
      bookingCopy[i] = true;
      return;
    }
    if (!target) {
      newBookings.push({ i, kind: bk.kind, at, title: bk.title });
      return;
    }
    if (claimedBookings.has(target)) bookingCopy[i] = true;
    else {
      bookingOf[i] = target;
      claimedBookings.add(target);
    }
  });

  // 預訂：新增時類型、標題、開始必填；結束不早於開始；關聯地點只能是已有地點
  file.bookings.forEach((bk, i) => {
    if (bk.id === undefined && !bookingOf[i] && !bookingCopy[i]) {
      for (const f of ["kind", "title", "start"] as const) if (bk[f] === undefined) issue(["bookings", i], `新預訂要有 ${f}`);
    }
    const current = bookingOf[i] ? exported.bookings[state.bookings.findIndex((s) => s.id === bookingOf[i])] : undefined;
    const start = bk.start ?? current?.start;
    const end = bk.end !== undefined ? bk.end : (current?.end ?? null);
    if (start && end && end < start) issue(["bookings", i, "end"], "結束不可早於開始");
    if (bk.place !== undefined && bk.place !== null && !ids.place(bk.place)) issue(["bookings", i, "place"], "place 只能填已有地點的 id", "UNKNOWN_PLACE_REF");
  });

  // 清單：沒有 id 時依類型與正規化後的標題比對；項目依正規化後的文字比對，同一份檔案的重複項目只保留一個
  const listTarget: Array<ListTarget | null> = listIds.map((id) => (id ? { kind: "existing", id, byId: true } : null));
  const claimedLists = new Set(listIds.filter((id): id is string => id !== null));
  file.checklists.forEach((c, i) => {
    if (c.id !== undefined) return;
    if (c.kind === undefined) issue(["checklists", i], "新清單要有 kind");
    if (c.title === undefined) issue(["checklists", i], "新清單要有 title");
    if (c.kind === undefined || c.title === undefined) return;
    const title = normalizeText(c.title);
    const existing = state.checklists.find((s) => s.kind === c.kind && normalizeText(s.title) === title);
    if (existing) {
      listTarget[i] = { kind: "existing", id: existing.id, byId: false };
      claimedLists.add(existing.id);
      return;
    }
    const earlier = file.checklists.findIndex((o, k) => k < i && o.id === undefined && o.kind === c.kind && o.title !== undefined && normalizeText(o.title) === title);
    listTarget[i] = { kind: "new", primary: earlier >= 0 ? earlier : i };
  });
  // 資料庫中已有的重複清單（類型與標題相同）：同地點的處理
  const dupListOf = new Map<string, string>();
  const listInFile = new Set(listTarget.flatMap((t) => (t?.kind === "existing" ? [t.id] : [])));
  const listGroups = new Map<string, string[]>();
  for (const c of state.checklists) {
    const key = `${c.kind}:${normalizeText(c.title)}`;
    listGroups.set(key, [...(listGroups.get(key) ?? []), c.id]);
  }
  for (const group of listGroups.values()) {
    if (group.length < 2) continue;
    const kept = group.filter((id) => listInFile.has(id));
    const keeper = kept[0];
    if (keeper === undefined) continue;
    for (const id of group) if (!listInFile.has(id)) dupListOf.set(id, keeper);
    if (kept.length > 1) {
      const name = state.checklists.find((c) => c.id === keeper)?.title ?? "";
      const shorts = kept.map((id) => short.list.get(id) ?? "");
      dupWarnings.push({ path: ["checklists"], code: "DUPLICATE_LIST", message: `已有 ${kept.length} 個相同的清單「${name}」（${shorts.join("、")}）`, ids: shorts, name, keep: shorts[0] ?? "" });
    }
  }
  file.checklists.forEach((c, i) => {
    if (c.id === undefined) return;
    const current = state.checklists.find((s) => s.id === listIds[i]);
    if (current && c.kind !== undefined && c.kind !== current.kind) issue(["checklists", i, "kind"], "已有的清單不可改類型");
  });
  const itemDrop = file.checklists.map((c) => c.items.map(() => false));
  const targetKey = (t: ListTarget | null) => (t ? (t.kind === "existing" ? `e:${t.id}` : `n:${t.primary}`) : null);
  const seenText = new Map<string, Set<string>>();
  const claimedItems = new Set(itemOf.flat().filter((id): id is string => id !== null));
  // 有 id 的項目先佔用文字，沒有 id 的項目再比對
  file.checklists.forEach((c, i) => {
    const key = targetKey(listTarget[i] ?? null);
    if (!key) return;
    c.items.forEach((it, j) => {
      if (itemOf[i]?.[j]) seenText.set(key, (seenText.get(key) ?? new Set()).add(normalizeText(it.text)));
    });
  });
  file.checklists.forEach((c, i) => {
    const target = listTarget[i] ?? null;
    const key = targetKey(target);
    if (!key) return;
    const current = target?.kind === "existing" ? state.checklists.find((s) => s.id === target.id) : undefined;
    const seen = seenText.get(key) ?? new Set<string>();
    seenText.set(key, seen);
    c.items.forEach((it, j) => {
      if (it.id !== undefined) return;
      const text = normalizeText(it.text);
      const hit = current?.items.find((x) => !claimedItems.has(x.id) && normalizeText(x.text) === text);
      const row = itemOf[i];
      if (hit && row) {
        row[j] = hit.id;
        claimedItems.add(hit.id);
        seen.add(text);
        return;
      }
      const drops = itemDrop[i];
      if (seen.has(text) && drops) drops[j] = true;
      seen.add(text);
    });
  });

  // 每日：涵蓋新的日期範圍、每天一次。地點以 id、名稱或 {place, note} 參照；同一個地點可以排在不同天（再訪），同一天排兩次以上要有 note
  const dates = file.trip.end_date >= file.trip.start_date ? datesBetween(range.start, range.end) : [];
  const dayRefs = new Map<string, DayRef[]>();
  const dayStart = new Map<string, string | null | undefined>();
  const inFile = new Set<string>([...placeOf, ...copyOf].filter((id): id is string => id !== null));
  const byName = new Map<string, number[]>();
  file.places.forEach((p, i) => {
    if (p.id === undefined && p.name !== undefined) byName.set(p.name, [...(byName.get(p.name) ?? []), i]);
  });
  const lookup = (ref: string, path: Array<string | number>): { key: string; note: string | null } | null => {
    const found = ids.place(ref);
    const existing = found && !inFile.has(found) ? (dupOf.get(found) ?? found) : found;
    if (existing) {
      if (!inFile.has(existing)) {
        issue(path, "這個地點已從 places 刪除", "UNKNOWN_PLACE_REF");
        return null;
      }
      return { key: `existing:${existing}`, note: null };
    }
    const hits = byName.get(ref) ?? [];
    const targets = [...new Set(hits.map((i) => placeOf[i] ?? copyOf[i] ?? `new:${i}`))];
    const first = hits[0];
    if (targets.length === 1 && first !== undefined) {
      const t = targets[0] ?? "";
      return { key: t.startsWith("new:") ? t : `existing:${t}`, note: defaultNote[first] ?? null };
    }
    if (targets.length > 1) {
      issue(path, `有多個新地點叫「${ref}」，請改名`, "DUPLICATE_PLACE");
      return null;
    }
    // 已有地點以名稱參照（檔案中有 id 的那一筆）
    const named = file.places.flatMap((p, i) => (p.id !== undefined && placeOf[i] && (p.name ?? state.places.find((s) => s.id === placeOf[i])?.name) === ref ? [placeOf[i] ?? ""] : []));
    if (named.length === 1) return { key: `existing:${named[0] ?? ""}`, note: null };
    issue(path, `找不到「${ref}」：已有地點用 id，新地點用與 places 相同的名稱`, "UNKNOWN_PLACE_REF");
    return null;
  };
  file.days.forEach((d, di) => {
    if (!dates.includes(d.date)) {
      issue(["days", di, "date"], "日期不在行程期間內");
      return;
    }
    if (dayRefs.has(d.date)) {
      issue(["days", di, "date"], "同一天重複");
      return;
    }
    dayStart.set(d.date, d.start);
    const refs: DayRef[] = [];
    const unnoted = new Map<string, number>();
    d.places.forEach((entry, pi) => {
      const path = ["days", di, "places", pi];
      const ref = typeof entry === "string" ? entry : entry.place;
      const found = lookup(ref, path);
      if (!found) return;
      const note = typeof entry === "string" ? (found.note ?? undefined) : entry.note !== undefined ? (entry.note ?? null) : (found.note ?? undefined);
      if (!note) {
        const count = (unnoted.get(found.key) ?? 0) + 1;
        unnoted.set(found.key, count);
        if (count > 1) issue(path, "同一天第二次以上的造訪要寫 note，例如 {place: \"id\", note: \"領取行李\"}", "REPEAT_VISIT_NOTE");
      }
      refs.push({ key: found.key, note, path });
    });
    dayRefs.set(d.date, refs);
  });
  const missing = dates.filter((d) => !dayRefs.has(d) && !file.days.some((x) => x.date === d));
  if (missing.length > 0) issue(["days"], `days 缺少 ${missing.join("、")}`, "MISSING_DAY");

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    r: { exported, ids, short, placeOf, copyOf, defaultNote, placeMatch, bookingOf, bookingCopy, bookingMatch, listTarget, itemOf, itemDrop, dayRefs, dayStart, range, dupOf, dupListOf, dupWarnings },
  };
}

// ---------- 每日的時間 ----------

// 固定活動（基線、預訂與航班報到）。leaving：離開的航班，報到之後當天不排任何地點
export interface FixedSlot {
  name: string;
  start: string;
  end: string;
  leaving?: boolean;
  // 航班關聯的地點（機場）：同一地點的造訪前後不加交通與緩衝，其他地點以到這個地點的交通計算
  place?: string;
}

interface DayInput {
  date: string;
  order: string[];
  start: string;
  // 目前這天的順序與時間（決定從哪一項開始重算）
  current: Placement[];
  stayOf: (itemId: string) => number;
  stayChanged: (itemId: string) => boolean;
  fixed: FixedSlot[];
  // 有關聯預訂的項目：時間由預訂決定，不移動
  pinned: Map<string, { start: string; end: string }>;
  gap: (from: string, to: string) => number;
  // 每一列所屬的地點（再訪指向地點）與交通的來源：同一地點且沒有交通資料時不加交通
  placeOf?: (row: string) => string;
  legSource?: FileState["legSource"];
}

// 排不下的地點：App 計算的到達、離開、與前一站的交通、超出的分鐘數與擋住它的固定活動（決策 0013 C 的驗證報告）
export interface OverflowDetail {
  itemId: string;
  reason: "flight" | "day_end";
  arrive: string;
  leave: string;
  travel: number;
  over: number;
  next: { name: string; start: string } | null;
  // 最晚離開時間（固定活動開始減交通與緩衝；當天結束為 23:59）、到固定活動的交通加緩衝與交通的來源
  latestLeave: string;
  fixedGap: number | null;
  fixedSource: TravelSource | null;
}

// 固定活動前後留下的交通與緩衝（與 checkDay 的 fixed_buffer 相同）
export const FIXED_GAP_MINUTES = DEFAULT_TRAVEL_MINUTES + FIXED_ACTIVITY_BUFFER_MINUTES;

const clockOf = (m: number) => (m >= 24 * 60 ? `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}` : toHhmm(m));

// 從第一個不同的位置開始依「開始時間＋停留＋交通」推算（交通為 legGapMinutes，含 withBuffer 的緩衝），之前的項目保留原本時間。
// 固定活動與預訂不移動：重疊或不足交通加 15 分鐘緩衝時排到其後；有關聯預訂的項目固定在預訂時間，後面的項目接在它之後。
// 決策 0013 B：離開的航班報到之後不排任何地點，排不下的地點列出，不往後推
export function dayPlacements(input: DayInput): { placements: Placement[]; overflow: string[]; details: OverflowDetail[] } {
  let first = input.order.findIndex((id, k) => input.current[k]?.itemId !== id || input.stayChanged(id));
  if (first < 0) first = input.order.length;
  if (input.order.length > 0 && input.current[0]?.start !== input.start) first = 0;
  const pinnedSlots = [...input.pinned.entries()].filter(([id]) => input.order.includes(id)).map(([id, p]) => ({ id, start: p.start, end: p.end }));
  const leg = legBetween(input.placeOf ?? ((row) => row), input.gap, input.legSource);
  const placements: Placement[] = [];
  const overflow: string[] = [];
  const details: OverflowDetail[] = [];
  let previous: Placement | null = null;
  input.order.forEach((itemId, k) => {
    const pin = input.pinned.get(itemId);
    const kept = k < first ? input.current[k] : undefined;
    let placement: Placement;
    if (pin) placement = { itemId, ...pin };
    else if (kept) placement = { itemId, start: kept.start, end: kept.end };
    else {
      const travel = previous ? leg.travel(previous.itemId, itemId).minutes : 0;
      let start = previous ? toMin(previous.end) + travel : toMin(input.start);
      const stay = input.stayOf(itemId);
      let blocked: FixedSlot | null = null;
      for (let changed = true; changed && !blocked; ) {
        changed = false;
        for (const f of input.fixed) {
          const before = leg.fixed(itemId, f, "before").minutes;
          const after = leg.fixed(itemId, f, "after").minutes;
          if (start < toMin(f.end) + after && start + stay + before > toMin(f.start)) {
            if (f.leaving || toMin(f.end) >= LAST_MINUTE) {
              blocked = f;
              break;
            }
            start = toMin(f.end) + after;
            changed = true;
          }
        }
        for (const p of pinnedSlots) {
          if (p.id === itemId) continue;
          if (start < toMin(p.end) && start + stay > toMin(p.start)) {
            start = toMin(p.end);
            changed = true;
          }
        }
      }
      if (blocked || start + stay > LAST_MINUTE) {
        const next = blocked ?? [...input.fixed].filter((f) => toMin(f.start) >= start).sort((a, b) => a.start.localeCompare(b.start))[0] ?? null;
        const gap = blocked ? leg.fixed(itemId, blocked, "before") : null;
        overflow.push(itemId);
        details.push({
          itemId,
          reason: blocked?.leaving ? "flight" : "day_end",
          arrive: clockOf(start),
          leave: clockOf(start + stay),
          travel,
          over: blocked && gap ? start + stay + gap.minutes - toMin(blocked.start) : start + stay - LAST_MINUTE,
          next: next ? { name: next.name, start: next.start } : null,
          latestLeave: blocked && gap ? toHhmm(Math.max(toMin(blocked.start) - gap.minutes, 0)) : toHhmm(LAST_MINUTE),
          fixedGap: gap?.minutes ?? null,
          fixedSource: gap?.source ?? null,
        });
        return;
      }
      placement = { itemId, start: toHhmm(start), end: toHhmm(start + stay) };
    }
    placements.push(placement);
    previous = placement;
  });
  return { placements: placements.sort((a, b) => a.start.localeCompare(b.start)), overflow, details };
}

// 有關聯預訂、且預訂在這一天的地點：時間由預訂決定（不移動）。沒有結束時間時以停留推算
export function pinnedByBookings(
  bookings: readonly BookingConstraint[],
  date: string,
  tripTimezone: string,
  order: readonly string[],
  stayOf: (itemId: string) => number,
): Map<string, { start: string; end: string }> {
  const pinned = new Map<string, { start: string; end: string }>();
  for (const b of bookings) {
    // 航班關聯的地點（機場）是另一次造訪，不固定在起飛時間
    if (!b.item_id || !order.includes(b.item_id) || b.kind === "lodging" || b.kind === "flight") continue;
    const s = bookingLocal(b.starts_at, tripTimezone);
    if (s.date !== date) continue;
    const e = b.ends_at ? bookingLocal(b.ends_at, tripTimezone) : null;
    const end = e && e.date === date ? e.time : null;
    const endMin = end ? toMin(end) : Math.min(toMin(s.time) + stayOf(b.item_id), LAST_MINUTE);
    pinned.set(b.item_id, { start: s.time, end: end ?? toHhmm(endMin) });
  }
  return pinned;
}

// 一天的固定活動（基線的固定活動、預訂與航班報到）。pinned：已由關聯地點代表的預訂（地點排在這一天）不重複列出；
// 航班報到與抵達附上關聯的地點（placeOf 把再訪換成地點）
export function fixedOn(
  baseline: TripBaselineData,
  bookings: readonly BookingConstraint[],
  date: string,
  pinned: ReadonlySet<string> = new Set(),
  placeOf: (row: string) => string = (row) => row,
): FixedSlot[] {
  const flights = tripFlightSegments(baseline, bookings).filter((f) => f.date === date);
  return withBookings(baseline, bookings, (itemId) => (pinned.has(itemId) ? date : null))
    .fixed_activities.filter((a) => a.date === date)
    .map((a) => {
      const flight = flights.find((f) => f.name === a.name && f.start === a.start);
      return {
        name: a.name,
        start: a.start,
        end: a.end ?? a.start,
        ...(flight?.leaving ? { leaving: true } : {}),
        ...(flight?.itemId ? { place: placeOf(flight.itemId) } : {}),
      };
    });
}

// ---------- 套用計畫（也用於差異畫面的每日時間） ----------

export interface ApplyPlan {
  settings: { name: string; destination: string | null; start: string; end: string } | null;
  operations: ChangeOperation[];
  // 項目操作影響的日期（決定直接寫入、Owner 套用或 Companion 提案）
  dates: string[];
  bookings: {
    insert: Array<{ ref: number; data: BookingWrite }>;
    update: Array<{ ref: number; id: string; data: Partial<BookingWrite> }>;
    remove: string[];
  };
  checklists: {
    insertLists: Array<{ ref: number; kind: ChecklistKind; title: string; items: Array<{ text: string; checked: boolean }> }>;
    updateLists: Array<{ id: string; title: string }>;
    removeLists: string[];
    insertItems: Array<{ listId: string; text: string; checked: boolean }>;
    updateItems: Array<{ id: string; text?: string; checked?: boolean }>;
    removeItems: string[];
  };
  // 每天重算後的時間（差異畫面顯示）；skipped：使用者取消勾選的日期（只顯示，不套用）
  days: Array<{ date: string; placements: Array<Placement & { name: string }>; skipped?: boolean }>;
}

export interface BookingWrite {
  kind: BookingKind;
  title: string;
  starts_at: string;
  ends_at: string | null;
  timezone: string;
  location: string | null;
  note: string | null;
  item_id: string | null;
  buffer_minutes?: number | null;
}

export type PlanResult = { ok: true; plan: ApplyPlan } | { ok: false; issues: FileIssue[] };

const placeFields = (p: FilePlace, url: string | null, placeId: string | null, filledBy: "user" | "ai"): Partial<UserItemFields> => ({
  ...(p.name !== undefined ? { name_zh: p.name } : {}),
  ...(p.type !== undefined ? { type: p.type } : {}),
  ...(p.address !== undefined ? { address: p.address } : {}),
  ...(p.stay_minutes !== undefined ? { suggested_stay_minutes: p.stay_minutes } : {}),
  ...(p.note !== undefined ? { note: p.note } : {}),
  ...(p.area !== undefined ? { area: p.area } : {}),
  ...(p.opening_hours !== undefined ? { availability: slotsOf(p.opening_hours) } : {}),
  ...(p.reservation !== undefined ? { reservation_requirement: p.reservation } : {}),
  ...(p.source !== undefined ? { source_url: p.source } : {}),
  ...(p.checked !== undefined ? { checked_at: p.checked } : {}),
  ...(p.priority !== undefined ? { place_priority: p.priority } : {}),
  ...(p.min_stay_minutes !== undefined ? { min_stay_minutes: p.min_stay_minutes } : {}),
  maps_url: url,
  place_id: placeId,
  filled_by: filledBy,
});

// 地點目前的完整欄位（新的再訪複製地點的資料）
const fullFields = (p: StatePlace): UserItemFields => ({
  name_zh: p.name,
  type: p.type,
  address: p.address ?? null,
  suggested_stay_minutes: p.stayMinutes,
  note: p.note,
  place_id: p.placeId,
  area: p.area,
  availability: p.availability,
  reservation_requirement: p.reservation,
  maps_url: p.mapsUrl,
  source_url: p.sourceUrl,
  checked_at: p.checkedAt,
  filled_by: p.filledBy,
  place_priority: p.priority ?? "preferred",
  min_stay_minutes: p.minStayMinutes ?? null,
});

const FIELD_KEYS: Record<string, keyof UserItemFields> = {
  name: "name_zh",
  type: "type",
  address: "address",
  stay_minutes: "suggested_stay_minutes",
  note: "note",
  area: "area",
  opening_hours: "availability",
  reservation: "reservation_requirement",
  source: "source_url",
  checked: "checked_at",
  maps_url: "maps_url",
  place_id: "place_id",
  priority: "place_priority",
  min_stay_minutes: "min_stay_minutes",
};

const nonNull = <T,>(v: T | null | undefined): v is T => v !== null && v !== undefined;

const withoutName = (p: FilePlace): FilePlace => {
  const copy = { ...p };
  delete copy.name;
  return copy;
};

type PlanOptions = { selected: ReadonlySet<string> | "all"; today: string; newId: () => string } & MatchOptions;

export function planTripFileApply(state: FileState, file: TripFileData, options: PlanOptions): PlanResult {
  const resolved = resolve(state, file, options);
  if (!resolved.ok) return resolved;
  const built = buildPlan(state, file, resolved.r, options);
  return built.issues.length > 0 ? { ok: false, issues: built.issues } : { ok: true, plan: built.plan };
}

// 套用計畫與以這份勾選計算時不能套用的問題（差異畫面與確認用同一份計算）
function buildPlan(state: FileState, file: TripFileData, r: Resolved, options: PlanOptions): { plan: ApplyPlan; issues: FileIssue[] } {
  const on = (key: string) => options.selected === "all" || options.selected.has(key);
  const issues: FileIssue[] = [];
  const placeShort = (id: string) => r.short.place.get(id) ?? "";
  const pKey = (i: number) => (r.placeMatch.has(i) || !r.placeOf[i] ? `place:new:${i}` : `place:${placeShort(r.placeOf[i] ?? "")}`);
  const placeOfRow = rowPlaces(state);
  const noteOfRow = rowNotes(state);
  const visits = state.visits ?? [];
  const visitsOf = (placeId: string) => visits.filter((v) => v.place === placeId);
  const visitIds = new Set(visits.map((v) => v.id));

  // 行程設定
  const t = file.trip;
  const settingsChanged =
    t.name !== state.trip.name ||
    (t.destination !== undefined && (t.destination ?? null) !== state.trip.destination) ||
    t.start_date !== state.baseline.start_date ||
    t.end_date !== state.baseline.end_date;
  const settings =
    settingsChanged && on("trip")
      ? { name: t.name, destination: t.destination !== undefined ? (t.destination ?? null) : state.trip.destination, start: t.start_date, end: t.end_date }
      : null;
  const range = settings ? { start: settings.start, end: settings.end } : { start: state.baseline.start_date, end: state.baseline.end_date };

  // 地點
  const kept = new Map<string, StatePlace>(state.places.map((p) => [p.id, p]));
  const inFile = new Set([...r.placeOf, ...r.copyOf].filter(nonNull));
  const removed = new Set<string>();
  for (const p of state.places) if (!inFile.has(p.id) && on(`place:${placeShort(p.id)}`)) removed.add(p.id);
  const removedRows = new Set<string>([...removed, ...[...removed].flatMap((id) => visitsOf(id).map((v) => v.id))]);
  const updates: Array<Extract<ChangeOperation, { op: "update_item" }>> = [];
  const stays = new Map<string, number>([...state.places.map((p): [string, number] => [p.id, p.stayMinutes]), ...visits.map((v): [string, number] => [v.id, v.stayMinutes])]);
  const placeStay = new Map<string, number>(state.places.map((p) => [p.id, p.stayMinutes]));
  const stayChangedPlaces = new Set<string>();
  const newIds = new Map<number, string>();
  const newFields = new Map<number, UserItemFields>();
  const newNames = new Map<string, string>();
  const effective = new Map<string, UserItemFields>(state.places.map((p) => [p.id, fullFields(p)]));
  file.places.forEach((original, i) => {
    if (r.copyOf[i]) return;
    const id = r.placeOf[i];
    const current = id ? kept.get(id) : undefined;
    // 比對為已有地點、名稱只差結尾的括號說明時：括號內容是這次造訪的說明，不改名稱
    const p: FilePlace = r.defaultNote[i] && current ? withoutName(original) : original;
    const url = p.maps_url !== undefined ? p.maps_url : (current?.mapsUrl ?? (current?.placeId ? mapsUrlForPlaceId(current.placeId) : null));
    const urlChanged = p.maps_url !== undefined && !same("maps_url", current ? exportPlace(current, "").maps_url : null, p.maps_url);
    const placeId = p.place_id !== undefined ? p.place_id : urlChanged || !current ? (url ? placeIdFromMapsUrl(url) : null) : current.placeId;
    const source = p.source !== undefined ? p.source : (current?.sourceUrl ?? null);
    const checked = p.checked !== undefined ? p.checked : (current?.checkedAt ?? null);
    const filledBy = source !== null || checked !== null ? "ai" : "user";
    if (!current) {
      if (!on(`place:new:${i}`)) return;
      const nid = options.newId();
      newIds.set(i, nid);
      const fields: UserItemFields = {
        name_zh: p.name ?? "",
        type: p.type ?? "attraction",
        address: p.address ?? null,
        suggested_stay_minutes: p.stay_minutes ?? NEW_PLACE_STAY_MINUTES,
        note: p.note ?? null,
        place_id: placeId,
        area: p.area ?? null,
        availability: slotsOf(p.opening_hours ?? []),
        reservation_requirement: p.reservation ?? "none",
        maps_url: url,
        source_url: source,
        checked_at: checked,
        filled_by: filledBy,
        place_priority: p.priority ?? "preferred",
        min_stay_minutes: p.min_stay_minutes ?? null,
      };
      newFields.set(i, fields);
      newNames.set(nid, fields.name_zh);
      effective.set(nid, fields);
      placeStay.set(nid, fields.suggested_stay_minutes);
      return;
    }
    if (!on(pKey(i))) return;
    const exportedCurrent = exportPlace(current, "");
    const diff = fieldDiffs(exportedCurrent as Record<string, unknown>, { ...p, ...(p.place_id === undefined && urlChanged ? { place_id: placeId } : {}) } as Record<string, unknown>, PLACE_FIELDS);
    const all = placeFields(p, url, placeId, filledBy);
    const fields: Partial<UserItemFields> = {};
    for (const d of diff) {
      const key = FIELD_KEYS[d.field];
      if (key) Object.assign(fields, { [key]: all[key] });
    }
    if (filledBy !== current.filledBy) fields.filled_by = filledBy;
    if (Object.keys(fields).length === 0) return;
    effective.set(current.id, { ...fullFields(current), ...fields });
    updates.push({ op: "update_item", itemId: current.id, fields });
    const stay = fields.suggested_stay_minutes;
    if (stay === undefined) return;
    placeStay.set(current.id, stay);
    stayChangedPlaces.add(current.id);
    stays.set(current.id, stay);
    // 停留是地點的欄位：每一次造訪都更新（各自重算結束時間）
    for (const v of visitsOf(current.id)) {
      stays.set(v.id, stay);
      if (v.stayMinutes !== stay) updates.push({ op: "update_item", itemId: v.id, fields: { suggested_stay_minutes: stay } });
    }
  });

  // 預訂（含檔案中的修改，用於每日的固定活動）
  const bookingPlan: ApplyPlan["bookings"] = { insert: [], update: [], remove: [] };
  const effectiveBookings: BookingConstraint[] = [];
  const bKey = (i: number) => (r.bookingMatch.has(i) || !r.bookingOf[i] ? `booking:new:${i}` : `booking:${r.short.booking.get(r.bookingOf[i] ?? "") ?? ""}`);
  for (const b of state.bookings) {
    if (!r.bookingOf.includes(b.id) && on(`booking:${r.short.booking.get(b.id) ?? ""}`)) bookingPlan.remove.push(b.id);
    else if (!r.bookingOf.includes(b.id)) effectiveBookings.push(b);
  }
  // 關聯地點：已關聯同一個地點的某次造訪時保留
  const itemFor = (ref: string | null, currentItem: string | null): string | null => {
    if (!ref) return null;
    const pid = r.ids.place(ref);
    if (!pid) return null;
    return currentItem && placeOfRow.get(currentItem) === pid ? currentItem : pid;
  };
  file.bookings.forEach((bk, i) => {
    if (r.bookingCopy[i]) return;
    const id = r.bookingOf[i];
    const current = id ? state.bookings.find((b) => b.id === id) : undefined;
    const exportedCurrent = current ? r.exported.bookings[state.bookings.indexOf(current)] : undefined;
    const tz = bk.timezone ?? current?.timezone ?? state.trip.timezone;
    const write = (b: TripFileBooking): BookingWrite => ({
      kind: (b.kind ?? current?.kind ?? "other") as BookingKind,
      title: b.title ?? current?.title ?? "",
      starts_at: b.start ? stampToIso(b.start, tz) : (current?.starts_at ?? ""),
      ends_at: b.end !== undefined ? (b.end ? stampToIso(b.end, tz) : null) : (current?.ends_at ?? null),
      timezone: tz,
      location: b.location !== undefined ? b.location : (current?.location ?? null),
      note: b.note !== undefined ? b.note : (current?.note ?? null),
      item_id: b.place !== undefined ? itemFor(b.place, current?.item_id ?? null) : (current?.item_id ?? null),
      ...((b.kind ?? current?.kind) === "flight" ? { buffer_minutes: b.buffer_minutes !== undefined ? b.buffer_minutes : (current?.buffer_minutes ?? null) } : {}),
    });
    if (!current || !exportedCurrent) {
      if (!on(`booking:new:${i}`)) return;
      const data = write(bk);
      bookingPlan.insert.push({ ref: i, data });
      effectiveBookings.push({ id: `new-${i}`, ...data });
      return;
    }
    const diff = fieldDiffs(exportedCurrent as Record<string, unknown>, bk as Record<string, unknown>, BOOKING_FIELDS);
    if (diff.length === 0 || !on(bKey(i))) {
      effectiveBookings.push(current);
      return;
    }
    const data = write(bk);
    const patch: Partial<BookingWrite> = {};
    const map: Record<string, Array<keyof BookingWrite>> = {
      kind: ["kind"],
      title: ["title"],
      start: ["starts_at"],
      end: ["ends_at"],
      timezone: ["timezone", "starts_at", "ends_at"],
      location: ["location"],
      note: ["note"],
      place: ["item_id"],
      buffer_minutes: ["buffer_minutes"],
    };
    for (const d of diff) for (const k of map[d.field] ?? []) Object.assign(patch, { [k]: data[k] });
    bookingPlan.update.push({ ref: i, id: current.id, data: patch });
    effectiveBookings.push({ ...current, ...data });
  });

  // 刪除的重複地點（或它的再訪）被預訂關聯時，改指向保留的那一筆
  const keeperOf = (row: string | null): string | null => {
    if (!row) return null;
    const place = placeOfRow.get(row) ?? row;
    const keeper = removed.has(place) ? (r.dupOf.get(place) ?? null) : null;
    return keeper && !removed.has(keeper) ? keeper : null;
  };
  for (const ins of bookingPlan.insert) {
    const keeper = keeperOf(ins.data.item_id);
    if (keeper) ins.data.item_id = keeper;
  }
  effectiveBookings.forEach((b, k) => {
    const keeper = keeperOf(b.item_id);
    if (!keeper || b.id.startsWith("new-")) return;
    effectiveBookings[k] = { ...b, item_id: keeper };
    const update = bookingPlan.update.find((u) => u.id === b.id);
    if (update) update.data.item_id = keeper;
    else bookingPlan.update.push({ ref: r.bookingOf.indexOf(b.id), id: b.id, data: { item_id: keeper } });
  });

  // 造訪：每個地點在檔案中的出現依序對應已有的造訪（同一天、說明相同、地點那一列優先，同分取較早的時段），
  // 其餘建立新的再訪；沒有對應的再訪在重算該天時刪除，地點那一列移回候選清單（決策 0013 A）
  const currentSlot = new Map<string, { date: string; start: string; end: string }>();
  for (const d of state.days) for (const p of d.placements) currentSlot.set(p.itemId, { date: d.date, start: p.start, end: p.end });
  interface Occurrence {
    date: string;
    place: string;
    note: string | null | undefined;
    isNew: boolean;
    row: string;
  }
  const occurrences: Occurrence[] = [];
  for (const [date, refs] of [...r.dayRefs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (date < range.start || date > range.end) continue;
    for (const ref of refs) {
      const isNew = ref.key.startsWith("new:");
      const place = isNew ? (newIds.get(Number(ref.key.slice(4))) ?? null) : ref.key.slice(9);
      if (!place || removed.has(place)) continue;
      occurrences.push({ date, place, note: ref.note, isNew, row: "" });
    }
  }
  const newVisits = new Map<string, { place: string; note: string | null }>();
  const noteUpdates = new Map<string, string | null>();
  const newPlaceNote = new Map<string, string | null>();
  const byPlace = new Map<string, Occurrence[]>();
  for (const o of occurrences) byPlace.set(o.place, [...(byPlace.get(o.place) ?? []), o]);
  for (const [place, list] of byPlace) {
    if (list[0]?.isNew) {
      list.forEach((o, k) => {
        if (k === 0) {
          o.row = place;
          newPlaceNote.set(place, o.note ?? null);
          return;
        }
        o.row = options.newId();
        newVisits.set(o.row, { place, note: o.note ?? null });
      });
      continue;
    }
    const rows = [place, ...visitsOf(place).map((v) => v.id)];
    const free = new Set(rows);
    for (const o of list) {
      let best: string | null = null;
      let bestScore = -1;
      for (const row of rows) {
        if (!free.has(row)) continue;
        const score = (currentSlot.get(row)?.date === o.date ? 4 : 0) + (o.note && noteOfRow.get(row) === o.note ? 2 : 0) + (row === place ? 1 : 0);
        const earlier = best !== null && (currentSlot.get(row)?.start ?? "99") < (currentSlot.get(best)?.start ?? "99");
        if (score > bestScore || (score === bestScore && earlier)) {
          best = row;
          bestScore = score;
        }
      }
      if (best) {
        free.delete(best);
        o.row = best;
        if (o.note !== undefined && (o.note ?? null) !== (noteOfRow.get(best) ?? null) && on(`day:${o.date}`)) noteUpdates.set(best, o.note ?? null);
      } else {
        o.row = options.newId();
        newVisits.set(o.row, { place, note: o.note ?? null });
      }
    }
  }
  const placeOf = (row: string) => placeOfRow.get(row) ?? newVisits.get(row)?.place ?? row;
  const noteAfter = (row: string): string | null =>
    noteUpdates.has(row) ? (noteUpdates.get(row) ?? null) : (newVisits.get(row)?.note ?? newPlaceNote.get(row) ?? noteOfRow.get(row) ?? null);

  // 每日
  const finalSlot = new Map<string, { date: string; start: string; end: string } | null>(currentSlot);
  const nameOf = (row: string) => {
    const place = placeOf(row);
    const base = kept.get(place)?.name ?? newNames.get(place) ?? "";
    const note = noteAfter(row);
    return note ? `${base}（${note}）` : base;
  };
  const stayOf = (row: string) => stays.get(row) ?? placeStay.get(placeOf(row)) ?? NEW_PLACE_STAY_MINUTES;
  // 決策 0013 C、E：排不下時可以調整的地點。依序：重複的造訪 → optional → 可移動（preferred）→ 縮短到最短停留；
  // required、有關聯預訂（固定時間）的地點不刪不移
  const refOf = (row: string): AdjustRef => {
    const place = placeOf(row);
    const short = r.short.place.get(place);
    const name = kept.get(place)?.name ?? newNames.get(place) ?? "";
    return { id: short ?? name, name };
  };
  const priorityOf = (row: string): PlacePriority => effective.get(placeOf(row))?.place_priority ?? "preferred";
  const minStayOf = (row: string): number | null => effective.get(placeOf(row))?.min_stay_minutes ?? null;
  const adjustable = (order: readonly string[], pinnedRows: ReadonlyMap<string, unknown>): OverflowAdjust => {
    const out: OverflowAdjust = { duplicates: [], optional: [], movable: [], trim: [] };
    const seen = new Set<string>();
    for (const row of order) {
      const place = placeOf(row);
      const repeat = seen.has(place);
      seen.add(place);
      if (pinnedRows.has(row)) continue;
      const ref = refOf(row);
      if (repeat) out.duplicates.push(ref);
      else if (priorityOf(row) === "optional") out.optional.push(ref);
      else if (priorityOf(row) === "preferred") out.movable.push(ref);
      const min = minStayOf(row);
      if (min !== null && min < stayOf(row)) out.trim.push({ ...ref, minutes: min });
    }
    return out;
  };
  const stayChanged = (row: string) => stayChangedPlaces.has(placeOf(row));
  const dayPlans: ApplyPlan["days"] = [];
  const unscheduleCandidates = new Set<string>();
  const placedNow = new Set<string>();
  for (const [date] of r.dayRefs) {
    // 行程日期的變更沒有套用時，新的範圍以外的日期不處理
    if (date < range.start || date > range.end) continue;
    const current = state.days.find((d) => d.date === date)?.placements ?? [];
    const order = occurrences.filter((o) => o.date === date).map((o) => o.row);
    // 檔案中刪除、但使用者取消勾選刪除的地點：放回原本的位置
    current.forEach((p, k) => {
      if (!inFile.has(placeOf(p.itemId)) && !removedRows.has(p.itemId) && !order.includes(p.itemId)) order.splice(Math.min(k, order.length), 0, p.itemId);
    });
    const start = r.dayStart.get(date) ?? current[0]?.start ?? DEFAULT_DAY_START;
    const pinned = pinnedByBookings(effectiveBookings, date, state.trip.timezone, order, stayOf);
    const unchanged = order.length === current.length && order.every((id, k) => current[k]?.itemId === id) && !order.some(stayChanged) && (order.length === 0 || current[0]?.start === start);
    if (unchanged) continue;
    const fixed = fixedOn(state.baseline, effectiveBookings, date, new Set(pinned.keys()), placeOf);
    const computed = dayPlacements({ date, order, start, current, stayOf, stayChanged, fixed, pinned, gap: state.gap, placeOf, legSource: state.legSource });
    // 取消勾選的日期：差異畫面仍列出（不勾選），不套用、不檢查
    if (!on(`day:${date}`)) {
      dayPlans.push({ date, placements: computed.placements.map((p) => ({ ...p, name: nameOf(p.itemId) })), skipped: true });
      continue;
    }
    const di = file.days.findIndex((d) => d.date === date);
    // 決策 0013 B：排不下的地點列出（不往後推）：離開的航班報到前放不下為 FLIGHT_BUFFER，其他為 DAY_OVERFLOW
    for (const reason of ["flight", "day_end"] as const) {
      const over = computed.details.filter((d) => d.reason === reason);
      const firstOver = over[0];
      if (!firstOver) continue;
      const names = over.map((d) => nameOf(d.itemId)).join("、");
      const message =
        reason === "flight"
          ? `${date} 的 ${names} 無法在「${firstOver.next?.name ?? "航班"}」${firstOver.next?.start ?? ""} 之前結束（還要留 ${firstOver.fixedGap ?? FIXED_GAP_MINUTES} 分鐘交通與緩衝，最晚 ${firstOver.latestLeave} 離開），請刪減地點、縮短停留或移到其他天`
          : `${date} 排不下：${names}（超過 23:59），請減少地點或提早出發`;
      issues.push({
        path: ["days", di, "places"],
        message,
        code: reason === "flight" ? "FLIGHT_BUFFER" : "DAY_OVERFLOW",
        detail: { date, ...firstOver, name: nameOf(firstOver.itemId), ids: [refOf(firstOver.itemId).id], adjust: adjustable(order, pinned) },
      });
    }
    for (const p of current) unscheduleCandidates.add(p.itemId);
    for (const p of computed.placements) {
      finalSlot.set(p.itemId, { date, start: p.start, end: p.end });
      placedNow.add(p.itemId);
    }
    dayPlans.push({ date, placements: computed.placements.map((p) => ({ ...p, name: nameOf(p.itemId) })) });
  }
  for (const id of unscheduleCandidates) if (!placedNow.has(id)) finalSlot.set(id, null);
  // 新的日期範圍以外的項目由行程設定移回候選清單
  for (const [id, slot] of finalSlot) if (slot && (slot.date < range.start || slot.date > range.end) && settings) finalSlot.set(id, null);

  const operations: ChangeOperation[] = [];
  // 刪除：先刪除再訪，再刪除地點；沒有排入任何一天的再訪也刪除
  for (const id of removed) {
    for (const v of visitsOf(id)) operations.push({ op: "remove_item", itemId: v.id });
    operations.push({ op: "remove_item", itemId: id });
  }
  const droppedVisits = new Set([...finalSlot].filter(([id, slot]) => slot === null && visitIds.has(id) && !removedRows.has(id)).map(([id]) => id));
  for (const id of droppedVisits) operations.push({ op: "remove_item", itemId: id });
  const gone = (id: string) => removedRows.has(id) || droppedVisits.has(id);
  // 新地點，之後是新的再訪（指向的地點須先存在）
  for (const [i, id] of newIds) {
    const slot = finalSlot.get(id) ?? null;
    const fields = newFields.get(i);
    const note = newPlaceNote.get(id) ?? null;
    if (fields) operations.push({ op: "add_item", itemId: id, item: note ? { ...fields, visit_note: note } : fields, date: slot?.date ?? null, start: slot?.start ?? null, end: slot?.end ?? null });
  }
  for (const [id, v] of newVisits) {
    const slot = finalSlot.get(id);
    const base = effective.get(v.place);
    if (!slot || !base) continue;
    operations.push({ op: "add_item", itemId: id, item: { ...base, visit_of: v.place, visit_note: v.note }, date: slot.date, start: slot.start, end: slot.end });
  }
  for (const u of updates) {
    if (gone(u.itemId)) continue;
    const note = noteUpdates.get(u.itemId);
    operations.push(noteUpdates.has(u.itemId) ? { ...u, fields: { ...u.fields, visit_note: note ?? null } } : u);
  }
  for (const [row, note] of noteUpdates) {
    if (gone(row) || updates.some((u) => u.itemId === row)) continue;
    operations.push({ op: "update_item", itemId: row, fields: { visit_note: note } });
  }
  const created = new Set<string>([...newIds.values(), ...newVisits.keys()]);
  for (const [id, slot] of finalSlot) {
    if (gone(id) || created.has(id)) continue;
    const before = currentSlot.get(id) ?? null;
    const unscheduledBySettings = settings && before && (before.date < range.start || before.date > range.end) && slot === null;
    if (unscheduledBySettings) continue;
    if (before?.date === slot?.date && before?.start === slot?.start && before?.end === slot?.end) continue;
    operations.push({ op: "schedule_item", itemId: id, date: slot?.date ?? null, start: slot?.start ?? null, end: slot?.end ?? null });
  }
  const dates = [
    ...new Set(
      operations.flatMap((op) => {
        const own = "itemId" in op ? [currentSlot.get(op.itemId)?.date] : [];
        const next = op.op === "schedule_item" || op.op === "add_item" ? [op.date] : [];
        return [...own, ...next].filter((d): d is string => typeof d === "string");
      }),
    ),
  ].sort();

  // 清單：已有的清單（以 id 指定或依類型與標題比對）與新清單（同類型同標題的副本併入）
  const lists: ApplyPlan["checklists"] = { insertLists: [], updateLists: [], removeLists: [], insertItems: [], updateItems: [], removeItems: [] };
  const entriesFor = (listId: string) =>
    file.checklists.flatMap((c, i) => {
      const target = r.listTarget[i];
      return target?.kind === "existing" && target.id === listId ? [{ c, i, byId: target.byId }] : [];
    });
  for (const current of state.checklists) {
    const entries = entriesFor(current.id);
    const key = `list:${r.short.list.get(current.id) ?? ""}`;
    if (entries.length === 0) {
      if (on(key)) lists.removeLists.push(current.id);
      continue;
    }
    if (!on(key)) continue;
    const byId = entries.find((e) => e.byId);
    if (byId && byId.c.title !== undefined && byId.c.title !== current.title) lists.updateLists.push({ id: current.id, title: byId.c.title });
    const keptItems = new Set(entries.flatMap((e) => (r.itemOf[e.i] ?? []).filter(nonNull)));
    for (const it of current.items) if (!keptItems.has(it.id)) lists.removeItems.push(it.id);
    for (const { c, i } of entries) {
      c.items.forEach((it, j) => {
        if (r.itemDrop[i]?.[j]) return;
        const itemId = r.itemOf[i]?.[j] ?? null;
        const old = itemId ? current.items.find((x) => x.id === itemId) : undefined;
        if (!old) {
          if (itemId) return;
          lists.insertItems.push({ listId: current.id, text: it.text, checked: it.checked ?? false });
          return;
        }
        // 依文字比對的項目（沒有 id）不改文字與勾選狀態
        if (it.id === undefined) return;
        const patch: { id: string; text?: string; checked?: boolean } = { id: old.id };
        if (it.text !== old.text) patch.text = it.text;
        if (it.checked !== undefined && it.checked !== old.checked) patch.checked = it.checked;
        if (patch.text !== undefined || patch.checked !== undefined) lists.updateItems.push(patch);
      });
    }
  }
  file.checklists.forEach((c, i) => {
    const target = r.listTarget[i];
    if (target?.kind !== "new" || target.primary !== i || !on(`list:new:${i}`)) return;
    const items = file.checklists.flatMap((o, k) => {
      const t2 = r.listTarget[k];
      return t2?.kind === "new" && t2.primary === i ? o.items.flatMap((it, j) => (r.itemDrop[k]?.[j] ? [] : [{ text: it.text, checked: it.checked ?? false }])) : [];
    });
    lists.insertLists.push({ ref: i, kind: c.kind ?? "todo", title: c.title ?? "", items });
  });

  return { plan: { settings, operations, dates, bookings: bookingPlan, checklists: lists, days: dayPlans }, issues };
}

// 差異：與套用計畫同一份計算。selected 為使用者的勾選（沒有時為預設：刪除不勾選、重複的刪除勾選）；
// known 為畫面上已列出的 key（新出現的項目用預設），沒有 known 時 selected 就是完整的勾選（確認時）。
// 每日的時間與 blocking 以這份勾選計算，確認時送回 selected 會得到同一份結果
export function diffTripFile(
  state: FileState,
  file: TripFileData,
  ctx: { today: string; role: "owner" | "companion"; selected?: ReadonlySet<string>; known?: ReadonlySet<string> } & MatchOptions,
): DiffResult {
  const resolved = resolve(state, file, ctx);
  if (!resolved.ok) return resolved;
  const r = resolved.r;
  const newIdFor = () => {
    let count = 0;
    return () => `00000000-0000-4000-8000-${String((count += 1)).padStart(12, "0")}`;
  };
  const matchOptions = ctx.choices ? { choices: ctx.choices } : {};
  // 全部勾選的計畫：決定要列出哪些項目
  const planned = { ok: true as const, plan: buildPlan(state, file, r, { selected: "all", today: ctx.today, newId: newIdFor(), ...matchOptions }).plan };
  const entries: DiffEntry[] = [];
  const entry = (e: Omit<DiffEntry, "aiFilled" | "disabled" | "defaultSelected" | "match"> & Partial<Pick<DiffEntry, "aiFilled" | "disabled" | "defaultSelected" | "match">>) =>
    entries.push({ aiFilled: null, disabled: null, defaultSelected: e.action !== "remove", match: null, ...e });
  const placeShort = (id: string) => r.short.place.get(id) ?? "";
  const matchOf = (m: { candidates: string[]; choice: string | null } | undefined, nameOf: (id: string) => string, shortOf: (id: string) => string) =>
    m ? { candidates: m.candidates.map((id) => ({ id: shortOf(id), name: nameOf(id) })), choice: m.choice } : null;
  const tripFields = fieldDiffs(
    { name: state.trip.name, destination: state.trip.destination, start_date: state.baseline.start_date, end_date: state.baseline.end_date },
    { name: file.trip.name, ...(file.trip.destination !== undefined ? { destination: file.trip.destination } : {}), start_date: file.trip.start_date, end_date: file.trip.end_date },
    ["name", "destination", "start_date", "end_date"],
  );
  if (tripFields.length > 0) {
    entry({ key: "trip", section: "trip", action: "change", title: "行程設定", fields: tripFields, path: ["trip"], disabled: ctx.role === "owner" ? null : "只有 Owner 可以修改行程設定" });
  }

  const ai = (p: { source?: string | null | undefined; checked?: string | null | undefined }, current?: StatePlace) => {
    const source = p.source !== undefined ? p.source : (current?.sourceUrl ?? null);
    const checked = p.checked !== undefined ? p.checked : (current?.checkedAt ?? null);
    return source !== null || checked !== null ? { source, checked } : null;
  };
  const placeName = (id: string) => state.places.find((p) => p.id === id)?.name ?? "";
  file.places.forEach((p, i) => {
    if (r.copyOf[i]) return;
    const id = r.placeOf[i];
    const current = id ? state.places.find((s) => s.id === id) : undefined;
    const match = matchOf(r.placeMatch.get(i), placeName, placeShort);
    if (!current) {
      const fields = PLACE_FIELDS.flatMap((f) => (p[f] === undefined || p[f] === null || (f === "opening_hours" && (p.opening_hours ?? []).length === 0) ? [] : [{ field: f, before: "", after: show(f, p[f]) }]));
      entry({ key: `place:new:${i}`, section: "places", action: "add", title: p.name ?? "", fields, path: ["places", i], aiFilled: ai(p), match });
      return;
    }
    const op = planned.plan.operations.find((o) => o.op === "update_item" && o.itemId === current.id && Object.keys(o.fields).some((k) => k !== "visit_note"));
    if (!op && !match) return;
    const shown: FilePlace = r.defaultNote[i] ? withoutName(p) : p;
    const fields = op ? fieldDiffs(exportPlace(current, "") as Record<string, unknown>, shown as Record<string, unknown>, PLACE_FIELDS) : [];
    entry({ key: match ? `place:new:${i}` : `place:${placeShort(current.id)}`, section: "places", action: "change", title: current.name, fields, path: ["places", i], aiFilled: ai(p, current), match });
  });
  state.places.forEach((p) => {
    if (r.placeOf.includes(p.id) || r.copyOf.includes(p.id)) return;
    const keeper = r.dupOf.get(p.id);
    const duplicateOf = keeper ? { id: placeShort(keeper), name: placeName(keeper) } : null;
    entry({
      key: `place:${placeShort(p.id)}`,
      section: "places",
      action: "remove",
      title: p.name,
      fields: duplicateOf ? [{ field: "duplicate_of", before: "", after: `${duplicateOf.name}（${duplicateOf.id}）` }] : [],
      path: ["places"],
      ...(duplicateOf ? { duplicateOf, defaultSelected: true } : {}),
    });
  });

  const placeOfRow = rowPlaces(state);
  const noteOfRow = rowNotes(state);
  const rowName = (id: string) => {
    const note = noteOfRow.get(id) ?? null;
    const base = placeName(placeOfRow.get(id) ?? id);
    return note ? `${base}（${note}）` : base;
  };
  const bookingName = (id: string) => state.bookings.find((b) => b.id === id)?.title ?? "";
  const bookingShort = (id: string) => r.short.booking.get(id) ?? "";
  file.bookings.forEach((bk, i) => {
    if (r.bookingCopy[i]) return;
    const id = r.bookingOf[i];
    const k = id ? state.bookings.findIndex((b) => b.id === id) : -1;
    const exportedCurrent = k >= 0 ? r.exported.bookings[k] : undefined;
    const match = matchOf(r.bookingMatch.get(i), bookingName, bookingShort);
    if (!exportedCurrent) {
      const fields = BOOKING_FIELDS.flatMap((f) => (bk[f] === undefined || bk[f] === null ? [] : [{ field: f, before: "", after: show(f, bk[f]) }]));
      entry({ key: `booking:new:${i}`, section: "bookings", action: "add", title: bk.title ?? "", fields, path: ["bookings", i], match });
      return;
    }
    const fields = fieldDiffs(exportedCurrent as Record<string, unknown>, bk as Record<string, unknown>, BOOKING_FIELDS);
    if (fields.length > 0 || match) entry({ key: match ? `booking:new:${i}` : `booking:${exportedCurrent.id}`, section: "bookings", action: "change", title: exportedCurrent.title ?? "", fields, path: ["bookings", i], match });
  });
  state.bookings.forEach((b) => {
    if (!r.bookingOf.includes(b.id)) entry({ key: `booking:${bookingShort(b.id)}`, section: "bookings", action: "remove", title: b.title, fields: [], path: ["bookings"] });
  });

  const plan = planned.plan.checklists;
  for (const current of state.checklists) {
    const key = `list:${r.short.list.get(current.id) ?? ""}`;
    const index = file.checklists.findIndex((_, i) => {
      const t = r.listTarget[i];
      return t?.kind === "existing" && t.id === current.id;
    });
    if (index < 0) {
      const keeper = r.dupListOf.get(current.id);
      const keeperTitle = state.checklists.find((c) => c.id === keeper)?.title ?? "";
      const duplicateOf = keeper ? { id: r.short.list.get(keeper) ?? "", name: keeperTitle } : null;
      entry({
        key,
        section: "checklists",
        action: "remove",
        title: current.title,
        fields: duplicateOf ? [{ field: "duplicate_of", before: "", after: `${duplicateOf.name}（${duplicateOf.id}）` }] : [],
        path: ["checklists"],
        ...(duplicateOf ? { duplicateOf, defaultSelected: true } : {}),
      });
      continue;
    }
    const itemIds = new Set(current.items.map((it) => it.id));
    const fields: FieldDiff[] = [];
    const renamed = plan.updateLists.find((u) => u.id === current.id);
    if (renamed) fields.push({ field: "title", before: current.title, after: renamed.title });
    const added = plan.insertItems.filter((it) => it.listId === current.id).map((it) => it.text);
    const removedItems = plan.removeItems.filter((x) => itemIds.has(x)).map((x) => current.items.find((it) => it.id === x)?.text ?? "");
    const changed = plan.updateItems.filter((u) => itemIds.has(u.id));
    if (added.length > 0) fields.push({ field: "items", before: "", after: `新增 ${added.join("、")}` });
    if (removedItems.length > 0) fields.push({ field: "items", before: removedItems.join("、"), after: "刪除" });
    for (const u of changed) {
      const old = current.items.find((it) => it.id === u.id);
      if (!old) continue;
      fields.push({
        field: "items",
        before: `${old.text}${old.checked ? "（已完成）" : ""}`,
        after: `${u.text ?? old.text}${(u.checked ?? old.checked) ? "（已完成）" : ""}`,
      });
    }
    if (fields.length > 0) entry({ key, section: "checklists", action: "change", title: current.title, fields, path: ["checklists", index] });
  }
  for (const l of plan.insertLists) {
    entry({ key: `list:new:${l.ref}`, section: "checklists", action: "add", title: l.title, fields: [{ field: "items", before: "", after: l.items.map((it) => it.text).join("、") || "（空）" }], path: ["checklists", l.ref] });
  }

  // 這次計算用的勾選：使用者的勾選（畫面上已列出的 key），其他用預設；每日預設勾選
  const exact = ctx.selected !== undefined && ctx.known === undefined;
  const chosen = (key: string, fallback: boolean) => (ctx.selected === undefined ? fallback : exact || ctx.known?.has(key) ? ctx.selected.has(key) : fallback);
  const selected = new Set(entries.filter((e) => e.disabled === null && chosen(e.key, e.defaultSelected)).map((e) => e.key));
  for (const date of r.dayRefs.keys()) if (chosen(`day:${date}`, true)) selected.add(`day:${date}`);
  const effective = buildPlan(state, file, r, { selected, today: ctx.today, newId: newIdFor(), ...matchOptions });
  const dayEntries: DiffEntry[] = effective.plan.days.map((d) => {
    const before = state.days.find((x) => x.date === d.date)?.placements ?? [];
    return {
      key: `day:${d.date}`,
      section: "days",
      action: "change",
      title: d.date,
      fields: [
        {
          field: "places",
          before: before.length > 0 ? before.map((p) => `${p.start} ${rowName(p.itemId)}`).join("、") : "（空）",
          after: d.placements.length > 0 ? d.placements.map((p) => `${p.start} ${p.name}`).join("、") : "（空）",
        },
      ],
      path: ["days", file.days.findIndex((x) => x.date === d.date)],
      aiFilled: null,
      disabled: null,
      defaultSelected: true,
      match: null,
    };
  });
  const firstNonPlace = entries.findIndex((e) => e.section !== "trip" && e.section !== "places");
  entries.splice(firstNonPlace < 0 ? entries.length : firstNonPlace, 0, ...dayEntries);
  const shown = new Set(entries.map((e) => e.key));

  // 決策 0013 E：較舊的修訂（或沒有修訂號的舊檔案）；決策 0013 A：尚未選擇的可能重複
  const warnings: FileIssue[] = [];
  const revision = { file: file.revision ?? null, current: state.trip.revision ?? null };
  if (revision.current !== null && (revision.file === null || revision.file < revision.current)) {
    warnings.push({
      path: ["revision"],
      code: "STALE_REVISION",
      message:
        revision.file === null
          ? `檔案沒有修訂號（較舊的檔案），目前是第 ${revision.current} 版：檔案中沒有的資料會列為刪除`
          : `檔案是第 ${revision.file} 版，目前是第 ${revision.current} 版：之後新增的資料會列為刪除`,
    });
  }
  for (const [i, m] of r.placeMatch) {
    if (m.choice !== null) continue;
    warnings.push({ path: ["places", i], code: "DUPLICATE_PLACE", message: `「${file.places[i]?.name ?? ""}」可能與已有地點重複`, ids: m.candidates.map(placeShort), name: file.places[i]?.name ?? "" });
  }
  for (const [i, m] of r.bookingMatch) {
    if (m.choice !== null) continue;
    warnings.push({ path: ["bookings", i], code: "DUPLICATE_BOOKING", message: `「${file.bookings[i]?.title ?? ""}」可能與已有預訂重複`, ids: m.candidates.map(bookingShort), name: file.bookings[i]?.title ?? "" });
  }
  warnings.push(...r.dupWarnings);
  return { ok: true, entries, warnings, revision, selected: [...selected].filter((k) => shown.has(k)), blocking: effective.issues };
}

// ---------- 驗證報告（決策 0013 C） ----------

// places.3.maps_url → places 第 4 筆 的 maps_url
export function fieldLabel(path: ReadonlyArray<string | number>): string | null {
  if (path.length === 0) return null;
  let out = "";
  for (const part of path) {
    if (typeof part === "number") out += ` 第 ${part + 1} 筆`;
    else out += out === "" ? part : out.endsWith("筆") ? ` 的 ${part}` : `.${part}`;
  }
  return out;
}

export type ReportCode = FileIssueCode | "INVALID_YAML";

export interface ReportEntry {
  code: ReportCode;
  message: string;
  line?: number;
  field?: string;
  date?: string;
  name?: string;
  ids?: string[];
  arrive?: string;
  leave?: string;
  travel_minutes?: number;
  over_minutes?: number;
  next_fixed?: string | null;
  adjustable_place_ids?: string[];
  // 五日 YAML 報告修正：最晚離開時間、到固定活動的交通加緩衝與交通的來源；行程不符時的兩個行程
  latest_leave?: string;
  fixed_gap_minutes?: number;
  travel_source?: TravelSource;
  file_trip?: TripRef;
  current_trip?: TripRef;
  suggested_action: string;
}

export interface ValidationReport {
  validation: {
    status: "passed" | "needs_review" | "failed";
    revision: { file: number | null; current: number | null };
    errors: ReportEntry[];
  };
}

const ACTIONS: Record<ReportCode, string> = {
  INVALID_YAML: "依 message 修正 YAML 語法（縮排、冒號、引號），只輸出 YAML 本身",
  INVALID_FIELD: "依 message 修正這個欄位的值或格式",
  OTHER_TRIP: "這份檔案屬於另一個行程（見 file_trip 與 current_trip）：請使用者到檔案所屬的行程匯入，或從目前的行程重新匯出再修改；不要修改 trip.id，也不要合併兩個行程的檔案",
  READONLY_CHANGED: "lodgings、fixed_activities 與時區是唯讀的：改回匯出時的內容",
  UNKNOWN_ID: "保留 App 匯出的 id，不要自己產生 id；新的紀錄不要寫 id",
  DUPLICATE_ID: "每個 id 只能出現一次：刪除重複的那一筆",
  UNKNOWN_PLACE_REF: "days 只能寫 places 中已有的 id，或新地點與 places 相同的 name",
  REPEAT_VISIT_NOTE: "同一天再去同一個地點時寫成 {place: \"id\", note: \"說明\"}",
  DUPLICATE_PLACE: "若是同一個地點：刪除這筆，days 改用已有地點的 id；若是不同分店：名稱加上分店名並填 maps_url",
  DUPLICATE_BOOKING: "若是同一筆預訂：刪除這筆，保留已有的 id；若是不同預訂：修改標題或時間",
  DUPLICATE_LIST: "保留第一個清單，刪除其他相同的清單（需要的項目先併入保留的清單）",
  MISSING_DAY: "days 要列出行程期間的每一天（沒有地點時 places 寫 []）",
  DAY_OVERFLOW: "",
  FLIGHT_BUFFER: "",
  STALE_REVISION: "請使用者從 App 重新匯出最新的檔案，再把這次的修改套用到新檔案",
};

function overflowAction(adjust: OverflowAdjust): string {
  const names = (refs: readonly AdjustRef[]) => refs.map((r) => r.name).join("、");
  const steps = [
    adjust.duplicates.length > 0 ? `刪除重複的造訪：${names(adjust.duplicates)}` : null,
    adjust.optional.length > 0 ? `刪除 optional 地點：${names(adjust.optional)}` : null,
    adjust.movable.length > 0 ? `把可移動的地點移到其他天：${names(adjust.movable)}` : null,
    adjust.trim.length > 0 ? `縮短停留：${adjust.trim.map((t) => `${t.name} 縮短到 ${t.minutes} 分鐘`).join("、")}` : null,
  ].filter((v): v is string => v !== null);
  const rule = "priority 為 required 的地點、固定活動與預訂不可刪除";
  if (steps.length === 0) return `這天沒有可以調整的地點：請把出發時間提早，或請使用者決定；${rule}`;
  return `依序調整到排得下為止：${steps.map((step, k) => `${k + 1} ${step}`).join("；")}。${rule}`;
}

// 差異（試算）與檔案錯誤 → 交給對話 AI 的報告。parseIssues 為 YAML 與欄位格式的錯誤（行號由 apps/web 提供）
export function validationReport(input: {
  issues: readonly FileIssue[];
  warnings: readonly FileIssue[];
  revision: { file: number | null; current: number | null };
  lineOf?: (path: ReadonlyArray<string | number>) => number | null;
  parseIssues?: ReadonlyArray<{ code: "INVALID_YAML" | "INVALID_FIELD"; line: number | null; field: string | null; message: string }>;
  state?: FileState;
  file?: TripFileData;
}): ValidationReport {
  const entries: ReportEntry[] = [];
  for (const p of input.parseIssues ?? []) {
    entries.push({ code: p.code, message: p.message, ...(p.line !== null ? { line: p.line } : {}), ...(p.field ? { field: p.field } : {}), suggested_action: ACTIONS[p.code] });
  }
  for (const issue of [...input.issues, ...input.warnings]) {
    const line = input.lineOf?.(issue.path) ?? null;
    const field = fieldLabel(issue.path);
    const base = { code: issue.code, ...(line !== null ? { line } : {}), ...(field && !issue.detail ? { field } : {}) };
    const d = issue.detail;
    if (d) {
      const adjust = [...d.adjust.duplicates, ...d.adjust.optional, ...d.adjust.movable, ...d.adjust.trim].map((a) => a.id);
      entries.push({
        ...base,
        date: d.date,
        name: d.name,
        ids: d.ids,
        arrive: d.arrive,
        leave: d.leave,
        travel_minutes: d.travel,
        over_minutes: d.over,
        next_fixed: d.next ? `${d.next.name} ${d.next.start}` : null,
        latest_leave: d.latestLeave,
        ...(d.fixedGap !== null ? { fixed_gap_minutes: d.fixedGap } : {}),
        ...(d.fixedSource !== null ? { travel_source: d.fixedSource } : {}),
        adjustable_place_ids: [...new Set(adjust)],
        suggested_action: overflowAction(d.adjust),
        message: issue.message,
      });
      continue;
    }
    const keep = issue.keep;
    const others = (issue.ids ?? []).filter((x) => x !== keep);
    const action =
      keep && issue.code === "DUPLICATE_PLACE"
        ? `資料庫中已有重複的地點：保留 ${keep}，從 places 刪除 ${others.join("、")}，days 中的 ${others.join("、")} 改寫成 ${keep}（同一天再去一次寫 {place: "${keep}", note: "說明"}）`
        : keep && issue.code === "DUPLICATE_LIST"
          ? `資料庫中已有重複的清單：保留 ${keep}，刪除 ${others.join("、")}（需要的項目先併入 ${keep}）`
          : issue.code === "DUPLICATE_PLACE" && issue.ids?.[0]
            ? `${ACTIONS.DUPLICATE_PLACE}（已有地點的 id：${issue.ids.join("、")}）`
            : ACTIONS[issue.code];
    entries.push({
      ...base,
      ...(issue.name !== undefined ? { name: issue.name } : {}),
      ...(issue.ids ? { ids: issue.ids } : {}),
      ...(issue.trips ? { file_trip: issue.trips.file, current_trip: issue.trips.current } : {}),
      message: issue.message,
      suggested_action: action,
    });
  }
  const failed = input.issues.length > 0 || (input.parseIssues ?? []).length > 0;
  return { validation: { status: failed ? "failed" : input.warnings.length > 0 ? "needs_review" : "passed", revision: input.revision, errors: entries } };
}

// ---------- AI 填寫的提醒 ----------

// 出發前（「現在」的規劃步驟）與 Morning Check：AI 填寫、查詢日期超過門檻（或沒有查詢日期）的地點
export function staleAiFilled<T extends { filledBy: "user" | "ai"; checkedAt: string | null }>(items: readonly T[], today: string, days = AI_FILLED_STALE_DAYS): T[] {
  const limit = new Date(`${today}T00:00:00Z`);
  limit.setUTCDate(limit.getUTCDate() - days);
  const cutoff = limit.toISOString().slice(0, 10);
  return items.filter((i) => i.filledBy === "ai" && (i.checkedAt === null || i.checkedAt < cutoff));
}
