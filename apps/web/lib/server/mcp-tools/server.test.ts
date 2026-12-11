import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer, listTripsForMcp, type McpLoaders, type McpSession } from "./index";
import { makeScrub } from "../scrub-core";
import { ITEM_A, ITEM_B, TRIP, fileContext, okDayView, okProposalsView } from "./fixtures";

const USER = "00000000-0000-0000-0000-00000000000a";

// 只模擬 listTripsForMcp 用到的查詢鏈：from().select().eq() 回傳資料
function fakeSession(result: { data: unknown; error: { message: string } | null }) {
  const eq = vi.fn(async () => result);
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { session: { from } as unknown as McpSession, from, select, eq };
}

const memberRow = {
  role: "owner",
  trips: { id: "t1", name: "東京五日", destination: "東京", start_date: "2027-03-01", end_date: "2027-03-05", status: "planning" },
};

function loaders(over: Partial<McpLoaders> = {}): McpLoaders {
  return {
    loadDay: vi.fn(async () => okDayView()),
    loadFile: vi.fn(async () => fileContext()),
    loadProposals: vi.fn(async () => okProposalsView()),
    // 預設沒有已知值：只以規則移除電話與電子郵件
    loadScrub: vi.fn(async () => makeScrub([])),
    ...over,
  };
}

async function connect(over: { loaders?: Partial<McpLoaders>; session?: McpSession; logError?: (m: string) => void } = {}) {
  const session = over.session ?? fakeSession({ data: [memberRow], error: null }).session;
  const l = loaders(over.loaders);
  const server = createMcpServer({ session, userId: USER, loaders: l, ...(over.logError ? { logError: over.logError } : {}) });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return { result, text: content[0]?.text ?? "", isError: result.isError === true, structured: result.structuredContent as Record<string, unknown> | undefined };
  };
  return { client, call, loaders: l };
}

describe("listTripsForMcp", () => {
  it("以本人編號讀取 trip_members 並攤平成行程列", async () => {
    const { session, from, select, eq } = fakeSession({ data: [memberRow], error: null });
    const rows = await listTripsForMcp(session, USER);
    expect(from).toHaveBeenCalledWith("trip_members");
    expect(select).toHaveBeenCalledWith(expect.stringContaining("trips(id, name, destination, start_date, end_date, status)"));
    expect(eq).toHaveBeenCalledWith("user_id", USER);
    expect(rows).toEqual([
      { id: "t1", name: "東京五日", destination: "東京", start_date: "2027-03-01", end_date: "2027-03-05", status: "planning", role: "owner" },
    ]);
  });

  it("略過沒有行程資料的列，也接受陣列形式的關聯", async () => {
    const { session } = fakeSession({
      data: [{ role: "viewer", trips: null }, { role: "companion", trips: [memberRow.trips] }],
      error: null,
    });
    const rows = await listTripsForMcp(session, USER);
    expect(rows.map((r) => [r.id, r.role])).toEqual([["t1", "companion"]]);
  });

  it("查詢錯誤時丟出訊息，不帶資料庫細節", async () => {
    const { session } = fakeSession({ data: null, error: { message: "secret detail" } });
    await expect(listTripsForMcp(session, USER)).rejects.toThrow("讀取行程失敗");
  });
});

describe("createMcpServer", () => {
  it("註冊五個工具，全部標示唯讀", async () => {
    const { client } = await connect();
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual(["check_day", "export_trip_file", "get_trip", "list_proposals", "list_trips"]);
    for (const tool of tools.tools) expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
    await client.close();
  });

  it("list_trips 回傳 JSON 文字與 structuredContent", async () => {
    const { client, call } = await connect();
    const { text, structured } = await call("list_trips");
    const expected = { trips: [{ id: "t1", name: "東京五日", destination: "東京", start_date: "2027-03-01", end_date: "2027-03-05", status: "planning", role: "owner" }] };
    expect(JSON.parse(text)).toEqual(expected);
    expect(structured).toEqual(expected);
    await client.close();
  });

  it("list_trips 讀取失敗時回 isError，不外洩細節", async () => {
    const { client, call } = await connect({ session: fakeSession({ data: null, error: { message: "secret detail" } }).session });
    const { isError, text } = await call("list_trips");
    expect(isError).toBe(true);
    expect(text).not.toContain("secret detail");
    await client.close();
  });
});

