import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { exportTripFile, type TripSchedule } from "@atps/core";
import { uuid } from "@atps/schemas";
import { z } from "zod";
import { stringifyTripFile, tripFileName } from "../../trip-file-text";
import { listTripsForMcp } from "./list-trips";
import { GENERIC_FAILURE, TRIP_NOT_FOUND, errorResult, jsonResult, textResult, type ToolResult } from "./results";
import { PROPOSAL_STATUSES, checkDayOutput, getTripOutput, listProposalsOutput, type ProposalStatus } from "./trip-views";
import type { McpToolDeps } from "./types";

export { listTripsForMcp, type McpTripRow } from "./list-trips";
export type { McpLoaders, McpSession, McpToolDeps } from "./types";

// 決策 0014：MCP 讀取工具（M1）。全部以呼叫者本人的 token client 讀取（RLS 限制），只讀取、不修改任何資料。
// 輸入檢查失敗與查無資料都回 isError 與短訊息；非預期的例外只回通用訊息，細節只記錄種類

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const READ_ONLY = { readOnlyHint: true } as const;
const NO_BASELINE = "旅行基線尚未確認，還沒有每日行程";

export function createMcpServer(deps: McpToolDeps): McpServer {
  const { session, userId, loaders } = deps;
  const server = new McpServer({ name: "atps", version: "0.2.0" });

  // 包住處理函式：例外不外洩細節
  const guarded = (tool: string, run: () => Promise<ToolResult>): Promise<ToolResult> =>
    run().catch((error: unknown) => {
      deps.logError?.(`MCP 工具 ${tool} 失敗：${error instanceof Error ? error.name : "unknown"}`);
      return errorResult(GENERIC_FAILURE);
    });
  const validTrip = (tripId: string) => uuid.safeParse(tripId).success;

  server.registerTool(
    "list_trips",
    {
      title: "列出行程",
      description: "列出目前使用者參與的所有行程（編號、名稱、目的地、日期、狀態與使用者的角色）。只讀取，不修改任何資料。",
      annotations: READ_ONLY,
    },
    () =>
      guarded("list_trips", async () => {
        try {
          return jsonResult({ trips: await listTripsForMcp(session, userId) });
        } catch {
          return errorResult("讀取行程失敗，請稍後再試");
        }
      }),
  );

  server.registerTool(
    "get_trip",
    {
      title: "行程內容",
      description:
        "讀取一個行程的摘要、每天已排入的項目（順序、時間、名稱、核實狀態）與候選清單（尚未排入的項目）。不含預訂、記帳、記憶與成員的個人資料。只讀取。",
      inputSchema: { trip_id: z.string().describe("行程編號（list_trips 的 id）") },
      annotations: READ_ONLY,
    },
    ({ trip_id }) =>
      guarded("get_trip", async () => {
        if (!validTrip(trip_id)) return errorResult("行程編號格式不正確");
        const view = await loaders.loadDay(trip_id);
        if (view.state === "no_baseline") return errorResult(NO_BASELINE);
        if (view.state !== "ok") return errorResult(TRIP_NOT_FOUND);
        const scrub = await loaders.loadScrub(trip_id);
        return jsonResult(getTripOutput(view, trip_id, scrub));
      }),
  );

  server.registerTool(
    "export_trip_file",
    {
      title: "匯出行程設定檔",
      description:
        "以 YAML 匯出行程設定檔（版本 1，與 App 的下載相同），包含地點、每日順序與 App 計算的每日時間（schedule）。只有 Owner 與 Companion 可以匯出。預訂與敏感欄位不會出現在 MCP 匯出中。只讀取。",
      inputSchema: { trip_id: z.string().describe("行程編號") },
      annotations: READ_ONLY,
    },
    ({ trip_id }) =>
      guarded("export_trip_file", async () => {
        if (!validTrip(trip_id)) return errorResult("行程編號格式不正確");
        const ctx = await loaders.loadFile(trip_id);
        if (!ctx) return errorResult("找不到這個行程，或旅行基線尚未確認");
        if (ctx.role === "viewer") return errorResult("只有 Owner 與 Companion 可以匯出設定檔");
        const file = exportTripFile(ctx.state);
        return textResult(stringifyTripFile(file), {
          format: "yaml",
          file_name: tripFileName(ctx.state.trip.name),
          revision: ctx.state.trip.revision ?? null,
          // OAuth 授權讀不到預訂與敏感欄位（決策 0014 第 5 節）：檔案中的 bookings 是空的，不代表沒有預訂
          omitted: ["bookings", "sensitive_fields"],
        });
      }),
  );

  server.registerTool(
    "check_day",
    {
      title: "檢查一天",
      description:
        "檢查某一天的可行性（營業時間、休館、預約、交通時間、固定活動前後緩衝等十一項），回傳問題清單與 App 計算的當天時間表。已批准的日期不重新檢查（checked 為 false）。不含預訂，航班與預約造成的限制以基線的固定活動為準。只讀取。",
      inputSchema: {
        trip_id: z.string().describe("行程編號"),
        date: z.string().describe("日期，格式 YYYY-MM-DD，須在行程期間內"),
      },
      annotations: READ_ONLY,
    },
    ({ trip_id, date }) =>
      guarded("check_day", async () => {
        if (!validTrip(trip_id)) return errorResult("行程編號格式不正確");
        if (!DATE_PATTERN.test(date)) return errorResult("日期格式不正確，請用 YYYY-MM-DD");
        const view = await loaders.loadDay(trip_id);
        if (view.state === "no_baseline") return errorResult(NO_BASELINE);
        if (view.state !== "ok") return errorResult(TRIP_NOT_FOUND);
        const ctx = await loaders.loadFile(trip_id);
        const schedule = ctx ? (((exportTripFile(ctx.state).schedule as TripSchedule | undefined)?.days ?? []).find((d) => d.date === date) ?? null) : null;
        const scrub = await loaders.loadScrub(trip_id);
        const output = checkDayOutput(view, trip_id, date, schedule, ctx?.state.trip.revision ?? null, scrub);
        if (!output) return errorResult(`${date} 不在行程期間內（${view.days[0]?.date ?? "?"} 至 ${view.days[view.days.length - 1]?.date ?? "?"}）`);
        return jsonResult(output);
      }),
  );

  server.registerTool(
    "list_proposals",
    {
      title: "列出提案",
      description: "列出行程的提案（預設為待批准），含提出者、影響日期、每個變更的說明與原因。只讀取；批准與否決在 App 或後續的批准工具。",
      inputSchema: {
        trip_id: z.string().describe("行程編號"),
        status: z.enum(PROPOSAL_STATUSES).optional().describe("pending（預設）、applied、rejected、invalidated"),
      },
      annotations: READ_ONLY,
    },
    ({ trip_id, status }) =>
      guarded("list_proposals", async () => {
        if (!validTrip(trip_id)) return errorResult("行程編號格式不正確");
        const view = await loaders.loadProposals(trip_id);
        if (view.state !== "ok") return errorResult(TRIP_NOT_FOUND);
        const scrub = await loaders.loadScrub(trip_id);
        return jsonResult(listProposalsOutput(view, trip_id, (status ?? "pending") as ProposalStatus, scrub));
      }),
  );

  return server;
}
