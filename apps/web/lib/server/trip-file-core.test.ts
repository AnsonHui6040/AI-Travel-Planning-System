import { exportTripFile, type FileState } from "@atps/core";
import { describe, expect, it, vi } from "vitest";
import { stringifyTripFile } from "../trip-file-text";
import type { EditContext } from "./item-edit-core";
import { confirmTripFile, previewTripFile, TripFileStoreError, type ApplyArgs, type TripFileDeps, type TripFileLoaded } from "./trip-file-core";

// 決策 0012：設定檔匯入的 Server Action 邏輯。伺服器重新解析與計算、只套用勾選的項目；
// 鎖定前直接寫入，鎖定後 Owner 直接套用、Companion 成為提案；預約碼省略表示不變

const TRIP = "aaaaaaaa-0000-4000-8000-000000000000";
const A = "a1000000-0000-4000-8000-000000000001";
const B = "b2000000-0000-4000-8000-000000000002";
const BK = "d4000000-0000-4000-8000-000000000004";

function loaded(status: "planning" | "locked", role: "owner" | "companion" | "viewer" = "owner"): TripFileLoaded {
  const dayStatus = status === "locked" ? "approved" : "draft";
  const state: FileState = {
    trip: { id: TRIP, name: "東京", destination: null, timezone: "Asia/Tokyo", status },
    baseline: {
      start_date: "2026-12-10",
      end_date: "2026-12-10",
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
    },
    places: [A, B].map((id, k) => ({
      id,
      name: k === 0 ? "淺草寺" : "晴空塔",
      type: "attraction" as const,
      mapsUrl: null,
      placeId: null,
      stayMinutes: 60,
      availability: [],
      area: null,
      reservation: "none" as const,
      note: null,
      sourceUrl: null,
      checkedAt: null,
      filledBy: "user" as const,
    })),
    days: [{ date: "2026-12-10", status: dayStatus, placements: [{ itemId: A, start: "09:00", end: "10:00" }] }],
    bookings: [{ id: BK, kind: "restaurant", title: "壽司", starts_at: "2026-12-10T10:00:00.000Z", ends_at: null, timezone: "Asia/Tokyo", location: null, note: null, item_id: null }],
    checklists: [],
    gap: () => 30,
  };
  const edit: EditContext = {
    tripStatus: status,
    baseVersion: 7,
    canEdit: role !== "viewer",
    role: role === "viewer" ? null : role,
    manualSchedule: false,
    dates: ["2026-12-10"],
    days: [{ date: "2026-12-10", status: dayStatus, placements: [{ itemId: A, start: "09:00", end: "10:00" }] }],
    items: [
      { id: A, name_zh: "淺草寺", scheduled_date: status === "locked" ? "2026-12-10" : null, suggested_stay_minutes: 60 },
      { id: B, name_zh: "晴空塔", scheduled_date: null, suggested_stay_minutes: 60 },
    ],
  };
  return { state, edit, role, codes: new Map([[BK, "OLD-CODE"]]) };
}

function deps(l: TripFileLoaded, apply = vi.fn(async (_t: string, _a: ApplyArgs) => {})): TripFileDeps & { apply: typeof apply } {
  let count = 0;
  return {
    getUser: async () => ({ id: "u" }),
    checkRateLimit: async () => true,
    load: async () => l,
    apply,
    warnings: async () => [],
    newId: () => `00000000-0000-4000-8000-${String((count += 1)).padStart(12, "0")}`,
    today: () => "2026-12-02",
    logError: vi.fn(),
  };
}

const fileText = (l: TripFileLoaded, edit: (text: string) => string = (t) => t) => edit(stringifyTripFile(exportTripFile(l.state)));

