import "server-only";
import { createLogger } from "@atps/security";
import type { McpToolDeps } from "./mcp-tools";
import { loadDayDraft } from "./day-draft";
import { loadProposals } from "./proposals";
import { makeScrub, type KnownValuesProvider } from "./scrub-core";
import type { ServerAccess } from "./session-access";
import { createSupabaseServiceClient, createSupabaseTokenClient } from "./supabase";
import { loadTripFileContext } from "./trip-file-state";

// 決策 0014：MCP 的載入器。與 App 畫面同一份查詢與計算，只是以 OAuth access token 建立的 client 取代 cookie session。
// 不解密 Vault 中的 key、不對外 fetch。service role 只有一個狹窄的例外：經 mcp_scrub_values 讀取敏感欄位的值，
// 唯一用途是從輸出文字中移除個資（S-07）；值只留在伺服器記憶體，不回傳、不寫 log。

// 取得要從輸出移除的已知值。OAuth token 呼叫不了 list_trip_sensitive_fields（42501），改以 service role 呼叫 mcp_scrub_values，
// 請求者為已驗證的使用者（函式內再檢查該使用者是行程成員）。任何失敗都丟出例外：呼叫端 fail closed，不以空值送出
export function mcpKnownValues(userId: string): KnownValuesProvider {
  return async (tripId) => {
    const { data, error } = await createSupabaseServiceClient().rpc("mcp_scrub_values", { p_trip: tripId, p_requester: userId });
    if (error || !Array.isArray(data) || !data.every((v) => typeof v === "string")) throw new Error("讀取敏感欄位失敗");
    return data as string[];
  };
}

export function mcpToolDeps(token: string, userId: string): McpToolDeps {
  const client = createSupabaseTokenClient(token);
  const knownSensitiveValues = mcpKnownValues(userId);
  const access: ServerAccess = { session: client as unknown as ServerAccess["session"], userId, knownSensitiveValues };
  return {
    session: client as unknown as McpToolDeps["session"],
    userId,
    loaders: {
      loadDay: (tripId) => loadDayDraft(tripId, access),
      loadFile: (tripId) => loadTripFileContext(tripId, access),
      loadProposals: (tripId) => loadProposals(tripId, access),
      loadScrub: async (tripId) => makeScrub(await knownSensitiveValues(tripId)),
    },
    logError: (message) => createLogger().error(message),
  };
}
