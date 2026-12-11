import { describe, expect, it, vi } from "vitest";
import { formatGrantedAt, revokeAgentAction, toAgentGrants, type AgentDeps } from "./agents-core";

const CLIENT = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

const grant = (over: Partial<{ id: string; name: string; uri: string; scopes: string[]; granted_at: string }> = {}) => ({
  client: { id: over.id ?? CLIENT, name: over.name ?? "Claude Code", uri: over.uri ?? "https://claude.ai/app", logo_uri: "" },
  scopes: over.scopes ?? ["openid", "email"],
  granted_at: over.granted_at ?? "2026-12-11T06:30:00Z",
});

function deps(over: Partial<AgentDeps> = {}): AgentDeps {
  return {
    getUser: vi.fn(async () => ({ id: "u1" })),
    checkRateLimit: vi.fn(async () => true),
    revoke: vi.fn(async () => undefined),
    ...over,
  };
}

function form(clientId: unknown) {
  const f = new FormData();
  if (clientId !== undefined) f.set("clientId", clientId as string);
  return f;
}

describe("toAgentGrants", () => {
  it("取名稱、網站主機與範圍，依授權時間由新到舊", () => {
    const rows = toAgentGrants([
      grant({ id: "a", name: "舊的", granted_at: "2026-11-01T00:00:00Z" }),
      grant({ id: "b", name: "新的", uri: "https://cursor.com/x?y=1", granted_at: "2026-12-01T00:00:00Z", scopes: ["openid"] }),
    ]);
    expect(rows.map((r) => r.clientId)).toEqual(["b", "a"]);
    expect(rows[0]).toEqual({ clientId: "b", name: "新的", host: "cursor.com", scopes: ["openid"], grantedAt: "2026-12-01T00:00:00Z" });
  });

  it("沒有名稱時顯示「未命名的應用程式」，網址無法解析時主機為 null，名稱過長時截斷", () => {
    const rows = toAgentGrants([grant({ name: "  ", uri: "not a url" }), grant({ id: "z", name: "長".repeat(200) })]);
    expect(rows.find((r) => r.clientId === CLIENT)).toMatchObject({ name: "未命名的應用程式", host: null });
    expect(rows.find((r) => r.clientId === "z")?.name).toHaveLength(80);
  });
});

describe("formatGrantedAt", () => {
  it("以台北時間顯示到分鐘", () => {
    expect(formatGrantedAt("2026-12-11T06:30:00Z")).toBe("2026-12-11 14:30");
    expect(formatGrantedAt("2026-12-11T20:00:00Z")).toBe("2026-12-12 04:00");
  });

  it("無法解析時回空字串", () => {
    expect(formatGrantedAt("bad")).toBe("");
  });
});

describe("revokeAgentAction", () => {
  it("以 clientId 撤銷", async () => {
    const d = deps();
    expect(await revokeAgentAction(d, form(CLIENT))).toEqual({ ok: true, message: "已撤銷，這個應用程式的授權與 token 立即失效" });
    expect(d.revoke).toHaveBeenCalledWith(CLIENT);
    expect(d.checkRateLimit).toHaveBeenCalledWith("oauth.revoke", 10, 60);
  });

  it("未登入、超過速率限制、clientId 不正確時不呼叫撤銷", async () => {
    const signedOut = deps({ getUser: async () => null });
    expect(await revokeAgentAction(signedOut, form(CLIENT))).toEqual({ ok: false, message: "需要登入" });
    const limited = deps({ checkRateLimit: async () => false });
    expect((await revokeAgentAction(limited, form(CLIENT))).ok).toBe(false);
    const bad = deps();
    expect(await revokeAgentAction(bad, form("../../x"))).toEqual({ ok: false, message: "應用程式編號不正確" });
    expect((await revokeAgentAction(bad, form(undefined))).ok).toBe(false);
    for (const d of [signedOut, limited, bad]) expect(d.revoke).not.toHaveBeenCalled();
  });

  it("撤銷失敗時回短訊息，不帶細節", async () => {
    const d = deps({
      revoke: async () => {
        throw new Error("auth server secret detail");
      },
    });
    const result = await revokeAgentAction(d, form(CLIENT));
    expect(result).toEqual({ ok: false, message: "撤銷失敗，請稍後再試" });
  });
});
