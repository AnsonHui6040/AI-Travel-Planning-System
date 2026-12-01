import type { TripBaselineData, TripFileData } from "@atps/schemas";
import { describe, expect, it } from "vitest";
import { checkDay } from "./feasibility";
import { diffTripFile, exportTripFile, planTripFileApply, validationReport, type DiffEntry, type FileState, type StatePlace } from "./trip-file";

// 五日行程 YAML 匯入測試報告的 P0 修正（決策 0013 補記）。回歸測試 T02、T03、T05、T07、T09、T10、T11、T12、T18、T20：
// 1 差異預覽與確認用同一份勾選計算；2 資料庫中已有的重複地點與清單；3 行程不符時只報這一項；
// 4 航班預訂關聯機場地點、同地點不加預設交通；5 schedule 的修訂號與交通來源

const TRIP = "d3a5149f-0000-4000-8000-000000000000";
const MEIJI = "0a6aa605-0000-4000-8000-000000000001";
const HOTEL = "12770ff5-0000-4000-8000-000000000002";
const AIRPORT = "5978849f-0000-4000-8000-000000000003";
const GINZA = "b028ce08-0000-4000-8000-000000000004";
const HOTEL_DUP = "7200e0f1-0000-4000-8000-000000000005";
const AIRPORT_DUP = "f0a4fd48-0000-4000-8000-000000000006";
const GINZA_DUP = "fc0c3a55-0000-4000-8000-000000000007";
const FLIGHT = "e328d0c5-0000-4000-8000-000000000008";
const LIST = "1ec702f0-0000-4000-8000-000000000009";
const LIST_DUP = "36514815-0000-4000-8000-00000000000a";

