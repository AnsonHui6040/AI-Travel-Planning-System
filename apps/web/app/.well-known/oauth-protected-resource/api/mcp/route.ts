import { protectedResourceMetadata } from "../../../../../lib/server/mcp-auth";

// RFC 9728：/api/mcp 的 Protected Resource Metadata（401 的 WWW-Authenticate 指向此網址）
export const dynamic = "force-dynamic";

export function GET() {
  const siteUrl = process.env.SITE_URL;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!siteUrl || !supabaseUrl) return Response.json({ error: "伺服器設定不完整" }, { status: 500 });
  return Response.json(protectedResourceMetadata(siteUrl, supabaseUrl), { headers: { "cache-control": "no-store" } });
}
