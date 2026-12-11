import { uuid } from "@atps/schemas";

// 決策 0014 M1：設定頁的「已連接的 agent」。列出本人授權過的 OAuth client（Supabase Auth 的 grants），
// 可撤銷：撤銷會刪除該 client 的 session 並使 refresh token 失效。列出與撤銷都以本人的 session 呼叫 Auth server。

export interface AuthGrant {
  client: { id: string; name: string; uri: string };
  scopes: string[];
  granted_at: string;
}

export interface AgentGrant {
  clientId: string;
  name: string;
  // 應用程式網站的主機（DCR 註冊時自行填寫，只供辨識）
  host: string | null;
  scopes: string[];
  grantedAt: string;
}

export interface AgentDeps {
  getUser: () => Promise<{ id: string } | null>;
  checkRateLimit: (endpoint: string, limit: number, windowSeconds: number) => Promise<boolean>;
  revoke: (clientId: string) => Promise<void>;
}

export interface AgentActionResult {
  ok: boolean;
  message: string;
}

const NAME_MAX = 80;
const RATE = { endpoint: "oauth.revoke", limit: 10, windowSeconds: 60 } as const;

function hostOf(uri: string): string | null {
  try {
    return new URL(uri).host || null;
  } catch {
    return null;
  }
}

// 名稱由 client 自行註冊，視為不可信的文字（React 會跳脫）；過長截斷
export function toAgentGrants(grants: readonly AuthGrant[]): AgentGrant[] {
  return grants
    .map((g) => ({
      clientId: g.client.id,
      name: g.client.name.trim().slice(0, NAME_MAX) || "未命名的應用程式",
      host: hostOf(g.client.uri),
      scopes: g.scopes,
      grantedAt: g.granted_at,
    }))
    .sort((a, b) => b.grantedAt.localeCompare(a.grantedAt));
}

// 台北時間（UTC+8）到分鐘
export function formatGrantedAt(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  return new Date(time + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
}

export async function revokeAgentAction(deps: AgentDeps, form: FormData): Promise<AgentActionResult> {
  const user = await deps.getUser();
  if (!user) return { ok: false, message: "需要登入" };
  if (!(await deps.checkRateLimit(RATE.endpoint, RATE.limit, RATE.windowSeconds))) return { ok: false, message: "操作過於頻繁，請稍後再試" };
  const clientId = uuid.safeParse(form.get("clientId"));
  if (!clientId.success) return { ok: false, message: "應用程式編號不正確" };
  try {
    await deps.revoke(clientId.data);
    return { ok: true, message: "已撤銷，這個應用程式的授權與 token 立即失效" };
  } catch {
    return { ok: false, message: "撤銷失敗，請稍後再試" };
  }
}