const baseline: TripBaselineData = {
  start_date: "2026-11-28",
  end_date: "2026-11-30",
  timezone: "Asia/Tokyo",
  flights: [],
  lodgings: [],
  companions: 1,
  stamina_note: null,
  budget: null,
  fixed_activities: [{ name: "晚餐（已付款）", area: "新宿", date: "2026-11-28", start: "19:00", end: "21:00", paid: true }],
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

// 2026-11-30 15:00 起飛（東京）、19:00 降落：報到 13:00 起
const flight = (itemId: string | null = null) => ({
  id: FLIGHT,
  kind: "flight" as const,
  title: "回程 BR197",
  starts_at: "2026-11-30T06:00:00.000Z",
  ends_at: "2026-11-30T10:00:00.000Z",
  timezone: "Asia/Tokyo",
  location: "成田機場第二航廈",
  item_id: itemId,
  note: null,
  buffer_minutes: null,
});

// 匯出時的實際狀態：0013 之前的匯入留下三組不同 id 的相同地點與一組相同清單；舊的重複機場在報到之後
function tokyo(overrides: Partial<FileState> = {}): FileState {
  return {
    trip: { id: TRIP, name: "東京自由行｜攝影、美食與購物", destination: "東京", timezone: "Asia/Tokyo", status: "planning", revision: 1 },
    baseline,
    places: [
      place(MEIJI, "明治神宮"),
      place(HOTEL, "新宿華盛頓飯店（領取行李）", { stayMinutes: 30 }),
      place(AIRPORT, "成田國際機場", { stayMinutes: 150 }),
      place(GINZA, "銀座中央通", { stayMinutes: 90 }),
      place(HOTEL_DUP, "新宿華盛頓飯店（領取行李）", { stayMinutes: 30 }),
      place(AIRPORT_DUP, "成田國際機場", { stayMinutes: 150 }),
      place(GINZA_DUP, "銀座中央通", { stayMinutes: 90 }),
    ],
    days: [
      { date: "2026-11-28", status: "draft", placements: [] },
      { date: "2026-11-29", status: "draft", placements: [{ itemId: GINZA, start: "14:30", end: "16:00" }, { itemId: GINZA_DUP, start: "16:30", end: "18:00" }] },
      {
        date: "2026-11-30",
        status: "draft",
        placements: [
          { itemId: MEIJI, start: "07:00", end: "08:00" },
          { itemId: HOTEL, start: "08:30", end: "09:00" },
          { itemId: AIRPORT, start: "09:30", end: "12:00" },
          { itemId: HOTEL_DUP, start: "12:30", end: "13:00" },
          { itemId: AIRPORT_DUP, start: "19:00", end: "21:30" },
        ],
      },
    ],
    bookings: [flight()],
    checklists: [
      { id: LIST, kind: "todo", title: "出發前準備", items: [{ id: "a0000000-0000-4000-8000-000000000001", text: "換日圓", checked: false }] },
      { id: LIST_DUP, kind: "todo", title: "出發前準備", items: [{ id: "a0000000-0000-4000-8000-000000000002", text: "換日圓", checked: false }] },
    ],
    gap: () => 30,
    ...overrides,
  };
}

const today = "2026-12-01";
const short = (uuid: string) => uuid.replace(/-/g, "").slice(0, 8);
const edit = (s: FileState, change: (f: TripFileData) => void): TripFileData => {
  const f = structuredClone(exportTripFile(s));
  change(f);
  return f;
};
const newId = (() => {
  let n = 0;
  return () => `99999999-0000-4000-8000-${String((n += 1)).padStart(12, "0")}`;
})();

// 「回程修正版」：刪除重複的地點與清單（只保留第一筆），機場停留縮短到 15 分鐘，11/30 07:30 出發只去飯店與機場
const fixedFile = (s: FileState) =>
  edit(s, (f) => {
    const dup = new Set([HOTEL_DUP, AIRPORT_DUP, GINZA_DUP].map(short));
    f.places = f.places.filter((p) => !dup.has(p.id ?? ""));
    const airport = f.places.find((p) => p.id === short(AIRPORT));
    if (airport) airport.stay_minutes = 15;
    f.checklists = f.checklists.filter((c) => c.id !== short(LIST_DUP));
    f.days = f.days.map((d) =>
      d.date === "2026-11-29" ? { ...d, places: [short(GINZA)] } : d.date === "2026-11-30" ? { date: d.date, start: "07:30", places: [short(HOTEL), short(AIRPORT)] } : d,
    );
  });

const okDiff = (r: ReturnType<typeof diffTripFile>) => {
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r;
};
const byKey = (entries: readonly DiffEntry[], key: string) => entries.find((e) => e.key === key);

describe("T07 資料庫中不同 id 的相同地點與清單", () => {
  it("檔案只保留其中一筆：另一筆標為重複、預設勾選刪除", () => {
    const s = tokyo();
    const r = okDiff(diffTripFile(s, fixedFile(s), { today, role: "owner" }));
    for (const [dup, keep] of [
      [AIRPORT_DUP, AIRPORT],
      [HOTEL_DUP, HOTEL],
      [GINZA_DUP, GINZA],
    ] as const) {
      const e = byKey(r.entries, `place:${short(dup)}`);
      expect(e).toMatchObject({ action: "remove", defaultSelected: true, duplicateOf: { id: short(keep) } });
    }
    expect(byKey(r.entries, `list:${short(LIST_DUP)}`)).toMatchObject({ action: "remove", defaultSelected: true, duplicateOf: { id: short(LIST) } });
    expect(r.selected).toEqual(expect.arrayContaining([`place:${short(AIRPORT_DUP)}`, `list:${short(LIST_DUP)}`]));
  });

  it("預訂關聯到刪除的重複地點時，改指向保留的那一筆", () => {
    const s = tokyo({ bookings: [flight(AIRPORT_DUP)] });
    const f = fixedFile(s);
    const booking = f.bookings[0];
    if (booking) booking.place = short(AIRPORT_DUP);
    const r = planTripFileApply(s, f, { selected: new Set(okDiff(diffTripFile(s, f, { today, role: "owner" })).selected), today, newId });
    expect(r.ok && r.plan.bookings.update).toEqual([{ ref: 0, id: FLIGHT, data: { item_id: AIRPORT } }]);
  });

  it("每日以 id 參照刪除的重複地點時，改為保留的那一筆", () => {
    const s = tokyo();
    const f = fixedFile(s);
    const day = f.days.find((d) => d.date === "2026-11-29");
    if (day) day.places = [short(GINZA_DUP)];
    const r = okDiff(diffTripFile(s, f, { today, role: "owner" }));
    expect(byKey(r.entries, "day:2026-11-29")?.fields[0]?.after).toBe("14:30 銀座中央通");
  });

  it("T05 未修改的匯出（兩筆都在檔案中）沒有差異，以警告列出重複的 id", () => {
    const s = tokyo();
    const r = okDiff(diffTripFile(s, exportTripFile(s), { today, role: "owner" }));
    expect(r.entries).toEqual([]);
    expect(r.warnings.filter((w) => w.code === "DUPLICATE_PLACE").map((w) => w.ids)).toEqual([
      [short(HOTEL), short(HOTEL_DUP)],
      [short(AIRPORT), short(AIRPORT_DUP)],
      [short(GINZA), short(GINZA_DUP)],
    ]);
    expect(r.warnings.find((w) => w.code === "DUPLICATE_LIST")?.ids).toEqual([short(LIST), short(LIST_DUP)]);
  });

  it("地址或 place_id 不同（不同分店）不算重複", () => {
    const s = tokyo({
      places: [place(GINZA, "銀座中央通", { address: "中央區銀座 1" }), place(GINZA_DUP, "銀座中央通", { address: "中央區銀座 8" })],
      days: tokyo().days.map((d) => ({ ...d, placements: [] })),
      checklists: [],
      bookings: [],
    });
    const r = okDiff(diffTripFile(s, exportTripFile(s), { today, role: "owner" }));
    expect(r.warnings).toEqual([]);
  });
});

describe("差異預覽與確認用同一份勾選計算", () => {
  it("預設勾選：預覽與確認都沒有 FLIGHT_BUFFER，11/30 不會放回舊的重複機場", () => {
    const s = tokyo();
    const f = fixedFile(s);
    const r = okDiff(diffTripFile(s, f, { today, role: "owner" }));
    expect(r.blocking).toEqual([]);
    expect(byKey(r.entries, "day:2026-11-30")?.fields[0]?.after).toBe("07:30 新宿華盛頓飯店（領取行李）、08:30 成田國際機場");
    const planned = planTripFileApply(s, f, { selected: new Set(r.selected), today, newId, requireChoices: true });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.plan.operations).toEqual(expect.arrayContaining([{ op: "remove_item", itemId: AIRPORT_DUP }]));
    expect(planned.plan.days.find((d) => d.date === "2026-11-30")?.placements.map((p) => p.itemId)).toEqual([HOTEL, AIRPORT]);
  });

  it("取消勾選刪除重複地點：預覽以這份勾選重算，顯示與確認相同的 FLIGHT_BUFFER", () => {
    const s = tokyo();
    const f = fixedFile(s);
    const first = okDiff(diffTripFile(s, f, { today, role: "owner" }));
    const selected = new Set(first.selected.filter((k) => k !== `place:${short(AIRPORT_DUP)}` && k !== `place:${short(HOTEL_DUP)}`));
    const known = new Set(first.entries.map((e) => e.key));
    const again = okDiff(diffTripFile(s, f, { today, role: "owner", selected, known }));
    expect(again.blocking.map((i) => i.code)).toEqual(["FLIGHT_BUFFER"]);
    expect(again.selected).not.toContain(`place:${short(AIRPORT_DUP)}`);
    const planned = planTripFileApply(s, f, { selected: new Set(again.selected), today, newId });
    expect(planned.ok ? [] : planned.issues.map((i) => i.code)).toEqual(["FLIGHT_BUFFER"]);
    expect(planned.ok ? null : planned.issues[0]?.message).toBe(again.blocking[0]?.message);
  });

  it("取消勾選某一天：該天仍列出（不勾選），之後的預覽保持不勾選", () => {
    const s = tokyo();
    const f = fixedFile(s);
    const first = okDiff(diffTripFile(s, f, { today, role: "owner" }));
    const known = new Set(first.entries.map((e) => e.key));
    const selected = new Set(first.selected.filter((k) => k !== "day:2026-11-30"));
    const again = okDiff(diffTripFile(s, f, { today, role: "owner", selected, known }));
    expect(byKey(again.entries, "day:2026-11-30")).toBeDefined();
    expect(again.selected).not.toContain("day:2026-11-30");
  });

  it("T20 套用修正後再匯入同一份檔案：不再出現已解決的問題", () => {
    const s = tokyo();
    const f = fixedFile(s);
    const r = okDiff(diffTripFile(s, f, { today, role: "owner" }));
    const planned = planTripFileApply(s, f, { selected: new Set(r.selected), today, newId });
    if (!planned.ok) throw new Error("套用失敗");
    const removed = new Set(planned.plan.operations.flatMap((o) => (o.op === "remove_item" ? [o.itemId] : [])));
    const stays = new Map(planned.plan.operations.flatMap((o) => (o.op === "update_item" && o.fields.suggested_stay_minutes ? [[o.itemId, o.fields.suggested_stay_minutes] as const] : [])));
    const after: FileState = {
      ...s,
      places: s.places.filter((p) => !removed.has(p.id)).map((p) => ({ ...p, stayMinutes: stays.get(p.id) ?? p.stayMinutes })),
      days: s.days.map((d) => {
        const next = planned.plan.days.find((x) => x.date === d.date);
        return next ? { ...d, placements: next.placements.map(({ itemId, start, end }) => ({ itemId, start, end })) } : { ...d, placements: d.placements.filter((p) => !removed.has(p.itemId)) };
      }),
      checklists: s.checklists.filter((c) => !planned.plan.checklists.removeLists.includes(c.id)),
    };
    const again = okDiff(diffTripFile(after, f, { today, role: "owner" }));
    expect(again.blocking).toEqual([]);
    expect(again.entries.filter((e) => e.section === "days" || e.action === "remove")).toEqual([]);
    expect(again.warnings.filter((w) => w.code === "DUPLICATE_PLACE")).toEqual([]);
  });
});

