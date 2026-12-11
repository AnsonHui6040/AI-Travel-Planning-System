import { buildImportPayload } from "@atps/security";

// 交給對話 AI（設定檔匯出、遠端 MCP）的文字，要先移除成員的全名、電話、電子郵件（S-07）。
// 已知值（成員儲存的敏感欄位）取自資料庫；取得方式依存取來源而不同：
//   - App（cookie session）：以本人 session 呼叫 list_trip_sensitive_fields，只看得到有權看的值，失敗時略過（沿用既有行為）；
//   - 遠端 MCP（OAuth token）：該函式對 OAuth token 一律 42501，改由呼叫端注入提供者（service_role 的 mcp_scrub_values）。
//     提供者存在時，失敗就是失敗：不可退回空的已知值，否則個資會在沒有任何移除的情況下送出（fail closed）。

export type ScrubText = (text: string) => string;
export type KnownValuesProvider = (tripId: string) => Promise<string[]>;

export function makeScrub(known: readonly string[]): ScrubText {
  return (text) => buildImportPayload(text, { knownValues: known }).text || text;
}

export async function resolveKnownValues(
  injected: KnownValuesProvider | undefined,
  fromSession: () => Promise<string[]>,
  tripId: string,
): Promise<string[]> {
  // 注入的提供者丟出例外時直接往上傳（fail closed）
  if (injected) return injected(tripId);
  return fromSession().catch(() => []);
}
