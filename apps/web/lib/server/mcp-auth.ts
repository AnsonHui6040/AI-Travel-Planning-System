// 遠端 MCP 的驗證（決策 0014）：資源 metadata、Bearer token 取得與請求守門。
// 純函式、不 import server-only，方便單元測試；Supabase 與環境變數在 supabase.ts 組成

export const MCP_ENDPOINT = "mcp";
// Custom Access Token Hook（migration 20261211100000）把 OAuth client 發出的 token 的 aud 改為這個值；
// Supabase 不理會 RFC 8707 的 resource 參數，所以不以端點網址為 aud
export const MCP_AUDIENCE = "atps-mcp";
export const MCP_RATE_LIMIT = 60;
export const MCP_RATE_WINDOW_SECONDS = 60;
const RESOURCE_NAME = "AI 旅行規劃系統";

export interface McpClaims {
  sub?: string;
  client_id?: string;
  aud?: string | string[];
  [key: string]: unknown;
}

export interface McpGuardDeps {
  siteUrl: string;
  allowedOrigins: readonly string[];
  verifyToken: (token: string) => Promise<McpClaims | null>;
  // 向 Auth server 確認 token 對應的 session 仍存在（撤銷會刪除 session，getClaims 只驗簽章與到期看不出來）；
  // 回傳使用者編號，session 已刪除或驗證失敗回 null
  sessionUserId: (token: string) => Promise<string | null>;
  checkRateLimit: (token: string, endpoint: string, limit: number, windowSeconds: number) => Promise<boolean>;
}

export interface McpUser {
  id: string;
  clientId: string;
}

export type McpGuardResult = { ok: true; token: string; user: McpUser } | { ok: false; response: Response };

export function mcpResourceUrl(siteUrl: string): string {
  return `${new URL(siteUrl).origin}/api/mcp`;
}

export function mcpResourceMetadataUrl(siteUrl: string): string {
  return `${new URL(siteUrl).origin}/.well-known/oauth-protected-resource/api/mcp`;
}

// RFC 9728：授權伺服器為 Supabase Auth 的 OAuth 2.1 server
export function protectedResourceMetadata(siteUrl: string, supabaseUrl: string) {
  return {
    resource: mcpResourceUrl(siteUrl),
    authorization_servers: [`${supabaseUrl.replace(/\/+$/, "")}/auth/v1`],
    bearer_methods_supported: ["header"],
    resource_name: RESOURCE_NAME,
  };
}

// token 只從 Authorization 標頭取得，不接受網址參數（避免進入 log 與 Referer）
export function bearerToken(request: Request): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "");
  return match?.[1] ?? null;
}

function deny(status: number, message: string, headers: Record<string, string> = {}): McpGuardResult {
  return { ok: false, response: Response.json({ error: message }, { status, headers }) };
}

function audienceMatches(aud: McpClaims["aud"]): boolean {
  if (aud === undefined) return false;
  return (Array.isArray(aud) ? aud : [aud]).includes(MCP_AUDIENCE);
}

export async function guardMcpRequest(request: Request, deps: McpGuardDeps): Promise<McpGuardResult> {
  // DNS rebinding 防護：瀏覽器一定會帶 Origin；agent 由伺服器端呼叫，不帶 Origin 的請求放行
  const origin = request.headers.get("origin");
  if (origin && !deps.allowedOrigins.includes(origin)) return deny(403, "來源不符");

  const metadata = mcpResourceMetadataUrl(deps.siteUrl);
  const token = bearerToken(request);
  if (!token) return deny(401, "需要授權", { "www-authenticate": `Bearer resource_metadata="${metadata}"` });

  const invalid = () => deny(401, "授權無效或已過期", { "www-authenticate": `Bearer error="invalid_token", resource_metadata="${metadata}"` });
  const claims = await deps.verifyToken(token);
  if (!claims?.sub || !claims.client_id) return invalid(); // 只接受 OAuth 發出的 token
  if (!audienceMatches(claims.aud)) return invalid(); // 一般登入的 token（aud 為 authenticated）不能呼叫 MCP

  const allowed = await deps.checkRateLimit(token, MCP_ENDPOINT, MCP_RATE_LIMIT, MCP_RATE_WINDOW_SECONDS);
  if (!allowed) return deny(429, "請求過於頻繁，請稍後再試", { "retry-after": String(MCP_RATE_WINDOW_SECONDS) });

  // 最後才問 Auth server：撤銷授權會刪除 session，已發出的 access token 簽章仍有效，只有這一步擋得住
  let liveUserId: string | null;
  try {
    liveUserId = await deps.sessionUserId(token);
  } catch {
    liveUserId = null; // fail closed
  }
  if (liveUserId !== claims.sub) return invalid();

  return { ok: true, token, user: { id: claims.sub, clientId: claims.client_id } };
}