describe("get_trip", () => {
  it("回傳摘要、每天的項目與候選清單，不含備註、地址", async () => {
    const { client, call, loaders: l } = await connect();
    const { structured, text, isError } = await call("get_trip", { trip_id: TRIP });
    expect(isError).toBe(false);
    expect(l.loadDay).toHaveBeenCalledWith(TRIP);
    const out = structured as { trip: { role: string; start_date: string }; days: Array<{ entries: unknown[] }>; candidates: Array<{ name: string }> };
    expect(out.trip).toMatchObject({ id: TRIP, name: "東京五日", role: "owner", start_date: "2027-03-01", end_date: "2027-03-03" });
    expect(out.days).toHaveLength(3);
    expect(out.days[0]?.entries).toHaveLength(2);
    expect(out.candidates.map((c) => c.name)).toEqual(["上野公園"]);
    expect(text).not.toContain("090-1234-5678");
    expect(text).not.toContain("東京都台東區");
    await client.close();
  });

  it.each([
    ["格式不正確的行程編號", { trip_id: "not-a-uuid" }, "行程編號格式不正確"],
  ])("%s 回 isError", async (_name, args, message) => {
    const { client, call, loaders: l } = await connect();
    const { isError, text } = await call("get_trip", args);
    expect(isError).toBe(true);
    expect(text).toBe(message);
    expect(l.loadDay).not.toHaveBeenCalled();
    await client.close();
  });

  it("找不到行程、未登入與基線未確認各有短訊息", async () => {
    for (const [view, message] of [
      [{ state: "not_found" as const }, "找不到這個行程，或你不是成員"],
      [{ state: "signed_out" as const }, "找不到這個行程，或你不是成員"],
      [{ state: "no_baseline" as const, tripName: "東京" }, "旅行基線尚未確認，還沒有每日行程"],
    ] as const) {
      const { client, call } = await connect({ loaders: { loadDay: async () => view } });
      const { isError, text } = await call("get_trip", { trip_id: TRIP });
      expect(isError).toBe(true);
      expect(text).toBe(message);
      await client.close();
    }
  });

  it("載入器丟出例外時只回通用訊息並記錄種類", async () => {
    const logError = vi.fn();
    const { client, call } = await connect({
      loaders: {
        loadDay: async () => {
          throw new Error("relation secret_table does not exist");
        },
      },
      logError,
    });
    const { isError, text } = await call("get_trip", { trip_id: TRIP });
    expect(isError).toBe(true);
    expect(text).toBe("讀取失敗，請稍後再試");
    expect(logError).toHaveBeenCalledWith("MCP 工具 get_trip 失敗：Error");
    expect(JSON.stringify(logError.mock.calls)).not.toContain("secret_table");
    await client.close();
  });
});

describe("export_trip_file", () => {
  it("Owner 與 Companion 取得與 App 下載相同的 YAML", async () => {
    for (const role of ["owner", "companion"] as const) {
      const { client, call } = await connect({ loaders: { loadFile: async () => fileContext(role) } });
      const { text, structured, isError } = await call("export_trip_file", { trip_id: TRIP });
      expect(isError).toBe(false);
      expect(text).toContain("version: 1");
      expect(text).toContain("淺草寺");
      expect(text).toContain("revision: 7");
      expect(structured).toMatchObject({ format: "yaml", file_name: "東京五日.yaml", revision: 7, omitted: ["bookings", "sensitive_fields"] });
      await client.close();
    }
  });

  it("Viewer 回 isError", async () => {
    const { client, call } = await connect({ loaders: { loadFile: async () => fileContext("viewer") } });
    const { isError, text } = await call("export_trip_file", { trip_id: TRIP });
    expect(isError).toBe(true);
    expect(text).toBe("只有 Owner 與 Companion 可以匯出設定檔");
    await client.close();
  });

  it("找不到行程或基線未確認時回 isError", async () => {
    const { client, call } = await connect({ loaders: { loadFile: async () => null } });
    const { isError } = await call("export_trip_file", { trip_id: TRIP });
    expect(isError).toBe(true);
    await client.close();
  });
});

