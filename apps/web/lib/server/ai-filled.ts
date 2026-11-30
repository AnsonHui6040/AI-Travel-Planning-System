import "server-only";
import { staleAiFilled } from "@atps/core";
import { uuid } from "@atps/schemas";
import { createSupabaseServerClient } from "./supabase";

// 決策 0012（Q4）：出發前（「現在」的規劃步驟）與 Morning Check 提醒 AI 填寫、查詢日期超過門檻天數的地點。
// 只讀取名稱與查詢日期（使用者本人的 session，RLS）

export async function loadStaleAiFilled(tripId: string, itemIds?: readonly string[]): Promise<string[]> {
  if (!uuid.safeParse(tripId).success) return [];
  if (itemIds && itemIds.length === 0) return [];
  const session = await createSupabaseServerClient();
  let query = session.from("itinerary_items").select("id, name_zh, filled_by, checked_at").eq("trip_id", tripId).eq("filled_by", "ai").neq("lifecycle_status", "cancelled");
  if (itemIds) query = query.in("id", [...itemIds]);
  const { data } = await query.limit(300);
  const rows = (data ?? []).map((r) => ({ name: String(r.name_zh), filledBy: "ai" as const, checkedAt: (r.checked_at as string | null) ?? null }));
  return staleAiFilled(rows, new Date().toISOString().slice(0, 10)).map((r) => r.name);
}
