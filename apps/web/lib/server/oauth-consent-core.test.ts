import { describe, expect, it, vi } from "vitest";
import {
  consentLoginPath,
  decideConsent,
  isAuthorizationId,
  redirectHost,
  scopeList,
  type ConsentDeps,
} from "./oauth-consent-core";

const ID = "3f1c9a52-7b1d-4c1e-9a55-0f4f6c2d8e11";

function deps(overrides: Partial<ConsentDeps> = {}): ConsentDeps {
  return {
    getUser: async () => ({ id: "u1" }),
    approve: vi.fn(async () => ({ redirectUrl: "http://localhost:33418/callback?code=abc" })),
    deny: vi.fn(async () => ({ redirectUrl: "http://localhost:33418/callback?error=access_denied" })),
    ...overrides,
  };
}

describe("授權編號", () => {
  it("只接受英數、底線與連字號的字串", () => {
    expect(isAuthorizationId(ID)).toBe(true);
    expect(isAuthorizationId("abc_DEF-12345")).toBe(true);
    for (const bad of [null, undefined, "", "short", "a b c d e f g h", "../../etc/passwd", `${ID}&x=1`, "x".repeat(200)]) {
      expect(isAuthorizationId(bad)).toBe(false);
    }
  });

  it("未登入時導向登入頁並帶回同意頁網址", () => {
    const path = consentLoginPath(ID);
    expect(path).toBe(`/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${ID}`)}`);
  });
});

describe("redirect URI 與範圍", () => {
  it("顯示主機（含連接埠）以辨識釣魚", () => {
    expect(redirectHost("http://localhost:33418/callback")).toBe("localhost:33418");
    expect(redirectHost("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
    expect(redirectHost("not a url")).toBeNull();
  });

  it("範圍以空白切開並去除空白項", () => {
    expect(scopeList("openid  profile email ")).toEqual(["openid", "profile", "email"]);
    expect(scopeList("")).toEqual([]);
  });
});

describe("decideConsent", () => {
  it("編號不合法時不呼叫 Supabase", async () => {
    const d = deps();
    expect(await decideConsent(d, "approve", "../x")).toEqual({ ok: false, message: "授權請求無效" });
    expect(d.approve).not.toHaveBeenCalled();
  });

  it("未登入時拒絕", async () => {
    const d = deps({ getUser: async () => null });
    expect(await decideConsent(d, "approve", ID)).toEqual({ ok: false, message: "需要登入" });
    expect(d.approve).not.toHaveBeenCalled();
  });

  it("允許與拒絕分別呼叫並回傳導向網址", async () => {
    const d = deps();
    expect(await decideConsent(d, "approve", ID)).toEqual({ ok: true, redirectUrl: "http://localhost:33418/callback?code=abc" });
    expect(d.approve).toHaveBeenCalledWith(ID);
    expect(await decideConsent(d, "deny", ID)).toEqual({ ok: true, redirectUrl: "http://localhost:33418/callback?error=access_denied" });
    expect(d.deny).toHaveBeenCalledWith(ID);
  });

  it("未知的決定視為無效", async () => {
    expect(await decideConsent(deps(), "other", ID)).toEqual({ ok: false, message: "授權請求無效" });
  });

  it("Supabase 回錯誤或導向網址無效時回短訊息", async () => {
    const failing = deps({ approve: async () => { throw new Error("secret"); } });
    expect(await decideConsent(failing, "approve", ID)).toEqual({ ok: false, message: "授權失敗，請回到應用程式重新發起" });
    const badUrl = deps({ approve: async () => ({ redirectUrl: "javascript:alert(1)" }) });
    expect(await decideConsent(badUrl, "approve", ID)).toEqual({ ok: false, message: "授權失敗，請回到應用程式重新發起" });
  });
});
