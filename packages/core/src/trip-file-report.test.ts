import type { TripBaselineData, TripFileData } from "@atps/schemas";
import { describe, expect, it } from "vitest";
import { diffTripFile, exportTripFile, planTripFileApply, validationReport, type FileState, type StatePlace } from "./trip-file";

// 決策 0013 C–E：唯讀的 schedule（App 計算的時間）、修訂號、優先順序與最短停留、交給對話 AI 的驗證報告

const TRIP = "aaaaaaaa-0000-4000-8000-000000000000";
const A = "a1000000-0000-4000-8000-000000000001";
const B = "b2000000-0000-4000-8000-000000000002";
const C = "c3000000-0000-4000-8000-000000000003";
const FLIGHT = "f7000000-0000-4000-8000-000000000007";

const baseline: TripBaselineData = {
  start_date: "2026-12-10",
  end_date: "2026-12-11",
  timezone: "Asia/Tokyo",
  flights: [],
  lodgings: [],
  companions: 1,
  stamina_note: null,
  budget: null,
  fixed_activities: [],
  paid_items: [],
  must_visit: [],
  excluded: [],
  transport_preferences: [],
  photography_needs: null,
};

const place = (id: string, name: string, extra: Partial<StatePlace> = {}): StatePlace => ({
  id,
  name,
  type: "attraction",
  mapsUrl: null,
  placeId: null,
  stayMinutes: 60,
  availability: [],
  area: null,
  reservation: "none",
  note: null,
  sourceUrl: null,
  checkedAt: null,
  filledBy: "user",
  ...extra,
});

function state(overrides: Partial<FileState> = {}): FileState {
  return {
    trip: { id: TRIP, name: "東京", destination: "東京", timezone: "Asia/Tokyo", status: "planning", revision: 7 },
    baseline,
    places: [place(A, "淺草寺", { priority: "required" }), place(B, "晴空塔", { stayMinutes: 90, minStayMinutes: 45 }), place(C, "上野公園", { priority: "optional" })],
    days: [
      { date: "2026-12-10", status: "draft", placements: [{ itemId: A, start: "09:00", end: "10:00" }, { itemId: B, start: "10:30", end: "12:00" }] },
      { date: "2026-12-11", status: "draft", placements: [{ itemId: C, start: "09:00", end: "10:00" }] },
    ],
    bookings: [
      { id: FLIGHT, kind: "flight", title: "BR197", starts_at: "2026-12-11T06:00:00.000Z", ends_at: "2026-12-11T08:30:00.000Z", timezone: "Asia/Tokyo", location: null, item_id: null, note: null, buffer_minutes: null },
    ],
    checklists: [],
    gap: () => 30,
    legMode: (from, to) => (from === A && to === B ? "rail" : null),
    ...overrides,
  };
}

const today = "2026-12-01";
const at = <T,>(list: T[], i: number): T => {
  const v = list[i];
  if (v === undefined) throw new Error(`沒有第 ${i} 筆`);
  return v;
};
const edit = (s: FileState, change: (f: TripFileData) => void): TripFileData => {
  const f = structuredClone(exportTripFile(s));
  change(f);
  return f;
};

describe("匯出：修訂號、優先順序與唯讀的 schedule", () => {
  it("行程的 revision 與格式的 version 分開；地點有 priority 與 min_stay_minutes", () => {
    const f = exportTripFile(state());
    expect(f.version).toBe(1);
    expect(f.revision).toBe(7);
    expect(f.places.map((p) => [p.name, p.priority, p.min_stay_minutes])).toEqual([
      ["淺草寺", "required", null],
      ["晴空塔", "preferred", 45],
      ["上野公園", "optional", null],
    ]);
  });

  it("schedule：每天的開始、最晚結束（航班日為起飛減緩衝）、到達與離開、到下一站的交通與方式、固定活動與緩衝", () => {
    const f = exportTripFile(state());
    expect(f.schedule).toEqual({
      revision: 7,
      days: [
      {
        date: "2026-12-10",
        start: "09:00",
        latest_end: "23:59",
        entries: [
          { place: "a1000000", name: "淺草寺", arrive: "09:00", leave: "10:00", travel_minutes: 30, travel_mode: "rail", travel_source: "default" },
          { place: "b2000000", name: "晴空塔", arrive: "10:30", leave: "12:00", travel_minutes: null, travel_mode: null, travel_source: null },
        ],
      },
      {
        date: "2026-12-11",
        start: "09:00",
        latest_end: "13:00",
        entries: [
          { place: "c3000000", name: "上野公園", arrive: "09:00", leave: "10:00", travel_minutes: 45, travel_mode: null, travel_source: "default" },
          { fixed: "BR197 報到（15:00 起飛）", start: "13:00", end: "23:59", buffer_minutes: 120 },
        ],
      },
      ],
    });
  });

  it("匯入時忽略 schedule 的修改", () => {
    const s = state();
    const f = edit(s, (x) => {
      x.schedule = [{ date: "2026-12-10", start: "05:00", latest_end: "08:00", entries: [] }];
    });
    const r = diffTripFile(s, f, { today, role: "owner" });
    expect(r.ok && r.entries).toEqual([]);
  });
});