describe("預覽", () => {
  it("未修改的檔案：沒有差異", async () => {
    const l = loaded("planning");
    expect(await previewTripFile(deps(l), { tripId: TRIP, text: fileText(l) })).toEqual({
      state: "ok",
      entries: [],
      baseVersion: 7,
      mode: "none",
      warnings: [],
      report: null,
      blocking: [],
      selected: [],
    });
  });

  it("格式錯誤：只回傳行號與欄位的說明，不寫入", async () => {
    const l = loaded("planning");
    const d = deps(l);
    const text = fileText(l, (t) => t.replace("places:", "places:\n  - name: \"新店\"\n    type: \"restaurant\"\n    maps_url: \"http://maps.google.com/?q=a\""));
    const r = await previewTripFile(d, { tripId: TRIP, text });
    expect(r.state).toBe("invalid");
    expect(r.state === "invalid" && r.issues[0]).toMatch(/^第 \d+ 行，places 第 1 筆 的 maps_url：連結只接受 https 的 Google Maps 網址/);
    expect(d.apply).not.toHaveBeenCalled();
  });

  it("Viewer 不能匯入", async () => {
    const l = loaded("planning", "viewer");
    expect(await previewTripFile(deps(l), { tripId: TRIP, text: fileText(l) })).toEqual({ state: "error", message: "只有 Owner 與 Companion 可以匯入" });
  });
});

describe("確認", () => {
  const addNote = (t: string) => {
    const at = t.indexOf('name: "晴空塔"');
    return t.slice(0, at) + t.slice(at).replace("note: null", 'note: "傍晚去"');
  };

  it("鎖定前：直接寫入（一個批次），帶上畫面上的自動草案", async () => {
    const l = loaded("planning");
    const d = deps(l);
    const text = fileText(l, addNote);
    const preview = await previewTripFile(d, { tripId: TRIP, text });
    expect(preview).toMatchObject({ state: "ok", mode: "direct", entries: [{ key: "place:b2000000", action: "change" }] });
    const r = await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: ["place:b2000000"] });
    expect(r).toEqual({ ok: true, mode: "direct", message: "已套用 1 項", warnings: [] });
    const args = d.apply.mock.calls[0]?.[1];
    expect(args).toMatchObject({ mode: "direct", baseVersion: 7, change: { operations: [{ op: "update_item", itemId: B, fields: { note: "傍晚去" } }] } });
    expect(args?.draft).toEqual([{ itemId: A, date: "2026-12-10", start: "09:00", end: "10:00" }]);
  });

  it("鎖定後：Owner 直接套用（一筆 Change Log）、Companion 成為提案", async () => {
    const owner = loaded("locked", "owner");
    const d1 = deps(owner);
    const text = fileText(owner, addNote);
    expect(await confirmTripFile(d1, { tripId: TRIP, text, baseVersion: 7, selected: ["place:b2000000"] })).toMatchObject({ ok: true, mode: "applied" });
    expect(d1.apply.mock.calls[0]?.[1].change).toMatchObject({ summary: "匯入設定檔", operations: [{ op: "update_item" }] });
    const companion = loaded("locked", "companion");
    const d2 = deps(companion);
    expect(await confirmTripFile(d2, { tripId: TRIP, text, baseVersion: 7, selected: ["place:b2000000"] })).toMatchObject({ ok: true, mode: "proposal", message: "已送出提案（1 項），批准後生效" });
  });

  it("只套用勾選的項目；沒有勾選時不寫入", async () => {
    const l = loaded("planning");
    const d = deps(l);
    const text = fileText(l, addNote);
    expect(await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: [] })).toEqual({ ok: false, message: "沒有勾選要套用的項目" });
    expect(await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: ["place:unknown"] })).toEqual({ ok: false, message: "沒有勾選要套用的項目" });
    expect(d.apply).not.toHaveBeenCalled();
  });

  it("行程版本已變更：不寫入", async () => {
    const l = loaded("planning");
    const d = deps(l);
    expect(await confirmTripFile(d, { tripId: TRIP, text: fileText(l, addNote), baseVersion: 6, selected: ["place:b2000000"] })).toEqual({ ok: false, message: "行程剛被修改，請重新匯入檔案" });
    const failing = deps(l, vi.fn(async () => { throw new TripFileStoreError("stale"); }));
    expect(await confirmTripFile(failing, { tripId: TRIP, text: fileText(l, addNote), baseVersion: 7, selected: ["place:b2000000"] })).toEqual({ ok: false, message: "行程剛被修改，請重新匯入檔案" });
  });

  it("Companion 不能修改行程設定（差異中為不能套用，送出時忽略）", async () => {
    const l = loaded("planning", "companion");
    const d = deps(l);
    const text = fileText(l, (t) => t.replace('name: "東京"', 'name: "東京冬天"'));
    const preview = await previewTripFile(d, { tripId: TRIP, text });
    expect(preview.state === "ok" && preview.entries[0]).toMatchObject({ key: "trip", disabled: "只有 Owner 可以修改行程設定" });
    expect(await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: ["trip"] })).toEqual({ ok: false, message: "沒有勾選要套用的項目" });
  });

  it("預約碼：省略表示不變；檔案中寫了不同的值才更新，差異只顯示「已更新」", async () => {
    const l = loaded("planning");
    const d = deps(l);
    const unchanged = await previewTripFile(d, { tripId: TRIP, text: fileText(l) });
    expect(unchanged.state === "ok" && unchanged.entries).toEqual([]);
    const text = fileText(l, (t) => t.replace('title: "壽司"', 'title: "壽司"\n    confirmation_code: "NEW-1"'));
    const preview = await previewTripFile(d, { tripId: TRIP, text });
    expect(preview.state === "ok" && preview.entries).toEqual([
      expect.objectContaining({ key: "booking:d4000000", fields: [{ field: "confirmation", before: "已填寫", after: "已更新" }] }),
    ]);
    expect(JSON.stringify(preview)).not.toContain("NEW-1");
    await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: ["booking:d4000000"] });
    expect(d.apply.mock.calls[0]?.[1]).toMatchObject({ mode: "none", bookings: { update: [{ id: BK, data: { confirmation_code: "NEW-1" } }] } });
  });

  it("新預訂含預約碼時一併寫入", async () => {
    const l = loaded("planning");
    const d = deps(l);
    const text = fileText(l, (t) => t.replace("bookings:", 'bookings:\n  - kind: "ticket"\n    title: "門票"\n    start: "2026-12-10 15:00"\n    confirmation_code: "T-9"'));
    const r = await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: ["booking:new:0"] });
    expect(r.ok).toBe(true);
    expect(d.apply.mock.calls[0]?.[1].bookings.insert).toEqual([
      expect.objectContaining({ kind: "ticket", title: "門票", starts_at: "2026-12-10T06:00:00.000Z", timezone: "Asia/Tokyo", confirmation_code: "T-9" }),
    ]);
  });
});