describe("check_day", () => {
  it("回傳該日的問題清單、退回候選與 App 計算的時間表", async () => {
    const { client, call } = await connect();
    const { structured, isError } = await call("check_day", { trip_id: TRIP, date: "2027-03-01" });
    expect(isError).toBe(false);
    const out = structured as Record<string, unknown>;
    expect(out).toMatchObject({ trip_id: TRIP, date: "2027-03-01", status: "draft", checked: true, blocked: true, revision: 7 });
    expect(out.issues).toEqual([{ check: "opening_hours", label: "不在營業時間內", blocking: true, item_id: ITEM_A, item_name: "淺草寺" }]);
    expect(out.returned_to_candidates).toEqual([{ item_id: "b0000000-0000-4000-8000-000000000002", item_name: "上野公園", checks: ["當天休館或公休"] }]);
    expect(out.schedule).toMatchObject({ date: "2027-03-01", entries: [expect.objectContaining({ name: "淺草寺", arrive: "10:00", leave: "11:00" })] });
    await client.close();
  });

  it("已批准的日期不重新檢查", async () => {
    const { client, call } = await connect();
    const { structured } = await call("check_day", { trip_id: TRIP, date: "2027-03-02" });
    expect(structured).toMatchObject({ status: "approved", checked: false, blocked: false, issues: [] });
    await client.close();
  });

  it("沒有設定檔資料時 schedule 為 null", async () => {
    const { client, call } = await connect({ loaders: { loadFile: async () => null } });
    const { structured } = await call("check_day", { trip_id: TRIP, date: "2027-03-01" });
    expect(structured).toMatchObject({ schedule: null, revision: null });
    await client.close();
  });

  it("日期格式不正確或不在行程期間內回 isError", async () => {
    const { client, call } = await connect();
    expect((await call("check_day", { trip_id: TRIP, date: "3/1" })).text).toBe("日期格式不正確，請用 YYYY-MM-DD");
    const outside = await call("check_day", { trip_id: TRIP, date: "2027-04-01" });
    expect(outside.isError).toBe(true);
    expect(outside.text).toBe("2027-04-01 不在行程期間內（2027-03-01 至 2027-03-03）");
    expect((await call("check_day", { trip_id: "x", date: "2027-03-01" })).isError).toBe(true);
    await client.close();
  });
});

describe("list_proposals", () => {
  it("預設只列待批准的提案", async () => {
    const { client, call } = await connect();
    const { structured, isError } = await call("list_proposals", { trip_id: TRIP });
    expect(isError).toBe(false);
    const out = structured as { status: string; can_decide: boolean; proposals: Array<{ id: string; operations: string[] }> };
    expect(out.status).toBe("pending");
    expect(out.can_decide).toBe(true);
    expect(out.proposals.map((p) => p.id)).toEqual(["p1", "p3"]);
    expect(out.proposals[0]?.operations).toEqual(["淺草寺改為 03/01 10:00–11:00"]);
    await client.close();
  });

  it("可指定狀態；不合法的狀態被拒絕", async () => {
    const { client, call } = await connect();
    const applied = await call("list_proposals", { trip_id: TRIP, status: "applied" });
    expect((applied.structured as { proposals: Array<{ id: string }> }).proposals.map((p) => p.id)).toEqual(["p2"]);
    await expect(client.callTool({ name: "list_proposals", arguments: { trip_id: TRIP, status: "bogus" } })).resolves.toMatchObject({ isError: true });
    await client.close();
  });

  it("找不到行程時回 isError", async () => {
    const { client, call } = await connect({ loaders: { loadProposals: async () => ({ state: "not_found" }) } });
    const { isError, text } = await call("list_proposals", { trip_id: TRIP });
    expect(isError).toBe(true);
    expect(text).toBe("找不到這個行程，或你不是成員");
    await client.close();
  });
});