describe("修訂號（決策 0013 E）", () => {
  it("較舊的檔案：警告 STALE_REVISION（刪除另外確認）；相同修訂沒有警告", () => {
    const s = state();
    const older = edit(s, (x) => {
      x.revision = 5;
    });
    const r = diffTripFile(s, older, { today, role: "owner" });
    expect(r.ok && r.warnings).toEqual([expect.objectContaining({ code: "STALE_REVISION", message: expect.stringContaining("第 5 版") })]);
    expect(r.ok && r.revision).toEqual({ file: 5, current: 7 });
    const same = diffTripFile(s, exportTripFile(s), { today, role: "owner" });
    expect(same.ok && same.warnings).toEqual([]);
  });

  it("沒有 revision 的舊檔案視為較舊", () => {
    const s = state();
    const f = edit(s, (x) => {
      delete x.revision;
    });
    const r = diffTripFile(s, f, { today, role: "owner" });
    expect(r.ok && r.warnings.map((w) => w.code)).toEqual(["STALE_REVISION"]);
    expect(r.ok && r.revision).toEqual({ file: null, current: 7 });
  });
});

describe("優先順序與最短停留（決策 0013 E）", () => {
  it("修改 priority 與 min_stay_minutes", () => {
    const s = state();
    const f = edit(s, (x) => {
      at(x.places, 2).priority = "preferred";
      at(x.places, 1).min_stay_minutes = 60;
    });
    const r = planTripFileApply(s, f, { selected: "all", today, newId: () => "00000000-0000-4000-8000-000000000099" });
    expect(r.ok && r.plan.operations).toEqual([
      { op: "update_item", itemId: B, fields: { min_stay_minutes: 60 } },
      { op: "update_item", itemId: C, fields: { place_priority: "preferred" } },
    ]);
  });

  it("最短停留不可大於停留", () => {
    const s = state();
    const f = edit(s, (x) => {
      at(x.places, 1).min_stay_minutes = 120;
    });
    const r = diffTripFile(s, f, { today, role: "owner" });
    expect(r.ok ? [] : r.issues).toEqual([expect.objectContaining({ path: ["places", 1, "min_stay_minutes"], code: "INVALID_FIELD" })]);
  });
});

describe("驗證報告（決策 0013 C）", () => {
  it("排不下：列出 App 計算的數字與可調整的地點（optional → 可移動 → 縮短停留；required 不刪）", () => {
    const s = state();
    // 12/11 回程日 13:00 報到：上野公園、晴空塔、淺草寺都排在 12/11
    const f = edit(s, (x) => {
      at(x.days, 0).places = [];
      at(x.days, 1).places = ["c3000000", "b2000000", "a1000000"];
    });
    const r = diffTripFile(s, f, { today, role: "owner" });
    if (!r.ok) throw new Error("應可列出差異");
    expect(r.blocking).toHaveLength(1);
    const report = validationReport({ issues: r.blocking, warnings: [], revision: { file: 7, current: 7 }, state: s, file: f });
    expect(report.validation.status).toBe("failed");
    expect(report.validation.errors).toEqual([
      {
        code: "FLIGHT_BUFFER",
        date: "2026-12-11",
        name: "淺草寺",
        ids: ["a1000000"],
        arrive: "12:30",
        leave: "13:30",
        travel_minutes: 30,
        over_minutes: 75,
        next_fixed: "BR197 報到（15:00 起飛） 13:00",
        latest_leave: "12:15",
        fixed_gap_minutes: 45,
        travel_source: "default",
        adjustable_place_ids: ["c3000000", "b2000000"],
        suggested_action: expect.stringContaining("上野公園"),
        message: expect.stringContaining("淺草寺"),
      },
    ]);
    const action = String(report.validation.errors[0]?.suggested_action);
    expect(action.indexOf("刪除 optional")).toBeLessThan(action.indexOf("移到其他天"));
    expect(action.indexOf("移到其他天")).toBeLessThan(action.indexOf("縮短"));
    expect(action).toContain("晴空塔 縮短到 45 分鐘");
    expect(action).toContain("required");
  });

  it("檔案錯誤（id、唯讀、可能重複）：每一項有代碼、位置與建議做法；只有警告時為 needs_review", () => {
    const s = state();
    const f = edit(s, (x) => {
      at(x.places, 0).id = "99999999";
    });
    const r = diffTripFile(s, f, { today, role: "owner" });
    if (r.ok) throw new Error("應該失敗");
    const report = validationReport({ issues: r.issues, warnings: [], revision: { file: 7, current: 7 }, state: s, file: f });
    expect(report.validation.errors[0]).toMatchObject({ code: "UNKNOWN_ID", field: "places 第 1 筆 的 id", suggested_action: expect.stringContaining("id") });

    const older = edit(s, (x) => {
      x.revision = 3;
    });
    const ok = diffTripFile(s, older, { today, role: "owner" });
    if (!ok.ok) throw new Error("應該通過");
    const review = validationReport({ issues: [], warnings: ok.warnings, revision: ok.revision, state: s, file: older });
    expect(review.validation).toMatchObject({ status: "needs_review", revision: { file: 3, current: 7 }, errors: [expect.objectContaining({ code: "STALE_REVISION" })] });
    const passed = validationReport({ issues: [], warnings: [], revision: { file: 7, current: 7 }, state: s, file: exportTripFile(s) });
    expect(passed.validation).toEqual({ status: "passed", revision: { file: 7, current: 7 }, errors: [] });
  });
});