describe("可能重複（決策 0013 A）", () => {
  // AI 把晴空塔的 id 弄丟、又加了內容（只有名稱相同）
  const dropId = (t: string) => {
    const dropped = t.replace(/- id: "b2000000"\n(\s+)name: "晴空塔"/, '- name: "晴空塔"');
    const at = dropped.indexOf('- name: "晴空塔"');
    return dropped.slice(0, at) + dropped.slice(at).replace("note: null", 'note: "傍晚去"');
  };

  it("預覽標示可能重複；沒有選擇時不能套用", async () => {
    const l = loaded("planning");
    const d = deps(l);
    const text = fileText(l, dropId);
    const preview = await previewTripFile(d, { tripId: TRIP, text });
    expect(preview.state).toBe("ok");
    const entry = preview.state === "ok" ? preview.entries.find((e) => e.match) : undefined;
    expect(entry).toMatchObject({ key: "place:new:1", match: { candidates: [{ id: "b2000000", name: "晴空塔" }], choice: null } });
    const r = await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: ["place:new:1"] });
    expect(r).toEqual({ ok: false, message: "有可能重複的項目尚未選擇更新或新增" });
    expect(d.apply).not.toHaveBeenCalled();
  });

  it("選擇更新：沿用已有地點的 id，不新增、不刪除", async () => {
    const l = loaded("planning");
    const d = deps(l);
    const text = fileText(l, dropId);
    const choices = { "place:new:1": "b2000000" };
    const preview = await previewTripFile(d, { tripId: TRIP, text, choices });
    expect(preview.state === "ok" && preview.entries.find((e) => e.key === "place:new:1")).toMatchObject({ action: "change", match: { choice: "b2000000" } });
    const r = await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: ["place:new:1"], choices });
    expect(r).toMatchObject({ ok: true });
    const ops = d.apply.mock.calls[0]?.[1].change;
    expect(ops).toEqual({ operations: [{ op: "update_item", itemId: B, fields: { note: "傍晚去" } }] });
  });

  it("不合法的選擇值被忽略", async () => {
    const l = loaded("planning");
    const text = fileText(l, dropId);
    const preview = await previewTripFile(deps(l), { tripId: TRIP, text, choices: { "place:new:1": "'; drop table" } });
    expect(preview.state === "ok" && preview.entries.find((e) => e.key === "place:new:1")?.match?.choice).toBeNull();
  });
});

