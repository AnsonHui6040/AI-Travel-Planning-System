// 決策 0014：OAuth 同意頁的邏輯。授權伺服器是 Supabase Auth（OAuth 2.1 server），
// 這裡只驗證輸入、確認登入，再呼叫核准或拒絕並取得導回 client 的網址

export interface ConsentDeps {
  getUser: () => Promise<{ id: string } | null>;
  approve: (authorizationId: string) => Promise<{ redirectUrl: string }>;
  deny: (authorizationId: string) => Promise<{ redirectUrl: string }>;
}

export type ConsentResult = { ok: true; redirectUrl: string } | { ok: false; message: string };

const ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const INVALID = { ok: false, message: "授權請求無效" } as const;
const FAILED = { ok: false, message: "授權失敗，請回到應用程式重新發起" } as const;

export function isAuthorizationId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export function consentPath(authorizationId: string): string {
  return `/oauth/consent?authorization_id=${authorizationId}`;
}

export function consentLoginPath(authorizationId: string): string {
  return `/login?next=${encodeURIComponent(consentPath(authorizationId))}`;
}

// 顯示 redirect URI 的主機，讓使用者辨識是否為預期的應用程式
export function redirectHost(uri: string): string | null {
  try {
    return new URL(uri).host || null;
  } catch {
    return null;
  }
}

export function scopeList(scope: string): string[] {
  return scope.split(/\s+/).filter(Boolean);
}

// 導回網址只接受可解析、非 javascript／data 的網址（client 可能用 localhost 或自訂 scheme）
function safeRedirectUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol !== "javascript:" && protocol !== "data:" && protocol !== "vbscript:";
  } catch {
    return false;
  }
}

export async function decideConsent(deps: ConsentDeps, decision: unknown, authorizationId: unknown): Promise<ConsentResult> {
  if (decision !== "approve" && decision !== "deny") return INVALID;
  if (!isAuthorizationId(authorizationId)) return INVALID;
  if (!(await deps.getUser())) return { ok: false, message: "需要登入" };
  try {
    const { redirectUrl } = await (decision === "approve" ? deps.approve(authorizationId) : deps.deny(authorizationId));
    return safeRedirectUrl(redirectUrl) ? { ok: true, redirectUrl } : FAILED;
  } catch {
    return FAILED;
  }
}
