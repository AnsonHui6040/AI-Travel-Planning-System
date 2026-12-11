import { beforeEach, describe, expect, it, vi } from "vitest";
import { exportTripFile } from "@atps/core";
import { stringifyTripFile } from "../trip-file-text";

vi.mock("server-only", () => ({}));
vi.mock("./supabase", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("./item-edit", () => ({
  loadEditContext: vi.fn(async () => ({
    tripStatus: "planning",
    baseVersion: 1,
    canEdit: true,
    role: "owner",
    manualSchedule: false,
    dates: ["2027-03-01"],
    days: [{ date: "2027-03-01", status: "draft", placements: [] }],
    items: [],
  })),
}));

import { loadTripFileContext } from "./trip-file-state";
import type { ServerAccess } from "./session-access";

// S-07：設定檔狀態（匯出、MCP export_trip_file）的自由文字要移除成員的全名、電話、電子郵件。
// MCP 的 OAuth token 呼叫不了 list_trip_sensitive_fields（42501），已知值改由注入的提供者取得；提供者失敗時 fail closed

const TRIP = "aaaaaaaa-0000-4000-8000-000000000000";
const USER = "c0000000-0000-4000-8000-00000000000a";
const ITEM = "a1000000-0000-4000-8000-000000000001";

// 載入成功才繼續；null 代表載入器判定沒有權限或基線未確認
async function loadOk(access: ServerAccess) {
  const ctx = await loadTripFileContext(TRIP, access);
  if (!ctx) throw new Error("載入器回 null");
  return ctx;
}

const baseline = {
  start_date: "2027-03-01",
  end_date: "2027-03-01",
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

const itemRow = {
  id: ITEM,
  name_zh: "淺草寺",
  type: "attraction",
  maps_url: null,
  place_id: null,
  address: "東京都台東區",
  coord_lat: null,
  coord_lng: null,
  coord_fetched_at: null,
  suggested_stay_minutes: 60,
  availability: [],
  area: "淺草",
  reservation_requirement: "none",
  note: "請陳美華幫忙訂位，電話 +886 912-345-678",
  source_url: null,
  checked_at: null,
  filled_by: "user",
  visit_of: null,
  visit_note: null,
  place_priority: "preferred",
  min_stay_minutes: null,
  created_at: "2027-01-01T00:00:00Z",
};

// 只模擬 loadTripFileContext 用到的查詢鏈：每個方法回傳自己，await 得到列表，maybeSingle 得到單筆
function fakeSession(rpcResult: { data: unknown; error: { message: string } | null } = { data: [], error: null }) {
  const single: Record<string, unknown> = {
    trips: { id: TRIP, name: "東京五日", destination: "東京", timezone: "Asia/Tokyo", status: "planning", revision: 3 },
    trip_members: { role: "owner" },
    trip_baselines: { data: baseline, confirmed_at: "2027-01-01T00:00:00Z" },
  };
  const lists: Record<string, unknown[]> = { itinerary_items: [itemRow] };
  const from = vi.fn((table: string) => {
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "order", "limit"]) chain[method] = () => chain;
    chain.maybeSingle = async () => ({ data: single[table] ?? null, error: null });
    chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: lists[table] ?? [], error: null });
    return chain;
  });
  const rpc = vi.fn(async () => rpcResult);
  return { session: { from, rpc } as unknown as ServerAccess["session"], rpc };
}

describe("loadTripFileContext：個資移除", () => {
  beforeEach(() => vi.clearAllMocks());

  it("MCP：以注入的已知值移除項目備註中的成員全名與電話", async () => {
    const { session, rpc } = fakeSession();
    const known = vi.fn(async () => ["陳美華", "+886 912-345-678"]);
    const ctx = await loadOk({ session, userId: USER, knownSensitiveValues: known });
    expect(known).toHaveBeenCalledWith(TRIP);
    // 不呼叫 OAuth token 無法執行的函式
    expect(rpc).not.toHaveBeenCalled();
    const yaml = stringifyTripFile(exportTripFile(ctx.state));
    expect(yaml).not.toContain("陳美華");
    expect(yaml).not.toContain("912-345-678");
    expect(yaml).toContain("請〔已移除姓名〕幫忙訂位");
  });

  it("MCP：項目名稱與行程名稱也以注入的已知值移除", async () => {
    const { session } = fakeSession();
    const ctx = await loadOk({ session, userId: USER, knownSensitiveValues: async () => ["淺草寺", "東京五日"] });
    expect(ctx.state.places[0]?.name).not.toContain("淺草寺");
    expect(ctx.state.trip.name).not.toContain("東京五日");
  });

  it("MCP：注入的提供者失敗時整個載入失敗（fail closed），不以空值送出", async () => {
    const { session, rpc } = fakeSession();
    const known = vi.fn(async () => {
      throw new Error("讀取敏感欄位失敗");
    });
    await expect(loadTripFileContext(TRIP, { session, userId: USER, knownSensitiveValues: known })).rejects.toThrow("讀取敏感欄位失敗");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("App：沒有提供者時以本人 session 的 list_trip_sensitive_fields 取已知值，行為不變", async () => {
    const { session, rpc } = fakeSession({
      data: [{ user_id: USER, field: "full_name", value: "陳美華", share_ai: false, share_members: true, share_viewers: false }],
      error: null,
    });
    const ctx = await loadOk({ session, userId: USER });
    expect(rpc).toHaveBeenCalledWith("list_trip_sensitive_fields", { p_trip: TRIP });
    expect(ctx.state.places[0]?.note).not.toContain("陳美華");
    expect(ctx.state.places[0]?.note).toContain("〔已移除姓名〕");
  });

  it("App：讀取已知值失敗時略過（沿用既有行為），電話與電子郵件仍以規則移除", async () => {
    const { session } = fakeSession({ data: null, error: { message: "boom" } });
    const ctx = await loadOk({ session, userId: USER });
    expect(ctx.state.places[0]?.note).not.toContain("912-345-678");
    // 沒有已知值時，全名無法以規則辨識，維持原文
    expect(ctx.state.places[0]?.note).toContain("陳美華");
  });
});