describe("驗證報告（決策 0013 C）", () => {
  it("檔案錯誤：回傳交給對話 AI 的報告（status failed、代碼、行號）", async () => {
    const l = loaded("planning");
    const text = fileText(l, (t) => t.replace('id: "b2000000"', 'id: "99999999"'));
    const r = await previewTripFile(deps(l), { tripId: TRIP, text });
    expect(r.state).toBe("invalid");
    if (r.state !== "invalid") return;
    expect(r.report).toMatch(/^validation:\n {2}status: "failed"/);
    expect(r.report).toContain('code: "UNKNOWN_ID"');
    expect(r.report).toMatch(/line: \d+/);
  });

  it("YAML 格式錯誤也有報告", async () => {
    const l = loaded("planning");
    const r = await previewTripFile(deps(l), { tripId: TRIP, text: "version: 1\ntrip: [\n" });
    expect(r.state === "invalid" && r.report).toContain('code: "INVALID_YAML"');
  });

  it("較舊的修訂：差異可以套用，但有 needs_review 的報告與警告；勾選刪除時要另外確認", async () => {
    const l = loaded("planning");
    l.state.trip.revision = 5;
    const text = fileText(l, (t) => t.replace("revision: 5", "revision: 3").replace(/\n\s+- id: "b2000000"[\s\S]*?min_stay_minutes: null(?=\n)/, ""));
    const d = deps(l);
    const r = await previewTripFile(d, { tripId: TRIP, text });
    expect(r.state).toBe("ok");
    if (r.state !== "ok") return;
    expect(r.warnings).toEqual([expect.stringContaining("第 3 版")]);
    expect(r.report).toContain('status: "needs_review"');
    const blocked = await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: ["place:b2000000"] });
    expect(blocked).toEqual({ ok: false, message: expect.stringContaining("比目前的行程舊") });
    expect(d.apply).not.toHaveBeenCalled();
    const ok = await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: ["place:b2000000"], staleConfirmed: true });
    expect(ok).toMatchObject({ ok: true });
  });

  it("沒有問題時沒有報告", async () => {
    const l = loaded("planning");
    l.state.trip.revision = 5;
    const r = await previewTripFile(deps(l), { tripId: TRIP, text: fileText(l) });
    expect(r).toMatchObject({ state: "ok", entries: [], report: null, warnings: [] });
  });
});

