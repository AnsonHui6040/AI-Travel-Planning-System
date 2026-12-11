import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const serviceClient = vi.fn(() => ({ rpc }));
vi.mock("./supabase", () => ({
  createSupabaseTokenClient: vi.fn(() => ({ kind: "token-client" })),
  createSupabaseServiceClient: () => serviceClient(),
}));
vi.mock("./day-draft", () => ({ loadDayDraft: vi.fn(async () => ({ state: "not_found" })) }));
vi.mock("./proposals", () => ({ loadProposals: vi.fn(async () => ({ state: "not_found" })) }));
vi.mock("./trip-file-state", () => ({ loadTripFileContext: vi.fn(async () => null) }));

import { mcpKnownValues, mcpToolDeps } from "./mcp-loaders";
import { loadDayDraft } from "./day-draft";
import { loadProposals } from "./proposals";
import { loadTripFileContext } from "./trip-file-state";

// 決策 0014、S-07：MCP 的載入器以 OAuth token client 讀取；移除個資用的已知值經 service role 的 mcp_scrub_values 取得，
// 請求者是已驗證的使用者，任何失敗都丟出例外（fail closed）

const TRIP = "aaaaaaaa-0000-4000-8000-000000000000";
const USER = "c0000000-0000-4000-8000-00000000000a";

describe("mcpKnownValues", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("以 service role 呼叫 mcp_scrub_values，請求者為已驗證的使用者", async () => {
    rpc.mockResolvedValue({ data: ["陳美華", "+886 912-345-678"], error: null });
    await expect(mcpKnownValues(USER)(TRIP)).resolves.toEqual(["陳美華", "+886 912-345-678"]);
    expect(rpc).toHaveBeenCalledWith("mcp_scrub_values", { p_trip: TRIP, p_requester: USER });
  });

  it("沒有任何值時回空陣列", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await expect(mcpKnownValues(USER)(TRIP)).resolves.toEqual([]);
  });

  it("資料庫回錯誤時丟出固定訊息，不含值", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "value 陳美華 failed" } });
    const failure = mcpKnownValues(USER)(TRIP);
    await expect(failure).rejects.toThrow(/^讀取敏感欄位失敗$/);
  });

  it("回傳格式不是字串陣列時丟出例外", async () => {
    for (const data of [null, "陳美華", [1, 2], [{ value: "陳美華" }]]) {
      rpc.mockResolvedValue({ data, error: null });
      await expect(mcpKnownValues(USER)(TRIP)).rejects.toThrow(/^讀取敏感欄位失敗$/);
    }
  });

  it("service client 建立失敗（例如缺少金鑰）時也丟出例外", async () => {
    serviceClient.mockImplementationOnce(() => {
      throw new Error("缺少環境變數");
    });
    await expect(mcpKnownValues(USER)(TRIP)).rejects.toThrow("缺少環境變數");
  });
});

describe("mcpToolDeps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("三個載入器都帶著移除個資的已知值提供者；服務金鑰只用於該提供者", async () => {
    rpc.mockResolvedValue({ data: ["陳美華"], error: null });
    const deps = mcpToolDeps("token", USER);
    await deps.loaders.loadDay(TRIP);
    await deps.loaders.loadFile(TRIP);
    await deps.loaders.loadProposals(TRIP);
    for (const mock of [loadDayDraft, loadTripFileContext, loadProposals]) {
      const access = vi.mocked(mock).mock.calls[0]?.[1] as { userId: string; session: unknown; knownSensitiveValues: (t: string) => Promise<string[]> };
      expect(access.userId).toBe(USER);
      expect(access.session).toEqual({ kind: "token-client" });
      await expect(access.knownSensitiveValues(TRIP)).resolves.toEqual(["陳美華"]);
    }
    // 載入器本身沒有碰 service role；只有取已知值時才建立
    expect(serviceClient).toHaveBeenCalledTimes(3);
  });

  it("loadScrub 以已知值移除文字中的個資", async () => {
    rpc.mockResolvedValue({ data: ["陳美華"], error: null });
    const scrub = await mcpToolDeps("token", USER).loaders.loadScrub(TRIP);
    expect(scrub("陳美華的訂位")).not.toContain("陳美華");
    expect(rpc).toHaveBeenCalledWith("mcp_scrub_values", { p_trip: TRIP, p_requester: USER });
  });

  it("loadScrub 取不到已知值時丟出例外（fail closed）", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    await expect(mcpToolDeps("token", USER).loaders.loadScrub(TRIP)).rejects.toThrow("讀取敏感欄位失敗");
  });
});
