import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

// 決策 0014：MCP 工具以呼叫者本人的 token client 讀寫（RLS 限制），不回傳全名、電話、電子郵件與預約碼。
// session 型別只取用到的查詢介面，測試以假物件取代

export interface McpSession {
  from(table: "trip_members"): {
    select(columns: string): {
      eq(column: string, value: string): PromiseLike<{ data: unknown; error: { message: string } | null }>;
    };
  };
}

export interface McpTripRow {
  id: string;
  name: string;
  destination: string | null;
  start_date: string | null;
  end_date: string | null;
  status: string;
  role: string;
}

interface MemberTripRow {
  role: string;
  trips: Omit<McpTripRow, "role"> | Array<Omit<McpTripRow, "role">> | null;
}

export async function listTripsForMcp(session: McpSession, userId: string): Promise<McpTripRow[]> {
  const { data, error } = await session
    .from("trip_members")
    .select("role, trips(id, name, destination, start_date, end_date, status)")
    .eq("user_id", userId);
  if (error) throw new Error("讀取行程失敗");
  const rows: McpTripRow[] = [];
  for (const member of (data ?? []) as MemberTripRow[]) {
    const trip = Array.isArray(member.trips) ? member.trips[0] : member.trips;
    if (!trip) continue;
    rows.push({
      id: trip.id,
      name: trip.name,
      destination: trip.destination,
      start_date: trip.start_date,
      end_date: trip.end_date,
      status: trip.status,
      role: member.role,
    });
  }
  return rows;
}

export function createMcpServer({ session, userId }: { session: McpSession; userId: string }): McpServer {
  const server = new McpServer({ name: "atps", version: "0.1.0" });
  server.registerTool(
    "list_trips",
    {
      title: "列出行程",
      description: "列出目前使用者參與的所有行程（編號、名稱、目的地、日期、狀態與使用者的角色）。只讀取，不修改任何資料。",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const trips = await listTripsForMcp(session, userId);
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ trips }) }],
          structuredContent: { trips },
        };
      } catch {
        return { isError: true, content: [{ type: "text" as const, text: "讀取行程失敗，請稍後再試" }] };
      }
    },
  );
  return server;
}
