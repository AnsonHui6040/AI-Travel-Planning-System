import type { FileState } from "@atps/core";
import { describe, expect, it } from "vitest";
import { parseArrangeForm, planArrange, type ArrangeContext } from "./arrange-core";
import type { EditContext } from "./item-edit-core";

// 決策 0012 B：出發時間與依地區排序。時間依出發＋停留＋交通推算，固定活動與預訂不移動；交給行程編輯的批次寫入

const A = "a1000000-0000-4000-8000-000000000001";
const B = "b2000000-0000-4000-8000-000000000002";
const C = "c3000000-0000-4000-8000-000000000003";

function ctx(): ArrangeContext {
  const place = (id: string, name: string, area: string | null) => ({
    id,
    name,
    type: "attraction" as const,
    mapsUrl: null,
    placeId: null,
    stayMinutes: 60,
    availability: [],
    area,
    reservation: "none" as const,
    note: null,
    sourceUrl: null,
    checkedAt: null,
    filledBy: "user" as const,
  });
  const placements = [
    { itemId: A, start: "09:00", end: "10:00" },
    { itemId: B, start: "10:30", end: "11:30" },
    { itemId: C, start: "12:00", end: "13:00" },
  ];
  const state: FileState = {
    trip: { id: "aaaaaaaa-0000-4000-8000-000000000000", name: "東京", destination: null, timezone: "Asia/Tokyo", status: "planning" },
    baseline: {
      start_date: "2026-12-01",
      end_date: "2026-12-01",
      timezone: "Asia/Tokyo",
      flights: [],
      lodgings: [],
      companions: 1,
      stamina_note: null,
      budget: null,
      fixed_activities: [{ name: "午餐預約", area: null, date: "2026-12-01", start: "12:00", end: "13:00", paid: true }],
      paid_items: [],
      must_visit: [],
      excluded: [],
      transport_preferences: [],
      photography_needs: null,
    },
    places: [place(A, "淺草寺", "淺草"), place(B, "新宿御苑", null), place(C, "仲見世", null)],
    days: [{ date: "2026-12-01", status: "draft", placements }],
    bookings: [],
    checklists: [],
    gap: () => 30,
  };
  const edit: EditContext = {
    tripStatus: "planning",
    baseVersion: 1,
    canEdit: true,
    role: "owner",
    manualSchedule: true,
    dates: ["2026-12-01"],
    days: [{ date: "2026-12-01", status: "draft", placements }],
    items: [A, B, C].map((id, k) => ({ id, name_zh: ["淺草寺", "新宿御苑", "仲見世"][k] ?? "", scheduled_date: "2026-12-01", suggested_stay_minutes: 60 })),
  };
  // 仲見世沒有填地區，但與淺草寺在同一個 T27 分區
  return { state, edit, zoneOf: new Map([[A, "z1"], [C, "z1"]]) };
}

const form = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};

describe("出發時間", () => {
  it("改出發時間：整天依停留＋交通推算，固定活動之後才排", () => {
    const r = planArrange(ctx(), { date: "2026-12-01", start: "10:00", byArea: false });
    expect(r).toEqual({
      ok: true,
      batch: {
        date: "2026-12-01",
        placements: [
          { itemId: A, start: "10:00", end: "11:00" },
          // 11:30 開始會與 12:00 的固定活動重疊：排到固定活動之後
          // 決策 0013 B：固定活動前後留下交通與 15 分鐘緩衝（與 checkDay 相同）
          { itemId: B, start: "13:45", end: "14:45" },
          { itemId: C, start: "15:15", end: "16:15" },
        ],
        removed: [],
        added: [],
      },
    });
  });

  it("排不下時不寫入", () => {
    expect(planArrange(ctx(), { date: "2026-12-01", start: "22:00", byArea: false })).toMatchObject({ ok: false, message: expect.stringContaining("排不下") });
  });

  it("表單：日期與時間格式", () => {
    expect(parseArrangeForm(form({ date: "2026-12-01", start: "08:30", by: "area" }))).toEqual({ ok: true, input: { date: "2026-12-01", start: "08:30", byArea: true } });
    expect(parseArrangeForm(form({ date: "2026-12-01", start: "8:30" }))).toEqual({ ok: false, message: "出發時間格式不正確" });
    expect(parseArrangeForm(form({ date: "12/01" }))).toEqual({ ok: false, message: "日期不正確" });
  });
});

describe("依地區排序", () => {
  it("同一地區（地區文字或 T27 分區）排在一起，從第一個不同的位置重算時間", () => {
    const c = ctx();
    const place = c.state.places.find((p) => p.id === C);
    if (place) place.area = null;
    const r = planArrange(c, { date: "2026-12-01", start: null, byArea: true });
    // A 與 C 都在分區 z1（A 有地區文字「淺草」，C 只有分區），文字與分區不同時各自成組，順序不變
    expect(r.ok && r.batch.placements.map((p) => p.itemId)).toEqual([A, B, C]);
    const d = ctx();
    for (const p of d.state.places) if (p.id !== B) p.area = null;
    const s = planArrange(d, { date: "2026-12-01", start: null, byArea: true });
    expect(s.ok && s.batch.placements).toEqual([
      { itemId: A, start: "09:00", end: "10:00" },
      { itemId: C, start: "13:45", end: "14:45" },
      { itemId: B, start: "15:15", end: "16:15" },
    ]);
  });
});