// S-07：輸出給 agent 的自由文字移除成員的全名、電話、電子郵件。已知值由載入器注入（OAuth token 讀不到敏感欄位）；取不到時 fail closed
describe("個資移除（S-07）", () => {
  const NAME = "陳美華";
  const patchItem = (view: ReturnType<typeof okDayView>, id: string, over: Record<string, unknown>) => {
    const card = view.items[id];
    if (!card) throw new Error("fixture 缺少項目");
    view.items[id] = { ...card, ...over };
  };
  const scrubLoader = (loadScrub: McpLoaders["loadScrub"]) => ({ loadScrub });

  it("get_trip：項目名稱與造訪說明中的成員全名被移除，並以行程編號取已知值", async () => {
    const loadScrub = vi.fn(async () => makeScrub([NAME]));
    const view = okDayView();
    patchItem(view, ITEM_A, { nameZh: "淺草寺", visitNote: `${NAME}想拍照` });
    patchItem(view, ITEM_B, { nameZh: `${NAME}推薦的上野公園` });
    const { client, call } = await connect({ loaders: { loadDay: async () => view, ...scrubLoader(loadScrub) } });
    const { text, isError } = await call("get_trip", { trip_id: TRIP });
    expect(isError).toBe(false);
    expect(loadScrub).toHaveBeenCalledWith(TRIP);
    expect(text).not.toContain(NAME);
    expect(text).toContain("〔已移除姓名〕想拍照");
    expect(text).toContain("〔已移除姓名〕推薦的上野公園");
    await client.close();
  });

  it("get_trip：行程名稱與固定活動名稱也移除", async () => {
    const view = okDayView({ tripName: `${NAME}的東京五日` });
    const { client, call } = await connect({ loaders: { loadDay: async () => view, ...scrubLoader(async () => makeScrub([NAME, "航班"])) } });
    const { text } = await call("get_trip", { trip_id: TRIP });
    expect(text).not.toContain(NAME);
    expect(text).not.toContain("航班");
    await client.close();
  });

  it("get_trip：取不到已知值時回通用失敗訊息，不輸出任何行程內容", async () => {
    const logError = vi.fn();
    const { client, call } = await connect({
      loaders: scrubLoader(async () => {
        throw new Error("讀取敏感欄位失敗");
      }),
      logError,
    });
    const { isError, text } = await call("get_trip", { trip_id: TRIP });
    expect(isError).toBe(true);
    expect(text).toBe("讀取失敗，請稍後再試");
    expect(text).not.toContain("淺草寺");
    expect(logError).toHaveBeenCalledWith("MCP 工具 get_trip 失敗：Error");
    await client.close();
  });

  it("check_day：問題清單中的項目名稱移除成員全名；取不到已知值時失敗", async () => {
    const view = okDayView();
    patchItem(view, ITEM_A, { nameZh: `${NAME}的淺草寺` });
    const ok = await connect({ loaders: { loadDay: async () => view, ...scrubLoader(async () => makeScrub([NAME])) } });
    const { text } = await ok.call("check_day", { trip_id: TRIP, date: "2027-03-01" });
    expect(text).not.toContain(NAME);
    await ok.client.close();

    const failing = await connect({
      loaders: scrubLoader(async () => {
        throw new Error("x");
      }),
    });
    const failed = await failing.call("check_day", { trip_id: TRIP, date: "2027-03-01" });
    expect(failed.isError).toBe(true);
    expect(failed.text).toBe("讀取失敗，請稍後再試");
    await failing.client.close();
  });

  it("list_proposals：摘要、提出者、變更說明與原因移除成員全名；取不到已知值時失敗", async () => {
    const view = okProposalsView();
    const first = view.proposals[0];
    if (!first) throw new Error("fixture 缺少提案");
    view.proposals[0] = { ...first, summary: `${NAME}想調整淺草寺`, proposer: NAME, operations: [`${NAME}的行程改為 10:00`], reason: `${NAME}不想早起` };
    const ok = await connect({ loaders: { loadProposals: async () => view, ...scrubLoader(async () => makeScrub([NAME])) } });
    const { text } = await ok.call("list_proposals", { trip_id: TRIP });
    expect(text).not.toContain(NAME);
    expect(text).toContain("〔已移除姓名〕不想早起");
    await ok.client.close();

    const failing = await connect({
      loaders: scrubLoader(async () => {
        throw new Error("x");
      }),
    });
    const failed = await failing.call("list_proposals", { trip_id: TRIP });
    expect(failed.isError).toBe(true);
    expect(failed.text).toBe("讀取失敗，請稍後再試");
    await failing.client.close();
  });

  it("export_trip_file：載入器丟出例外（取不到已知值）時回通用失敗訊息，不輸出檔案", async () => {
    const { client, call } = await connect({
      loaders: {
        loadFile: async () => {
          throw new Error("讀取敏感欄位失敗");
        },
      },
    });
    const { isError, text } = await call("export_trip_file", { trip_id: TRIP });
    expect(isError).toBe(true);
    expect(text).toBe("讀取失敗，請稍後再試");
    await client.close();
  });
});