// 五日 YAML 匯入測試報告的 P0 修正：預覽與確認用同一份勾選；資料庫中的重複地點；行程不符只報一項
describe("預覽與確認用同一份勾選（T16、T20）", () => {
  const A2 = "a2000000-0000-4000-8000-000000000009";
  const FLIGHT = "f7000000-0000-4000-8000-000000000007";
  // 0013 之前留下的重複淺草寺排在報到前；12/10 15:00 起飛（報到 13:00）
  function withDuplicate(): TripFileLoaded {
    const l = loaded("planning");
    const first = l.state.places[0];
    if (!first) throw new Error("沒有地點");
    l.state.places.push({ ...first, id: A2, stayMinutes: 150 });
    l.state.bookings.push({ id: FLIGHT, kind: "flight", title: "BR197", starts_at: "2026-12-10T06:00:00.000Z", ends_at: "2026-12-10T10:00:00.000Z", timezone: "Asia/Tokyo", location: null, note: null, item_id: null, buffer_minutes: null });
    const day = l.state.days[0];
    if (day) day.placements = [{ itemId: A, start: "09:00", end: "10:00" }, { itemId: A2, start: "10:30", end: "13:00" }];
    l.edit.days = l.state.days.map((d) => ({ ...d }));
    l.edit.items.push({ id: A2, name_zh: "淺草寺", scheduled_date: null, suggested_stay_minutes: 150 });
    return l;
  }
  // 修改後的檔案：刪除重複的淺草寺，12/10 只去淺草寺與晴空塔
  const fixed = (l: TripFileLoaded) =>
    fileText(l, (t) =>
      t
        .replace(/\n\s+- id: "a2000000"[\s\S]*?min_stay_minutes: null(?=\n)/, "")
        .replace(/places:\n\s+- "a1000000"\n\s+- "a2000000"/, 'places:\n      - "a1000000"\n      - "b2000000"'),
    );

  it("預設勾選刪除重複的地點：預覽沒有問題，確認寫入同一份結果", async () => {
    const l = withDuplicate();
    const d = deps(l);
    const text = fixed(l);
    const preview = await previewTripFile(d, { tripId: TRIP, text });
    expect(preview.state).toBe("ok");
    if (preview.state !== "ok") return;
    expect(preview.blocking).toEqual([]);
    expect(preview.entries.find((e) => e.key === "place:a2000000")).toMatchObject({ action: "remove", duplicateOf: { id: "a1000000" } });
    expect(preview.selected).toContain("place:a2000000");
    const r = await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: preview.selected });
    expect(r).toMatchObject({ ok: true });
    const ops = (d.apply.mock.calls[0]?.[1].change as { operations: Array<{ op: string; itemId: string }> }).operations;
    expect(ops).toEqual(expect.arrayContaining([{ op: "remove_item", itemId: A2 }]));
  });

  it("取消勾選刪除：預覽以這份勾選重算並回報 FLIGHT_BUFFER；確認同一份勾選時不寫入", async () => {
    const l = withDuplicate();
    const d = deps(l);
    const text = fixed(l);
    const first = await previewTripFile(d, { tripId: TRIP, text });
    if (first.state !== "ok") throw new Error("預覽失敗");
    const selected = first.selected.filter((k) => k !== "place:a2000000");
    const again = await previewTripFile(d, { tripId: TRIP, text, selected, known: first.entries.map((e) => e.key) });
    expect(again.state).toBe("ok");
    if (again.state !== "ok") return;
    expect(again.blocking).toEqual([expect.stringContaining("BR197 報到")]);
    expect(again.report).toContain('status: "failed"');
    expect(again.report).toContain('code: "FLIGHT_BUFFER"');
    const r = await confirmTripFile(d, { tripId: TRIP, text, baseVersion: 7, selected: again.selected });
    expect(r).toEqual({ ok: false, message: again.blocking[0] });
    expect(d.apply).not.toHaveBeenCalled();
  });
});

describe("檔案屬於另一個行程（T02、T03）", () => {
  it("只回傳 OTHER_TRIP（兩個行程的名稱、id、日期），報告附 file_trip 與 current_trip", async () => {
    const l = loaded("planning");
    const text = fileText(l, (t) => t.replace('id: "aaaaaaaa"', 'id: "36d20f41"').replace('name: "東京"', 'name: "0013 report"').replace('id: "b2000000"', 'id: "99999999"'));
    const r = await previewTripFile(deps(l), { tripId: TRIP, text });
    expect(r.state).toBe("invalid");
    if (r.state !== "invalid") return;
    expect(r.issues).toEqual([expect.stringMatching(/另一個行程「0013 report」.*目前的行程是「東京」/)]);
    expect(r.report).toContain("file_trip:");
    expect(r.report).toContain('current_trip:');
    expect(r.report).not.toContain("UNKNOWN_ID");
  });
});
