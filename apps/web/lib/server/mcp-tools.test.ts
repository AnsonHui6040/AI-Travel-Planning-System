import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer, listTripsForMcp, type McpSession } from "./mcp-tools";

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
  it("只註冊唯讀的 list_trips，經 MCP 呼叫回傳 JSON 文字", async () => {
    const { session } = fakeSession({ data: [memberRow], error: null });
    const server = createMcpServer({ session, userId: USER });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0.0.0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(["list_trips"]);
    expect(tools.tools[0]?.annotations?.readOnlyHint).toBe(true);

    const result = await client.callTool({ name: "list_trips", arguments: {} });
    const content = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content[0]?.text ?? "null")).toEqual({
      trips: [{ id: "t1", name: "東京五日", destination: "東京", start_date: "2027-03-01", end_date: "2027-03-05", status: "planning", role: "owner" }],
    });
    await client.close();
  });

  it("讀取失敗時回 isError，不外洩細節", async () => {
    const { session } = fakeSession({ data: null, error: { message: "secret detail" } });
    const server = createMcpServer({ session, userId: USER });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0.0.0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const result = await client.callTool({ name: "list_trips", arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).not.toContain("secret detail");
    await client.close();
  });
});
