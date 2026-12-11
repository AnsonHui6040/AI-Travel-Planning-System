import "server-only";
import type { KnownValuesProvider } from "./scrub-core";
import { createSupabaseServerClient } from "./supabase";

// 讀取行程資料的載入器（loadDayDraft、loadTripFileContext、loadProposals）預設以 cookie session 存取；
// 遠端 MCP（決策 0014）沒有 cookie，由呼叫端注入以 OAuth access token 建立的 client 與已驗證的使用者編號。
// 兩種來源都以使用者本人的身分查詢，RLS 照常生效。

export type Session = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export interface ServerAccess {
  session: Session;
  userId: string;
  // 移除個資用的已知值（全名、電話、電子郵件）。App 不填：載入器以本人 session 呼叫 list_trip_sensitive_fields。
  // 遠端 MCP 的 OAuth token 呼叫不了該函式（42501），由呼叫端注入；提供者丟出例外時載入器必須失敗，不可當作沒有已知值（S-07）
  knownSensitiveValues?: KnownValuesProvider;
}

// 沒有注入時取 cookie session 與目前使用者；未登入回 null
export async function resolveAccess(access?: ServerAccess): Promise<ServerAccess | null> {
  if (access) return access;
  const session = await createSupabaseServerClient();
  const { data } = await session.auth.getUser();
  return data.user ? { session, userId: data.user.id } : null;
}
