import {
  WEEKDAY_KEYS,
  mapsUrlForPlaceId,
  placeIdFromMapsUrl,
  type ChangeOperation,
  type FileFixedActivity,
  type FileLodging,
  type FileOpeningHours,
  type FilePlace,
  type Row,
  type TripBaselineData,
  type TripFileBooking,
  type TripFileData,
  type UserItemFields,
} from "@atps/schemas";
import { checkBaseline } from "./baseline";
import { bookingLocal, withBookings, type BookingConstraint, type BookingKind } from "./bookings";
import type { Placement } from "./item-edit";
import { zonedTime, type DayStatus, type TripStatus } from "./states";

// 決策 0012：行程設定檔往返（純函式）。
// 1. exportTripFile：目前的行程 → 檔案內容（id 為資料庫編號的前 8 碼）
// 2. diffTripFile：以 id 比對檔案與目前的行程，列出新增、修改、刪除；格式以外的錯誤附上檔案位置（path），行程不變
// 3. planTripFileApply：只套用使用者勾選的項目，轉成既有的寫入路徑（項目編輯操作、預訂、清單、行程設定）
// 比較一律在「檔案的表示」上進行：未修改的檔案再匯入時差異為空。

type ItemType = Row<"itinerary_items">["type"];
type Reservation = Row<"itinerary_items">["reservation_requirement"];
type Slot = Row<"itinerary_items">["availability"][number];
type ChecklistKind = Row<"checklists">["kind"];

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
  trip: { id: string; name: string; destination: string | null; timezone: string; status: TripStatus };
  baseline: TripBaselineData;
  places: StatePlace[];
  // 每天畫面上的排程（依時間順序；只含 places 中的項目）
  days: Array<{ date: string; status: DayStatus; placements: Placement[] }>;
  bookings: StateBooking[];
  checklists: StateChecklist[];
  // 兩個項目之間排程用的間隔（已含緩衝，legGapMinutes）；沒有資料時用預設
  gap: (from: string, to: string) => number;
}

export interface FileIssue {
  path: Array<string | number>;
  message: string;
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

export function exportTripFile(state: FileState): TripFileData {
  const placeIds = shortIds(state.places.map((p) => p.id));
  const bookingIds = shortIds(state.bookings.map((b) => b.id));
  const listIds = shortIds(state.checklists.map((c) => c.id));
  const itemIds = shortIds(state.checklists.flatMap((c) => c.items.map((i) => i.id)));
  const b = state.baseline;
  return {
    version: 1,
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
      place: bk.item_id ? (placeIds.get(bk.item_id) ?? null) : null,
    })),
    places: state.places.map((p) => exportPlace(p, placeIds.get(p.id) ?? "")),
    days: state.days.map((d) => ({
      date: d.date,
      start: d.placements[0]?.start ?? null,
      places: d.placements.map((pl) => placeIds.get(pl.itemId) ?? "").filter((id) => id !== ""),
    })),
    checklists: state.checklists.map((c) => ({
      id: listIds.get(c.id) ?? "",
      kind: c.kind,
      title: c.title,
      items: c.items.map((i) => ({ id: itemIds.get(i.id) ?? "", text: i.text, checked: i.checked })),
    })),
  };
}

