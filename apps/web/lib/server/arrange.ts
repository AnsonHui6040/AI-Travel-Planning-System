import "server-only";
import { uuid } from "@atps/schemas";
import type { ArrangeContext } from "./arrange-core";
import { createSupabaseServerClient } from "./supabase";
import { loadTripFileContext } from "./trip-file-state";

// 決策 0012 B：依出發時間重排與依地區排序的資料（使用者本人的 session，RLS；分區只讀 zone_id，不呼叫 Google）

export async function loadArrangeContext(tripId: string): Promise<ArrangeContext | null> {
  if (!uuid.safeParse(tripId).success) return null;
  const ctx = await loadTripFileContext(tripId);
  if (!ctx) return null;
  const session = await createSupabaseServerClient();
  const { data } = await session.from("itinerary_items").select("id, zone_id").eq("trip_id", tripId).not("zone_id", "is", null).limit(500);
  const zoneOf = new Map((data ?? []).map((r) => [String(r.id), String(r.zone_id)]));
  return { state: ctx.state, edit: ctx.edit, zoneOf };
}

// 使用者是否有 App 內 AI 用的 key（Claude、Gemini、OpenAI）：有時快速加入後也提供 App 內的匯入
export async function hasAiKey(): Promise<boolean> {
  const session = await createSupabaseServerClient();
  const { data } = await session.from("api_key_records").select("provider").in("provider", ["anthropic", "google_ai", "openai"]).limit(1);
  return (data ?? []).length > 0;
}
