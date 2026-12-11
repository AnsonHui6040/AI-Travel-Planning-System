import type { DayDraftView } from "../day-draft";
import type { ProposalsView } from "../proposals";
import type { ScrubText } from "../scrub-core";
import type { TripFileContext } from "../trip-file-state";

// 決策 0014：MCP 工具以呼叫者本人的 token client 讀寫（RLS 限制）。
// session 型別只取用到的查詢介面，載入器由路由以 OAuth token 建立的 client 注入，測試以假物件取代

export interface McpSession {
  from(table: "trip_members"): {
    select(columns: string): {
      eq(column: string, value: string): PromiseLike<{ data: unknown; error: { message: string } | null }>;
    };
  };
}

export interface McpLoaders {
  loadDay: (tripId: string) => Promise<DayDraftView>;
  loadFile: (tripId: string) => Promise<TripFileContext | null>;
  loadProposals: (tripId: string) => Promise<ProposalsView>;
  // 輸出文字的個資移除（S-07）：get_trip、check_day、list_proposals 的名稱與說明文字經此移除成員的全名、電話、電子郵件。
  // 取不到已知值時丟出例外，工具回通用失敗訊息（fail closed）
  loadScrub: (tripId: string) => Promise<ScrubText>;
}

export interface McpToolDeps {
  session: McpSession;
  userId: string;
  loaders: McpLoaders;
  // 工具失敗時記錄（不含資料內容）
  logError?: (message: string) => void;
}