function exportPlace(p: StatePlace, id: string): FilePlace {
  return {
    id,
    name: p.name,
    type: p.type,
    maps_url: p.mapsUrl ?? (p.placeId ? mapsUrlForPlaceId(p.placeId) : null),
    place_id: p.placeId,
    stay_minutes: p.stayMinutes,
    opening_hours: openingHoursOf(p.availability),
    area: p.area,
    reservation: p.reservation,
    note: p.note,
    source: p.sourceUrl,
    checked: p.checkedAt,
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
}

export type DiffResult = { ok: true; entries: DiffEntry[] } | { ok: false; issues: FileIssue[] };

export const FIELD_LABELS: Record<string, string> = {
  name: "名稱",
  destination: "目的地",
  start_date: "開始日期",
  end_date: "結束日期",
  type: "類型",
  maps_url: "Google Maps",
  place_id: "place_id",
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
  places: "地點順序",
  items: "項目",
};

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

const PLACE_FIELDS = ["name", "type", "maps_url", "place_id", "stay_minutes", "opening_hours", "area", "reservation", "note", "source", "checked"] as const;
const BOOKING_FIELDS = ["kind", "title", "start", "end", "timezone", "location", "note", "place"] as const;

const datesBetween = (start: string, end: string): string[] => {
  const out: string[] = [];
  for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`) && out.length < 400; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const LAST_MINUTE = 23 * 60 + 59;

interface Resolved {
  exported: TripFileData;
  ids: { place: (s: string) => string | null; booking: (s: string) => string | null; list: (s: string) => string | null; item: (s: string) => string | null };
  // 檔案中每個地點對應的資料庫編號（新地點為 null）
  placeOf: Array<string | null>;
  bookingOf: Array<string | null>;
  listOf: Array<string | null>;
  itemOf: Array<Array<string | null>>;
  // 新地點的名稱 → 檔案中的位置
  newByName: Map<string, number[]>;
  // 每日：日期 → 依順序的參照（existing:<uuid> 或 new:<index>）
  dayRefs: Map<string, string[]>;
  dayStart: Map<string, string | null | undefined>;
  range: { start: string; end: string };
}

function resolve(state: FileState, file: TripFileData, ctx: { today: string }): { ok: true; r: Resolved } | { ok: false; issues: FileIssue[] } {
  const issues: FileIssue[] = [];
  const issue = (path: Array<string | number>, message: string) => issues.push({ path, message });
  const exported = exportTripFile(state);
  const ids = {
    place: resolver(state.places.map((p) => p.id)),
    booking: resolver(state.bookings.map((b) => b.id)),
    list: resolver(state.checklists.map((c) => c.id)),
    item: resolver(state.checklists.flatMap((c) => c.items.map((i) => i.id))),
  };

  if (file.trip.id !== exported.trip.id) issue(["trip", "id"], "這個檔案屬於另一個行程，請從這個行程重新匯出");
  if (file.trip.timezone !== state.trip.timezone) issue(["trip", "timezone"], "時區不可修改");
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
  if (file.lodgings !== undefined && norm(file.lodgings) !== norm(exported.lodgings ?? [])) issue(["lodgings"], "住宿是唯讀的，請在 App 的旅行基線修改");
  if (file.fixed_activities !== undefined && norm(file.fixed_activities) !== norm(exported.fixed_activities ?? [])) {
    issue(["fixed_activities"], "固定活動是唯讀的，請在 App 的旅行基線修改");
  }

  const mapIds = <T extends { id?: string | undefined }>(rows: readonly T[], section: string, find: (s: string) => string | null, sub: Array<string | number> = []) => {
    const seen = new Set<string>();
    return rows.map((row, i) => {
      if (row.id === undefined) return null;
      const id = find(row.id);
      if (!id) {
        issue([...sub, section, i, "id"], "找不到這個 id：已有的紀錄請保留匯出的 id，新的紀錄不要寫 id");
        return null;
      }
      if (seen.has(id)) issue([...sub, section, i, "id"], "id 重複");
      seen.add(id);
      return id;
    });
  };
  const placeOf = mapIds(file.places, "places", ids.place);
  const bookingOf = mapIds(file.bookings, "bookings", ids.booking);
  const listOf = mapIds(file.checklists, "checklists", ids.list);
  const itemOf = file.checklists.map((c, li) => mapIds(c.items, "items", ids.item, ["checklists", li]));

  // 新地點：名稱與類型必填；查詢日期不可晚於今天
  const newByName = new Map<string, number[]>();
  file.places.forEach((p, i) => {
    if (p.checked !== undefined && p.checked !== null && p.checked > ctx.today) issue(["places", i, "checked"], "查詢日期不可晚於今天");
    if (p.id !== undefined) return;
    if (p.name === undefined) issue(["places", i], "新地點要有 name");
    if (p.type === undefined) issue(["places", i], "新地點要有 type");
    if (p.name !== undefined) newByName.set(p.name, [...(newByName.get(p.name) ?? []), i]);
  });
  file.places.forEach((p, i) => {
    const current = placeOf[i] ? state.places.find((s) => s.id === placeOf[i]) : undefined;
    const url = p.maps_url !== undefined ? p.maps_url : (current?.mapsUrl ?? null);
    const parsed = url ? placeIdFromMapsUrl(url) : null;
    if (p.place_id && parsed && parsed !== p.place_id) issue(["places", i, "place_id"], "place_id 與 maps_url 中的 place_id 不一致");
  });

  // 預訂：新增時類型、標題、開始必填；結束不早於開始；關聯地點只能是已有地點
  file.bookings.forEach((bk, i) => {
    if (bk.id === undefined) {
      for (const f of ["kind", "title", "start"] as const) if (bk[f] === undefined) issue(["bookings", i], `新預訂要有 ${f}`);
    }
    const current = bookingOf[i] ? exported.bookings[state.bookings.findIndex((s) => s.id === bookingOf[i])] : undefined;
    const start = bk.start ?? current?.start;
    const end = bk.end !== undefined ? bk.end : (current?.end ?? null);
    if (start && end && end < start) issue(["bookings", i, "end"], "結束不可早於開始");
    if (bk.place !== undefined && bk.place !== null && !ids.place(bk.place)) issue(["bookings", i, "place"], "place 只能填已有地點的 id");
  });

  // 清單：新增時類型、標題必填；已有的清單不可改類型
  file.checklists.forEach((c, i) => {
    if (c.id === undefined) {
      if (c.kind === undefined) issue(["checklists", i], "新清單要有 kind");
      if (c.title === undefined) issue(["checklists", i], "新清單要有 title");
      return;
    }
    const current = state.checklists.find((s) => s.id === listOf[i]);
    if (current && c.kind !== undefined && c.kind !== current.kind) issue(["checklists", i, "kind"], "已有的清單不可改類型");
  });

  // 每日：涵蓋新的日期範圍、每天一次；地點以 id 或新地點名稱參照，每個地點最多出現一次
  const dates = file.trip.end_date >= file.trip.start_date ? datesBetween(range.start, range.end) : [];
  const dayRefs = new Map<string, string[]>();
  const dayStart = new Map<string, string | null | undefined>();
  const used = new Map<string, string>();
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
    const refs: string[] = [];
    d.places.forEach((ref, pi) => {
      const existing = ids.place(ref);
      const index = file.places.findIndex((_, k) => placeOf[k] === existing && existing !== null);
      let key: string | null = null;
      if (existing) {
        if (index < 0) issue(["days", di, "places", pi], "這個地點已從 places 刪除");
        else key = `existing:${existing}`;
      } else {
        const hits = newByName.get(ref) ?? [];
        if (hits.length === 1) key = `new:${hits[0]}`;
        else if (hits.length > 1) issue(["days", di, "places", pi], `有多個新地點叫「${ref}」，請改名`);
        else issue(["days", di, "places", pi], `找不到「${ref}」：已有地點用 id，新地點用與 places 相同的名稱`);
      }
      if (!key) return;
      if (used.has(key)) issue(["days", di, "places", pi], `這個地點已排在 ${used.get(key)}`);
      used.set(key, d.date);
      refs.push(key);
    });
    dayRefs.set(d.date, refs);
  });
  const missing = dates.filter((d) => !dayRefs.has(d) && !file.days.some((x) => x.date === d));
  if (missing.length > 0) issue(["days"], `days 缺少 ${missing.join("、")}`);

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, r: { exported, ids, placeOf, bookingOf, listOf, itemOf, newByName, dayRefs, dayStart, range } };
}

// ---------- 每日的時間 ----------

interface DayInput {
  date: string;
  order: string[];
  start: string;
  // 目前這天的順序與時間（決定從哪一項開始重算）
  current: Placement[];
  stayOf: (itemId: string) => number;
  stayChanged: (itemId: string) => boolean;
  fixed: Array<{ name: string; start: string; end: string }>;
  // 有關聯預訂的項目：時間由預訂決定，不移動
  pinned: Map<string, { start: string; end: string }>;
  gap: (from: string, to: string) => number;
}

// 從第一個不同的位置開始依「開始時間＋停留＋交通」推算（交通為 legGapMinutes，含 withBuffer 的緩衝），之前的項目保留原本時間。
// 固定活動與預訂不移動：重疊時排到其後（與 shiftDay 相同）；有關聯預訂的項目固定在預訂時間，後面的項目接在它之後
export function dayPlacements(input: DayInput): { placements: Placement[]; overflow: string[] } {
  let first = input.order.findIndex((id, k) => input.current[k]?.itemId !== id || input.stayChanged(id));
  if (first < 0) first = input.order.length;
  if (input.order.length > 0 && input.current[0]?.start !== input.start) first = 0;
  const fixed = [
    ...input.fixed,
    ...[...input.pinned.entries()].filter(([id]) => input.order.includes(id)).map(([id, p]) => ({ name: id, start: p.start, end: p.end })),
  ];
  const placements: Placement[] = [];
  const overflow: string[] = [];
  let previous: Placement | null = null;
  input.order.forEach((itemId, k) => {
    const pin = input.pinned.get(itemId);
    const kept = k < first ? input.current[k] : undefined;
    let placement: Placement;
    if (pin) placement = { itemId, ...pin };
    else if (kept) placement = { itemId, start: kept.start, end: kept.end };
    else {
      let start = previous ? toMin(previous.end) + input.gap(previous.itemId, itemId) : toMin(input.start);
      const stay = input.stayOf(itemId);
      for (let changed = true; changed; ) {
        changed = false;
        for (const f of fixed) {
          if (f.name === itemId) continue;
          if (start < toMin(f.end) && start + stay > toMin(f.start)) {
            start = toMin(f.end);
            changed = true;
          }
        }
      }
      if (start + stay > LAST_MINUTE) {
        overflow.push(itemId);
        return;
      }
      placement = { itemId, start: toHhmm(start), end: toHhmm(start + stay) };
    }
    placements.push(placement);
    previous = placement;
  });
  return { placements: placements.sort((a, b) => a.start.localeCompare(b.start)), overflow };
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
    if (!b.item_id || !order.includes(b.item_id) || b.kind === "lodging") continue;
    const s = bookingLocal(b.starts_at, tripTimezone);
    if (s.date !== date) continue;
    const e = b.ends_at ? bookingLocal(b.ends_at, tripTimezone) : null;
    const end = e && e.date === date ? e.time : null;
    const endMin = end ? toMin(end) : Math.min(toMin(s.time) + stayOf(b.item_id), LAST_MINUTE);
    pinned.set(b.item_id, { start: s.time, end: end ?? toHhmm(endMin) });
  }
  return pinned;
}

// 一天的固定活動（基線的固定活動與預訂）
export function fixedOn(baseline: TripBaselineData, bookings: readonly BookingConstraint[], date: string): Array<{ name: string; start: string; end: string }> {
  return withBookings(baseline, bookings, () => null)
    .fixed_activities.filter((a) => a.date === date)
    .map((a) => ({ name: a.name, start: a.start, end: a.end ?? a.start }));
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
  // 每天重算後的時間（差異畫面顯示）
  days: Array<{ date: string; placements: Array<Placement & { name: string }> }>;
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
}

export type PlanResult = { ok: true; plan: ApplyPlan } | { ok: false; issues: FileIssue[] };

const placeFields = (p: FilePlace, url: string | null, placeId: string | null, filledBy: "user" | "ai"): Partial<UserItemFields> => ({
  ...(p.name !== undefined ? { name_zh: p.name } : {}),
  ...(p.type !== undefined ? { type: p.type } : {}),
  ...(p.stay_minutes !== undefined ? { suggested_stay_minutes: p.stay_minutes } : {}),
  ...(p.note !== undefined ? { note: p.note } : {}),
  ...(p.area !== undefined ? { area: p.area } : {}),
  ...(p.opening_hours !== undefined ? { availability: slotsOf(p.opening_hours) } : {}),
  ...(p.reservation !== undefined ? { reservation_requirement: p.reservation } : {}),
  ...(p.source !== undefined ? { source_url: p.source } : {}),
  ...(p.checked !== undefined ? { checked_at: p.checked } : {}),
  maps_url: url,
  place_id: placeId,
  filled_by: filledBy,
});

export function planTripFileApply(
  state: FileState,
  file: TripFileData,
  options: { selected: ReadonlySet<string> | "all"; today: string; newId: () => string },
): PlanResult {
  const resolved = resolve(state, file, options);
  if (!resolved.ok) return resolved;
  const r = resolved.r;
  const on = (key: string) => options.selected === "all" || options.selected.has(key);
  const issues: FileIssue[] = [];
  const pKey = (i: number) => (r.placeOf[i] ? `place:${r.exported.places[state.places.findIndex((p) => p.id === r.placeOf[i])]?.id}` : `place:new:${i}`);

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
  const removed = new Set<string>();
  for (const p of state.places) {
    const short = r.exported.places[state.places.indexOf(p)]?.id ?? "";
    if (!r.placeOf.includes(p.id) && on(`place:${short}`)) removed.add(p.id);
  }
  const updates: ChangeOperation[] = [];
  const stays = new Map<string, number>(state.places.map((p) => [p.id, p.stayMinutes]));
  const newIds = new Map<number, string>();
  const newFields = new Map<number, UserItemFields>();
  file.places.forEach((p, i) => {
    const id = r.placeOf[i];
    const current = id ? kept.get(id) : undefined;
    const url = p.maps_url !== undefined ? p.maps_url : (current?.mapsUrl ?? (current?.placeId ? mapsUrlForPlaceId(current.placeId) : null));
    const urlChanged = p.maps_url !== undefined && !same("maps_url", current ? exportPlace(current, "").maps_url : null, p.maps_url);
    const placeId = p.place_id !== undefined ? p.place_id : urlChanged || !current ? (url ? placeIdFromMapsUrl(url) : null) : current.placeId;
    const source = p.source !== undefined ? p.source : (current?.sourceUrl ?? null);
    const checked = p.checked !== undefined ? p.checked : (current?.checkedAt ?? null);
    const filledBy = source !== null || checked !== null ? "ai" : "user";
    if (!current) {
      if (!on(`place:new:${i}`)) return;
      newIds.set(i, options.newId());
      newFields.set(i, {
        name_zh: p.name ?? "",
        type: p.type ?? "attraction",
        address: null,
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
      });
      return;
    }
    if (!on(pKey(i))) return;
    const exportedCurrent = exportPlace(current, "");
    const diff = fieldDiffs(exportedCurrent as Record<string, unknown>, { ...p, ...(p.place_id === undefined && urlChanged ? { place_id: placeId } : {}) } as Record<string, unknown>, PLACE_FIELDS);
    const all = placeFields(p, url, placeId, filledBy);
    const fields: Partial<UserItemFields> = {};
    const map: Record<string, keyof UserItemFields> = {
      name: "name_zh",
      type: "type",
      stay_minutes: "suggested_stay_minutes",
      note: "note",
      area: "area",
      opening_hours: "availability",
      reservation: "reservation_requirement",
      source: "source_url",
      checked: "checked_at",
      maps_url: "maps_url",
      place_id: "place_id",
    };
    for (const d of diff) {
      const key = map[d.field];
      if (key) Object.assign(fields, { [key]: all[key] });
    }
    if (filledBy !== current.filledBy) fields.filled_by = filledBy;
    if (Object.keys(fields).length === 0) return;
    if (fields.suggested_stay_minutes !== undefined) stays.set(current.id, fields.suggested_stay_minutes);
    updates.push({ op: "update_item", itemId: current.id, fields });
  });

  // 預訂（含檔案中的修改，用於每日的固定活動）
  const bookingPlan: ApplyPlan["bookings"] = { insert: [], update: [], remove: [] };
  const effectiveBookings: BookingConstraint[] = [];
  const bookingKeys = new Map(state.bookings.map((b, k) => [b.id, `booking:${r.exported.bookings[k]?.id}`]));
  for (const b of state.bookings) {
    if (!r.bookingOf.includes(b.id) && on(bookingKeys.get(b.id) ?? "")) bookingPlan.remove.push(b.id);
    else if (!r.bookingOf.includes(b.id)) effectiveBookings.push(b);
  }
  file.bookings.forEach((bk, i) => {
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
      item_id: b.place !== undefined ? (b.place ? r.ids.place(b.place) : null) : (current?.item_id ?? null),
    });
    if (!current || !exportedCurrent) {
      if (!on(`booking:new:${i}`)) return;
      const data = write(bk);
      bookingPlan.insert.push({ ref: i, data });
      effectiveBookings.push({ id: `new-${i}`, ...data });
      return;
    }
    const diff = fieldDiffs(exportedCurrent as Record<string, unknown>, bk as Record<string, unknown>, BOOKING_FIELDS);
    if (diff.length === 0 || !on(`booking:${exportedCurrent.id}`)) {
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
    };
    for (const d of diff) for (const k of map[d.field] ?? []) Object.assign(patch, { [k]: data[k] });
    bookingPlan.update.push({ ref: i, id: current.id, data: patch });
    effectiveBookings.push({ ...current, ...data });
  });

  // 每日
  const currentSlot = new Map<string, { date: string; start: string; end: string }>();
  for (const d of state.days) for (const p of d.placements) currentSlot.set(p.itemId, { date: d.date, start: p.start, end: p.end });
  const finalSlot = new Map<string, { date: string; start: string; end: string } | null>(currentSlot);
  const nameOf = (id: string) => kept.get(id)?.name ?? [...newIds.entries()].map(([i, nid]) => (nid === id ? file.places[i]?.name : undefined)).find(Boolean) ?? "";
  const stayOf = (id: string) => stays.get(id) ?? [...newIds.entries()].map(([i, nid]) => (nid === id ? newFields.get(i)?.suggested_stay_minutes : undefined)).find((v) => v !== undefined) ?? NEW_PLACE_STAY_MINUTES;
  const dayPlans: ApplyPlan["days"] = [];
  const unscheduleCandidates = new Set<string>();
  const placedNow = new Set<string>();
  for (const [date, refs] of r.dayRefs) {
    // 行程日期的變更沒有套用時，新的範圍以外的日期不處理
    if (date < range.start || date > range.end) continue;
    const current = state.days.find((d) => d.date === date)?.placements ?? [];
    const order = refs.flatMap((ref) => {
      if (ref.startsWith("existing:")) {
        const id = ref.slice(9);
        return removed.has(id) ? [] : [id];
      }
      const id = newIds.get(Number(ref.slice(4)));
      return id ? [id] : [];
    });
    // 檔案中刪除、但使用者取消勾選刪除的地點：放回原本的位置
    current.forEach((p, k) => {
      if (!r.placeOf.includes(p.itemId) && !removed.has(p.itemId) && !order.includes(p.itemId)) order.splice(Math.min(k, order.length), 0, p.itemId);
    });
    const start = r.dayStart.get(date) ?? current[0]?.start ?? DEFAULT_DAY_START;
    const pinned = pinnedByBookings(effectiveBookings, date, state.trip.timezone, order, stayOf);
    const stayChanged = (id: string) => stays.get(id) !== undefined && stays.get(id) !== state.places.find((p) => p.id === id)?.stayMinutes;
    const unchanged = order.length === current.length && order.every((id, k) => current[k]?.itemId === id) && !order.some(stayChanged) && (order.length === 0 || current[0]?.start === start);
    if (unchanged) continue;
    if (!on(`day:${date}`)) continue;
    const fixed = fixedOn(state.baseline, effectiveBookings, date);
    const computed = dayPlacements({
      date,
      order,
      start,
      current,
      stayOf,
      stayChanged,
      fixed,
      pinned,
      gap: state.gap,
    });
    const di = file.days.findIndex((d) => d.date === date);
    if (computed.overflow.length > 0) issues.push({ path: ["days", di, "places"], message: `${date} 排不下：${computed.overflow.map(nameOf).join("、")}（超過 23:59），請減少地點或提早出發` });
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
  for (const id of removed) operations.push({ op: "remove_item", itemId: id });
  for (const [i, id] of newIds) {
    const slot = finalSlot.get(id) ?? null;
    const fields = newFields.get(i);
    if (fields) operations.push({ op: "add_item", itemId: id, item: fields, date: slot?.date ?? null, start: slot?.start ?? null, end: slot?.end ?? null });
  }
  operations.push(...updates.filter((u) => u.op === "update_item" && !removed.has(u.itemId)));
  for (const [id, slot] of finalSlot) {
    if (removed.has(id) || [...newIds.values()].includes(id)) continue;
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

  // 清單
  const lists: ApplyPlan["checklists"] = { insertLists: [], updateLists: [], removeLists: [], insertItems: [], updateItems: [], removeItems: [] };
  state.checklists.forEach((c, k) => {
    if (!r.listOf.includes(c.id) && on(`list:${r.exported.checklists[k]?.id}`)) lists.removeLists.push(c.id);
  });
  file.checklists.forEach((c, i) => {
    const id = r.listOf[i];
    const current = id ? state.checklists.find((s) => s.id === id) : undefined;
    if (!current) {
      if (on(`list:new:${i}`)) lists.insertLists.push({ ref: i, kind: c.kind ?? "todo", title: c.title ?? "", items: c.items.map((it) => ({ text: it.text, checked: it.checked ?? false })) });
      return;
    }
    if (!on(`list:${r.exported.checklists[state.checklists.indexOf(current)]?.id}`)) return;
    if (c.title !== undefined && c.title !== current.title) lists.updateLists.push({ id: current.id, title: c.title });
    const itemIds = r.itemOf[i] ?? [];
    for (const it of current.items) if (!itemIds.includes(it.id)) lists.removeItems.push(it.id);
    c.items.forEach((it, j) => {
      const itemId = itemIds[j];
      const old = itemId ? current.items.find((x) => x.id === itemId) : undefined;
      if (!old) {
        if (itemId) return;
        lists.insertItems.push({ listId: current.id, text: it.text, checked: it.checked ?? false });
        return;
      }
      const patch: { id: string; text?: string; checked?: boolean } = { id: old.id };
      if (it.text !== old.text) patch.text = it.text;
      if (it.checked !== undefined && it.checked !== old.checked) patch.checked = it.checked;
      if (patch.text !== undefined || patch.checked !== undefined) lists.updateItems.push(patch);
    });
  });

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, plan: { settings, operations, dates, bookings: bookingPlan, checklists: lists, days: dayPlans } };
}

// 差異：與套用計畫同一份計算（全部勾選）
export function diffTripFile(state: FileState, file: TripFileData, ctx: { today: string; role: "owner" | "companion" }): DiffResult {
  const resolved = resolve(state, file, ctx);
  if (!resolved.ok) return resolved;
  const planned = planTripFileApply(state, file, { selected: "all", today: ctx.today, newId: (() => { let count = 0; return () => `00000000-0000-4000-8000-${String((count += 1)).padStart(12, "0")}`; })() });
  if (!planned.ok) return planned;
  const r = resolved.r;
  const entries: DiffEntry[] = [];
  const entry = (e: Omit<DiffEntry, "aiFilled" | "disabled" | "defaultSelected"> & Partial<Pick<DiffEntry, "aiFilled" | "disabled" | "defaultSelected">>) =>
    entries.push({ aiFilled: null, disabled: null, defaultSelected: e.action !== "remove", ...e });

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
  file.places.forEach((p, i) => {
    const id = r.placeOf[i];
    const current = id ? state.places.find((s) => s.id === id) : undefined;
    if (!current) {
      const fields = PLACE_FIELDS.flatMap((f) => (p[f] === undefined || p[f] === null || (f === "opening_hours" && (p.opening_hours ?? []).length === 0) ? [] : [{ field: f, before: "", after: show(f, p[f]) }]));
      entry({ key: `place:new:${i}`, section: "places", action: "add", title: p.name ?? "", fields, path: ["places", i], aiFilled: ai(p) });
      return;
    }
    const op = planned.plan.operations.find((o) => o.op === "update_item" && o.itemId === current.id);
    if (!op) return;
    const exportedCurrent = exportPlace(current, "");
    const fields = fieldDiffs(exportedCurrent as Record<string, unknown>, p as Record<string, unknown>, PLACE_FIELDS);
    const short = r.exported.places[state.places.indexOf(current)]?.id ?? "";
    entry({ key: `place:${short}`, section: "places", action: "change", title: current.name, fields, path: ["places", i], aiFilled: ai(p, current) });
  });
  state.places.forEach((p, k) => {
    if (r.placeOf.includes(p.id)) return;
    entry({ key: `place:${r.exported.places[k]?.id}`, section: "places", action: "remove", title: p.name, fields: [], path: ["places"] });
  });

  const nameOf = (id: string) => state.places.find((p) => p.id === id)?.name ?? "";
  for (const d of planned.plan.days) {
    const before = state.days.find((x) => x.date === d.date)?.placements ?? [];
    entry({
      key: `day:${d.date}`,
      section: "days",
      action: "change",
      title: d.date,
      fields: [
        {
          field: "places",
          before: before.length > 0 ? before.map((p) => `${p.start} ${nameOf(p.itemId)}`).join("、") : "（空）",
          after: d.placements.length > 0 ? d.placements.map((p) => `${p.start} ${p.name}`).join("、") : "（空）",
        },
      ],
      path: ["days", file.days.findIndex((x) => x.date === d.date)],
    });
  }

  file.bookings.forEach((bk, i) => {
    const id = r.bookingOf[i];
    const k = id ? state.bookings.findIndex((b) => b.id === id) : -1;
    const exportedCurrent = k >= 0 ? r.exported.bookings[k] : undefined;
    if (!exportedCurrent) {
      const fields = BOOKING_FIELDS.flatMap((f) => (bk[f] === undefined || bk[f] === null ? [] : [{ field: f, before: "", after: show(f, bk[f]) }]));
      entry({ key: `booking:new:${i}`, section: "bookings", action: "add", title: bk.title ?? "", fields, path: ["bookings", i] });
      return;
    }
    const fields = fieldDiffs(exportedCurrent as Record<string, unknown>, bk as Record<string, unknown>, BOOKING_FIELDS);
    if (fields.length > 0) entry({ key: `booking:${exportedCurrent.id}`, section: "bookings", action: "change", title: exportedCurrent.title ?? "", fields, path: ["bookings", i] });
  });
  state.bookings.forEach((b, k) => {
    if (!r.bookingOf.includes(b.id)) entry({ key: `booking:${r.exported.bookings[k]?.id}`, section: "bookings", action: "remove", title: b.title, fields: [], path: ["bookings"] });
  });

  file.checklists.forEach((c, i) => {
    const id = r.listOf[i];
    const current = id ? state.checklists.find((s) => s.id === id) : undefined;
    if (!current) {
      entry({ key: `list:new:${i}`, section: "checklists", action: "add", title: c.title ?? "", fields: [{ field: "items", before: "", after: c.items.map((it) => it.text).join("、") || "（空）" }], path: ["checklists", i] });
      return;
    }
    const plan = planned.plan.checklists;
    const itemIds = new Set(current.items.map((it) => it.id));
    const fields: FieldDiff[] = [];
    if (c.title !== undefined && c.title !== current.title) fields.push({ field: "title", before: current.title, after: c.title });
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
    if (fields.length > 0) entry({ key: `list:${r.exported.checklists[state.checklists.indexOf(current)]?.id}`, section: "checklists", action: "change", title: current.title, fields, path: ["checklists", i] });
  });
  state.checklists.forEach((c, k) => {
    if (!r.listOf.includes(c.id)) entry({ key: `list:${r.exported.checklists[k]?.id}`, section: "checklists", action: "remove", title: c.title, fields: [], path: ["checklists"] });
  });
  return { ok: true, entries };
}

// ---------- AI 填寫的提醒 ----------

// 出發前（「現在」的規劃步驟）與 Morning Check：AI 填寫、查詢日期超過門檻（或沒有查詢日期）的地點
export function staleAiFilled<T extends { filledBy: "user" | "ai"; checkedAt: string | null }>(items: readonly T[], today: string, days = AI_FILLED_STALE_DAYS): T[] {
  const limit = new Date(`${today}T00:00:00Z`);
  limit.setUTCDate(limit.getUTCDate() - days);
  const cutoff = limit.toISOString().slice(0, 10);
  return items.filter((i) => i.filledBy === "ai" && (i.checkedAt === null || i.checkedAt < cutoff));
}
