import "server-only";
import { randomUUID } from "node:crypto";
import { createLogger } from "@atps/security";
import { itemEditDeps } from "./item-edit";
import { createSupabaseServerClient, supabaseGuardDeps } from "./supabase";
import { loadTripFileContext } from "./trip-file-state";
import { TripFileStoreError, type TripFileDeps } from "./trip-file-core";

// 決策 0012：設定檔匯入的資料庫存取。以使用者本人的 session 呼叫 apply_trip_file（security invoker：
// 行程設定、項目編輯、提案、預訂與清單都經既有的寫入路徑與 RLS），一個交易內完成。
// 預約碼只讀出「是否已填寫、是否相同」用於差異，不回傳畫面、不寫入 log。

function storeError(code: string | undefined): TripFileStoreError {
  if (code === "40001") return new TripFileStoreError("stale");
  if (code === "42501") return new TripFileStoreError("forbidden");
  if (code === "55000") return new TripFileStoreError("state");
  if (code === "54000") return new TripFileStoreError("limit");
  if (code === "22023" || code === "23514" || code === "22P02" || code === "23503" || code === "22008" || code === "22007") return new TripFileStoreError("invalid");
  return new TripFileStoreError("unknown");
}

export async function tripFileDeps(): Promise<TripFileDeps> {
  const guard = await supabaseGuardDeps();
  const session = await createSupabaseServerClient();
  return {
    getUser: guard.getUser,
    checkRateLimit: guard.checkRateLimit,
    async load(tripId) {
      const ctx = await loadTripFileContext(tripId);
      if (!ctx) return null;
      const { data } = await session.from("bookings").select("id, confirmation_code").eq("trip_id", tripId).limit(300);
      const codes = new Map<string, string | null>((data ?? []).map((b) => [String(b.id), (b.confirmation_code as string | null) ?? null]));
      return { state: ctx.state, edit: ctx.edit, role: ctx.role, codes };
    },
    async apply(tripId, args) {
      const { error } = await session.rpc("apply_trip_file", {
        p_trip: tripId,
        p_base_version: args.baseVersion,
        p_settings: args.settings,
        p_mode: args.mode,
        p_change: args.change,
        p_draft: args.draft,
        p_dates: args.dates,
        p_bookings: args.bookings,
        p_lists: args.lists,
      });
      if (error) throw storeError(error.code);
    },
    async warnings(tripId, dates) {
      return (await itemEditDeps()).warnings(tripId, dates);
    },
    newId: () => randomUUID(),
    today: () => new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10),
    logError: (message) => createLogger().error(message),
  };
}
