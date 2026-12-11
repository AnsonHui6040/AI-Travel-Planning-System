import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { guardMcpRequest } from "../../../lib/server/mcp-auth";
import { createMcpServer, type McpSession } from "../../../lib/server/mcp-tools";
import { createSupabaseTokenClient, mcpGuardDeps } from "../../../lib/server/supabase";

// 決策 0014：遠端 MCP（Streamable HTTP，無狀態）。驗證 OAuth access token 後，
// 以呼叫者本人的 token client 建立 server，每個請求獨立處理
export const dynamic = "force-dynamic";

async function handle(request: Request): Promise<Response> {
  const guard = await guardMcpRequest(request, mcpGuardDeps());
  if (!guard.ok) return guard.response;

  const session = createSupabaseTokenClient(guard.token) as unknown as McpSession;
  const server = createMcpServer({ session, userId: guard.user.id });
  // 不提供 sessionIdGenerator 即為無狀態模式
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}

export { handle as GET, handle as POST, handle as DELETE };
