import { dayPlacements, fixedOn, orderByArea, pinnedByBookings, type FileState } from "@atps/core";
import { hhmm, isoDate } from "@atps/schemas";
import type { DayBatch, EditContext } from "./item-edit-core";

// 決策 0012 B：每天的出發時間與依地區排序（AI 為主的編輯順序第 4、5 步）。
// 出發時間是當天第一個地點的開始時間；改出發時間或依地區排序後，從第一個不同的位置依「出發＋停留＋交通」推算
// （core 的 dayPlacements：交通為 legGapMinutes，含 withBuffer 的緩衝），固定活動與預訂不移動。
// 結果交給行程編輯的批次（submitBatch）：鎖定前直接寫入、鎖定後 Owner 直接套用、Companion 提案；checkDay 的結果只提示。
// 地區：地點的地區文字，沒有時用 T27 的分區（zone_id）；不呼叫 Google

export interface ArrangeContext {
  state: FileState;
  edit: EditContext;
  zoneOf: Map<string, string>;
}

export interface ArrangeInput {
  date: string;
  start: string | null;
  byArea: boolean;
}

export function parseArrangeForm(form: FormData): { ok: true; input: ArrangeInput } | { ok: false; message: string } {
  const date = isoDate.safeParse(form.get("date"));
  const startRaw = form.get("start");
  const start = typeof startRaw === "string" && startRaw !== "" ? hhmm.safeParse(startRaw.slice(0, 5)) : null;
  if (!date.success) return { ok: false, message: "日期不正確" };
  if (start && !start.success) return { ok: false, message: "出發時間格式不正確" };
  return { ok: true, input: { date: date.data, start: start?.success ? start.data : null, byArea: form.get("by") === "area" } };
}

export function planArrange(ctx: ArrangeContext, input: ArrangeInput): { ok: true; batch: DayBatch } | { ok: false; message: string } {
  const day = ctx.edit.days.find((d) => d.date === input.date);
  if (!day) return { ok: false, message: "日期不在行程期間內" };
  const current = [...day.placements].sort((a, b) => a.start.localeCompare(b.start));
  if (current.length === 0) return { ok: false, message: "這天還沒有地點" };
  const areaOf = (id: string) => ctx.state.places.find((p) => p.id === id)?.area ?? (ctx.zoneOf.has(id) ? `zone:${ctx.zoneOf.get(id)}` : null);
  const order = input.byArea ? orderByArea(current.map((p) => ({ id: p.itemId, area: areaOf(p.itemId) }))) : current.map((p) => p.itemId);
  const durations = new Map(current.map((p) => [p.itemId, Number(p.end.slice(0, 2)) * 60 + Number(p.end.slice(3, 5)) - (Number(p.start.slice(0, 2)) * 60 + Number(p.start.slice(3, 5)))]));
  const stayOf = (id: string) => durations.get(id) ?? 60;
  const start = input.start ?? current[0]?.start ?? "09:00";
  const pinned = pinnedByBookings(ctx.state.bookings, input.date, ctx.state.trip.timezone, order, stayOf);
  // 再訪屬於同一個地點：同一地點且沒有交通資料時不加交通；航班關聯的機場接報到時不加緩衝
  const visitPlace = new Map((ctx.state.visits ?? []).map((v) => [v.id, v.place]));
  const placeOf = (row: string) => visitPlace.get(row) ?? row;
  const result = dayPlacements({
    date: input.date,
    order,
    start,
    current,
    stayOf,
    stayChanged: () => false,
    fixed: fixedOn(ctx.state.baseline, ctx.state.bookings, input.date, new Set(pinned.keys()), placeOf),
    pinned,
    gap: ctx.state.gap,
    placeOf,
    ...(ctx.state.legSource ? { legSource: ctx.state.legSource } : {}),
  });
  if (result.overflow.length > 0) {
    const names = result.overflow.map((id) => ctx.edit.items.find((i) => i.id === id)?.name_zh ?? "").join("、");
    // 決策 0013 B：離開的航班報到前放不下時不往後推
    const flight = result.details.find((d) => d.reason === "flight")?.next;
    return { ok: false, message: flight ? `排不下：${names}（要在「${flight.name}」${flight.start} 之前結束），請移走地點或縮短停留` : `排不下：${names}（超過 23:59），請提早出發或移走地點` };
  }
  return { ok: true, batch: { date: input.date, placements: result.placements, removed: [], added: [] } };
}