describe("T02、T03 檔案屬於另一個行程", () => {
  it("只報 OTHER_TRIP，附上檔案與目前行程的名稱、id、日期與修訂號，不再檢查其他欄位", () => {
    const s = tokyo();
    const f = edit(s, (x) => {
      x.trip = { id: "36d20f41", name: "0013 report", destination: null, start_date: "2026-12-28", end_date: "2027-01-01", timezone: "Asia/Tokyo" };
      x.revision = 3;
      x.fixed_activities = [];
      x.places.push({ id: "ffffffff", name: "不存在" });
      x.days = [{ date: "2026-12-28", start: null, places: ["ffffffff"] }];
    });
    const r = diffTripFile(s, f, { today, role: "owner" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.code)).toEqual(["OTHER_TRIP"]);
    expect(r.issues[0]?.trips).toEqual({
      file: { id: "36d20f41", name: "0013 report", start_date: "2026-12-28", end_date: "2027-01-01", revision: 3 },
      current: { id: short(TRIP), name: "東京自由行｜攝影、美食與購物", start_date: "2026-11-28", end_date: "2026-11-30", revision: 1 },
    });
    expect(r.issues[0]?.message).toContain("0013 report");
    expect(r.issues[0]?.message).toContain("東京自由行｜攝影、美食與購物");
    const report = validationReport({ issues: r.issues, warnings: [], revision: { file: 3, current: 1 } });
    expect(report.validation.errors).toEqual([
      expect.objectContaining({
        code: "OTHER_TRIP",
        file_trip: { id: "36d20f41", name: "0013 report", start_date: "2026-12-28", end_date: "2027-01-01", revision: 3 },
        current_trip: expect.objectContaining({ id: short(TRIP) }),
      }),
    ]);
  });
});

