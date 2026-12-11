import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import type { GuardOptions } from "./guard";
import type { McpClaims, McpGuardDeps } from "./mcp-auth";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`缺少環境變數 ${name}`);
  return value;
}

// C-09：一般資料存取以請求者本人的 session（anon key）進行，受 RLS 限制
export async function createSupabaseServerClient() {
  const cookieStore = await cookies();
  return createServerClient(
    requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
    requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (items) => {
          // Server Component 不能寫 cookie（session 已由 proxy 更新）；Server Action 與 Route Handler 照常寫入
          try {
            for (const { name, value, options } of items) cookieStore.set(name, value, options);
          } catch {
            // 忽略
          }
        },
      },
    },
  );
}

// C-09：service role 只用於 API key 的儲存與解密（T12），呼叫的資料庫函式只授權 service_role。
// 不保存 session、不讀寫 cookie；只在伺服器模組使用（server-only）
export function createSupabaseServiceClient() {
  return createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function allowedOrigins(): string[] {
  return [new URL(requireEnv("SITE_URL")).origin];
}

// 以請求者本人的 session 讀取使用者並呼叫資料庫的速率限制
export async function supabaseGuardDeps(): Promise<Pick<GuardOptions, "getUser" | "checkRateLimit" | "allowedOrigins">> {
  const supabase = await createSupabaseServerClient();
  return {
    allowedOrigins: allowedOrigins(),
    getUser: async () => {
      const { data, error } = await supabase.auth.getUser();
      return error || !data.user ? null : { id: data.user.id };
    },
    checkRateLimit: async (endpoint, limit, windowSeconds) => {
      const { data, error } = await supabase.rpc("check_rate_limit", {
        p_endpoint: endpoint,
        p_max: limit,
        p_window_seconds: windowSeconds,
      });
      if (error) throw new Error("速率限制檢查失敗");
      return data === true;
    },
  };
}

// 決策 0014：遠端 MCP 以 OAuth 發出的 access token 存取，RLS 以該使用者身分判斷。
// 只用 anon key 加 Authorization 標頭，不保存 session、不使用 service role
export function createSupabaseTokenClient(token: string) {
  return createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

// 驗證簽章與到期（getClaims 以專案的 JWKS 驗證，對稱金鑰時改問 Auth server）
async function verifyAccessToken(token: string): Promise<McpClaims | null> {
  const anonymous = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await anonymous.auth.getClaims(token);
  return error || !data ? null : (data.claims as McpClaims);
}

// 向 Auth server 查 token 對應的使用者：GoTrue 在 session 已刪除（撤銷授權、登出）時回錯誤（session_not_found）
async function liveSessionUserId(token: string): Promise<string | null> {
  const anonymous = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await anonymous.auth.getUser(token);
  return error || !data.user ? null : data.user.id;
}

export function mcpGuardDeps(): McpGuardDeps {
  return {
    siteUrl: requireEnv("SITE_URL"),
    allowedOrigins: allowedOrigins(),
    verifyToken: verifyAccessToken,
    sessionUserId: liveSessionUserId,
    checkRateLimit: async (token, endpoint, limit, windowSeconds) => {
      const { data, error } = await createSupabaseTokenClient(token).rpc("check_rate_limit", {
        p_endpoint: endpoint,
        p_max: limit,
        p_window_seconds: windowSeconds,
      });
      if (error) throw new Error("速率限制檢查失敗");
      return data === true;
    },
  };
}
