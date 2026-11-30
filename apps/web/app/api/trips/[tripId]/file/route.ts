import { exportTripFile } from "@atps/core";
import { guardRequest } from "../../../../../lib/server/guard";
import { supabaseGuardDeps } from "../../../../../lib/server/supabase";
import { loadTripFileContext } from "../../../../../lib/server/trip-file-state";
import { stringifyTripFile } from "../../../../../lib/trip-file-text";

// 決策 0012：下載行程設定檔（YAML）。Owner 與 Companion；以本人 session 讀取，不含預約碼與全名、電話、電子郵件。
// Origin、登入與速率限制由 guardRequest 檢查（C-11）；不快取

export async function GET(request: Request, { params }: { params: Promise<{ tripId: string }> }) {
  const guard = await guardRequest(request, { endpoint: "trip.file.export", limit: 30, windowSeconds: 60, ...(await supabaseGuardDeps()) });
  if (!guard.ok) return guard.response;
  const { tripId } = await params;
  const ctx = await loadTripFileContext(tripId);
  if (!ctx) return Response.json({ error: "找不到這個行程，或旅行基線尚未確認" }, { status: 404 });
  if (ctx.role === "viewer") return Response.json({ error: "只有 Owner 與 Companion 可以下載設定檔" }, { status: 403 });
  const text = stringifyTripFile(exportTripFile(ctx.state));
  const name = `${ctx.state.trip.name.replace(/[\\/:*?"<>|\r\n]+/g, " ").trim() || "trip"}.yaml`;
  return new Response(text, {
    headers: {
      "Content-Type": "application/yaml; charset=utf-8",
      "Content-Disposition": `attachment; filename="trip-${ctx.shortTripId}.yaml"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "no-store",
    },
  });
}