// 11/30：飯店 30 分鐘，接著機場；報到 13:00
const flightDay = (overrides: Partial<FileState>, places: TripFileData["days"][number]["places"], start: string) => {
  const s = tokyo({ places: [place(HOTEL, "新宿華盛頓飯店（領取行李）", { stayMinutes: 30 }), place(AIRPORT, "成田國際機場", { stayMinutes: 120 })], checklists: [], ...overrides });
  const f = edit({ ...s, days: s.days.map((d) => ({ ...d, placements: [] })) }, (x) => {
    x.days = x.days.map((d) => (d.date === "2026-11-30" ? { date: d.date, start, places } : d));
  });
  return { s: { ...s, days: s.days.map((d) => ({ ...d, placements: [] })) }, f };
};

describe("T09–T12 航班報到與機場", () => {
  it("T09 航班預訂關聯機場：機場造訪接報到不加 45 分鐘（11:00–13:00 排得下）", () => {
    const { s, f } = flightDay({ bookings: [flight(AIRPORT)] }, [short(HOTEL), short(AIRPORT)], "10:00");
    const r = okDiff(diffTripFile(s, f, { today, role: "owner" }));
    expect(r.blocking).toEqual([]);
    expect(byKey(r.entries, "day:2026-11-30")?.fields[0]?.after).toBe("10:00 新宿華盛頓飯店（領取行李）、11:00 成田國際機場");
  });

  it("T09 關聯機場的航班不把機場固定在起飛時間", () => {
    const { s, f } = flightDay({ bookings: [flight(AIRPORT)] }, [short(AIRPORT)], "09:00");
    const r = planTripFileApply(s, f, { selected: "all", today, newId });
    expect(r.ok && r.plan.days.find((d) => d.date === "2026-11-30")?.placements).toEqual([{ itemId: AIRPORT, start: "09:00", end: "11:00", name: "成田國際機場" }]);
  });

  it("T10、T12 航班沒有關聯地點：報到前要留 45 分鐘，排不下時列出最晚離開時間與交通加緩衝", () => {
    const { s, f } = flightDay({ bookings: [flight(null)] }, [short(HOTEL), short(AIRPORT)], "10:00");
    const r = okDiff(diffTripFile(s, f, { today, role: "owner" }));
    expect(r.blocking.map((i) => i.code)).toEqual(["FLIGHT_BUFFER"]);
    expect(r.blocking[0]?.detail).toMatchObject({ date: "2026-11-30", arrive: "11:00", leave: "13:00", fixedGap: 45, latestLeave: "12:15", over: 45 });
    const report = validationReport({ issues: r.blocking, warnings: [], revision: r.revision });
    expect(report.validation.errors[0]).toMatchObject({ code: "FLIGHT_BUFFER", latest_leave: "12:15", fixed_gap_minutes: 45, travel_source: "default" });
  });

  it("T11 沒有排機場造訪：前一站到機場的交通（成員輸入 90 分鐘）加 15 分鐘緩衝", () => {
    const { s, f } = flightDay(
      {
        bookings: [flight(AIRPORT)],
        gap: (from, to) => (from === HOTEL && to === AIRPORT ? 90 : 30),
        legSource: (from, to) => (from === HOTEL && to === AIRPORT ? "user" : null),
      },
      [short(HOTEL)],
      "11:00",
    );
    const r = okDiff(diffTripFile(s, f, { today, role: "owner" }));
    expect(r.blocking[0]?.detail).toMatchObject({ latestLeave: "11:15", fixedGap: 105, leave: "11:30" });
    const ok = flightDay({ bookings: [flight(AIRPORT)], gap: (from, to) => (from === HOTEL && to === AIRPORT ? 90 : 30) }, [short(HOTEL)], "10:45");
    expect(okDiff(diffTripFile(ok.s, ok.f, { today, role: "owner" })).blocking).toEqual([]);
  });

  it("checkDay：機場造訪接關聯的報到不提示 fixed_buffer；沒有關聯時提示", () => {
    const day = {
      date: "2026-11-30",
      zone_ids: [],
      backups: [],
      unplaced: [],
      entries: [
        { kind: "item" as const, item_id: AIRPORT, category: "flexible" as const, start: "11:00", end: "13:00", travel_minutes_before: 0, movable_from: "11:00", movable_to: "13:00" },
        { kind: "fixed" as const, name: "回程 BR197 報到（15:00 起飛）", start: "13:00", end: "23:59" },
      ],
    };
    const items = [
      {
        id: AIRPORT,
        name_zh: "成田國際機場",
        type: "attraction" as const,
        availability: [],
        reservation_requirement: "none" as const,
        weather_dependency: "low" as const,
        suggested_stay_minutes: 120,
        priority: 3,
        zone_id: null,
        candidate_role: "primary" as const,
        verification_status: "user_confirmed" as const,
        score_time_slot_dependency: 3,
      },
    ];
    const input = { baseline, items, segment: () => null };
    expect(checkDay(day, input).map((i) => i.check)).toContain("fixed_buffer");
    expect(checkDay(day, { ...input, fixedPlace: (_date: string, name: string) => (name.startsWith("回程 BR197 報到") ? AIRPORT : null) }).map((i) => i.check)).not.toContain("fixed_buffer");
  });
});

