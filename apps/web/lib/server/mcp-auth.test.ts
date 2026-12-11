import { describe, expect, it, vi } from "vitest";
import {
  MCP_AUDIENCE,
  bearerToken,
  guardMcpRequest,
  mcpResourceMetadataUrl,
  mcpResourceUrl,
  protectedResourceMetadata,
  type McpClaims,
  type McpGuardDeps,
} from "./mcp-auth";

const SITE = "http://localhost:3000";
const RESOURCE = "http://localhost:3000/api/mcp";
const METADATA = "http://localhost:3000/.well-known/oauth-protected-resource/api/mcp";
const USER = "00000000-0000-0000-0000-00000000000a";

function request(headers: Record<string, string> = {}, url = RESOURCE): Request {
  return new Request(url, { method: "POST", headers });
}

function deps(overrides: Partial<McpGuardDeps> = {}): McpGuardDeps {
  return {
    siteUrl: SITE,
    allowedOrigins: [SITE],
    verifyToken: vi.fn(async () => ({ sub: USER, client_id: "client-1", aud: MCP_AUDIENCE }) as McpClaims),
    checkRateLimit: vi.fn(async () => true),
    sessionUserId: vi.fn(async () => USER),
    ...overrides,
  };
}

describe("MCP 資源網址", () => {
  it("資源與 metadata 網址只取 origin", () => {
    expect(mcpResourceUrl("http://localhost:3000/some/path")).toBe(RESOURCE);
    expect(mcpResourceMetadataUrl("https://atps.example.com/")).toBe(
      "https://atps.example.com/.well-known/oauth-protected-resource/api/mcp",
    );
  });

  it("Protected Resource Metadata（RFC 9728）", () => {
    expect(protectedResourceMetadata(SITE, "http://127.0.0.1:54321/")).toEqual({
      resource: RESOURCE,
      authorization_servers: ["http://127.0.0.1:54321/auth/v1"],
      bearer_methods_supported: ["header"],
      resource_name: "AI 旅行規劃系統",
    });
  });
});

describe("bearerToken", () => {
  it("只從 Authorization 標頭取得", () => {
    expect(bearerToken(request({ authorization: "Bearer abc.def" }))).toBe("abc.def");
    expect(bearerToken(request({ authorization: "bearer abc.def" }))).toBe("abc.def");
  });

  it("不從網址參數取得，也不接受其他格式", () => {
    expect(bearerToken(request({}, `${RESOURCE}?access_token=abc`))).toBeNull();
    expect(bearerToken(request({ authorization: "Basic abc" }))).toBeNull();
    expect(bearerToken(request({ authorization: "Bearer " }))).toBeNull();
  });
});