describe("T18 同一地點不重複加入預設交通", () => {
  it("同一天連續兩次造訪同一個地點：沒有交通資料時不加交通", () => {
    const { s, f } = flightDay({ bookings: [] }, [short(HOTEL), { place: short(HOTEL), note: "寄放行李" }], "09:00");
    const r = okDiff(diffTripFile(s, f, { today, role: "owner" }));
    expect(byKey(r.entries, "day:2026-11-30")?.fields[0]?.after).toBe("09:00 新宿華盛頓飯店（領取行李）、09:30 新宿華盛頓飯店（領取行李）（寄放行李）");
  });
});

describe("schedule：計算的修訂號與交通來源", () => {
  it("schedule 標示計算時的 revision；每段交通有來源（user、estimate、default、same_place）；關聯機場的報到附地點", () => {
    const s = tokyo({
      places: [place(HOTEL, "新宿華盛頓飯店（領取行李）", { stayMinutes: 30 }), place(AIRPORT, "成田國際機場", { stayMinutes: 120 }), place(MEIJI, "明治神宮")],
      checklists: [],
      bookings: [flight(AIRPORT)],
      days: [
        { date: "2026-11-28", status: "draft", placements: [] },
        { date: "2026-11-29", status: "draft", placements: [] },
        {
          date: "2026-11-30",
          status: "draft",
          placements: [
            { itemId: MEIJI, start: "07:00", end: "08:00" },
            { itemId: HOTEL, start: "08:50", end: "09:20" },
            { itemId: AIRPORT, start: "11:00", end: "13:00" },
          ],
        },
      ],
      gap: (from, to) => (from === MEIJI && to === HOTEL ? 50 : from === HOTEL && to === AIRPORT ? 100 : 30),
      legSource: (from, to) => (from === MEIJI && to === HOTEL ? "user" : from === HOTEL && to === AIRPORT ? "estimate" : null),
    });
    const schedule = exportTripFile(s).schedule as { revision: number; days: Array<{ date: string; entries: unknown[] }> };
    expect(schedule.revision).toBe(1);
    expect(schedule.days.find((d) => d.date === "2026-11-30")?.entries).toEqual([
      { place: short(MEIJI), name: "明治神宮", arrive: "07:00", leave: "08:00", travel_minutes: 50, travel_mode: null, travel_source: "user" },
      { place: short(HOTEL), name: "新宿華盛頓飯店（領取行李）", arrive: "08:50", leave: "09:20", travel_minutes: 100, travel_mode: null, travel_source: "estimate" },
      { place: short(AIRPORT), name: "成田國際機場", arrive: "11:00", leave: "13:00", travel_minutes: 0, travel_mode: null, travel_source: "same_place" },
      { fixed: "回程 BR197 報到（15:00 起飛）", start: "13:00", end: "23:59", buffer_minutes: 120, place: short(AIRPORT) },
    ]);
  });
});