describe("guardMcpRequest", () => {
  it("Origin 不在允許清單內回 403，且不驗證 token", async () => {
    const d = deps();
    const result = await guardMcpRequest(request({ origin: "https://evil.example", authorization: "Bearer t" }), d);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
    expect(d.verifyToken).not.toHaveBeenCalled();
  });

  it("沒有 Origin 的請求（agent 由伺服器端呼叫）可通過", async () => {
    const result = await guardMcpRequest(request({ authorization: "Bearer t" }), deps());
    expect(result).toEqual({ ok: true, token: "t", user: { id: USER, clientId: "client-1" } });
  });

  it("沒有 token 回 401 並附 resource_metadata", async () => {
    const result = await guardMcpRequest(request(), deps());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(401);
    expect(result.response.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${METADATA}"`);
    expect(await result.response.json()).toEqual({ error: expect.any(String) });
  });

  it("token 驗證失敗回 401 invalid_token", async () => {
    const result = await guardMcpRequest(request({ authorization: "Bearer bad" }), deps({ verifyToken: async () => null }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(401);
    expect(result.response.headers.get("www-authenticate")).toBe(`Bearer error="invalid_token", resource_metadata="${METADATA}"`);
  });

  it.each([
    ["缺 sub", { client_id: "c", aud: MCP_AUDIENCE }],
    ["缺 client_id（不是 OAuth 發出的 token）", { sub: USER, aud: MCP_AUDIENCE }],
    ["缺 aud", { sub: USER, client_id: "c" }],
    ["aud 為 authenticated（Hook 沒有改 aud 的 token）", { sub: USER, client_id: "c", aud: "authenticated" }],
    ["aud 為 MCP 端點網址", { sub: USER, client_id: "c", aud: RESOURCE }],
    ["aud 不符", { sub: USER, client_id: "c", aud: "https://other.example/api/mcp" }],
    ["aud 陣列不符", { sub: USER, client_id: "c", aud: ["x", "authenticated"] }],
  ])("%s 回 401", async (_name, claims) => {
    const result = await guardMcpRequest(request({ authorization: "Bearer t" }), deps({ verifyToken: async () => claims as McpClaims }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });

  it("aud 為 atps-mcp（或陣列包含）時通過", async () => {
    expect(MCP_AUDIENCE).toBe("atps-mcp");
    for (const aud of [MCP_AUDIENCE, ["x", MCP_AUDIENCE], [MCP_AUDIENCE]]) {
      const result = await guardMcpRequest(
        request({ authorization: "Bearer t" }),
        deps({ verifyToken: async () => ({ sub: USER, client_id: "c", aud }) }),
      );
      expect(result.ok).toBe(true);
    }
  });

  it("session 仍有效（Auth server 回同一位使用者）時通過，並以原 token 詢問", async () => {
    const d = deps();
    const result = await guardMcpRequest(request({ authorization: "Bearer t" }), d);
    expect(result.ok).toBe(true);
    expect(d.sessionUserId).toHaveBeenCalledWith("t");
  });

  it("已撤銷的 session（Auth server 查無）回 401 invalid_token", async () => {
    const result = await guardMcpRequest(request({ authorization: "Bearer t" }), deps({ sessionUserId: async () => null }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(401);
    expect(result.response.headers.get("www-authenticate")).toBe(`Bearer error="invalid_token", resource_metadata="${METADATA}"`);
  });

  it("Auth server 回的使用者與 sub 不同回 401", async () => {
    const result = await guardMcpRequest(
      request({ authorization: "Bearer t" }),
      deps({ sessionUserId: async () => "00000000-0000-0000-0000-00000000000b" }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });

  it("詢問 Auth server 時發生例外一律拒絕（fail closed），回應不含 token 或錯誤細節", async () => {
    const result = await guardMcpRequest(
      request({ authorization: "Bearer secret-token" }),
      deps({
        sessionUserId: async () => {
          throw new Error("connect ECONNREFUSED secret-token");
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(401);
    expect(await result.response.text()).not.toContain("secret-token");
  });

  it("先做便宜的 claim 檢查：claim 不符或 Origin 不符時不詢問 Auth server", async () => {
    const bad = deps({ verifyToken: async () => ({ sub: USER, client_id: "c", aud: "authenticated" }) });
    await guardMcpRequest(request({ authorization: "Bearer t" }), bad);
    expect(bad.sessionUserId).not.toHaveBeenCalled();
    const origin = deps();
    await guardMcpRequest(request({ origin: "https://evil.example", authorization: "Bearer t" }), origin);
    expect(origin.sessionUserId).not.toHaveBeenCalled();
  });

  it("超過速率限制時不詢問 Auth server（保護 Auth server）", async () => {
    const d = deps({ checkRateLimit: vi.fn(async () => false) });
    const result = await guardMcpRequest(request({ authorization: "Bearer t" }), d);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(429);
    expect(d.sessionUserId).not.toHaveBeenCalled();
  });

  it("超過速率限制回 429 並附 retry-after", async () => {
    const d = deps({ checkRateLimit: vi.fn(async () => false) });
    const result = await guardMcpRequest(request({ authorization: "Bearer secret-token" }), d);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(429);
    expect(result.response.headers.get("retry-after")).toBe("60");
    expect(d.checkRateLimit).toHaveBeenCalledWith("secret-token", "mcp", 60, 60);
  });

  it("回應內容不含 token", async () => {
    const result = await guardMcpRequest(request({ authorization: "Bearer secret-token" }), deps({ verifyToken: async () => null }));
    if (result.ok) throw new Error("應失敗");
    expect(await result.response.text()).not.toContain("secret-token");
    expect(result.response.headers.get("www-authenticate")).not.toContain("secret-token");
  });
});
