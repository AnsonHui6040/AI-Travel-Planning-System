import { editMode, memberChange, parseQuickAdd, QUICK_ADD_MAX_LINES } from "@atps/core";
import { uuid, type ChangeOperation } from "@atps/schemas";
import { draftSlots, EditStoreError, type EditDeps } from "./item-edit-core";

// 決策 0012 B：快速加入（AI 為主的編輯順序第 1 步「丟進來」）。一行一個 Google Maps 連結或名稱，
// 放進候選清單（不排入某天），filled_by 為 user；之後交給 AI 補資料（設定檔或 App 內的匯入）。
// 寫入沿用行程編輯的路徑：鎖定前一個批次（edit_trip_items），鎖定後 Owner 直接套用、Companion 成為提案（決策 0011）

export const NEW_PLACE_DEFAULTS = { type: "attraction", stay: 60 } as const;

export type QuickAddResult =
  | { ok: true; mode: "direct" | "applied" | "proposal"; message: string; added: string[]; skipped: string[] }
  | { ok: false; message: string; issues: string[]; text?: string };

const fail = (message: string, issues: string[] = []): QuickAddResult => ({ ok: false, message, issues });

export async function submitQuickAdd(deps: EditDeps, tripIdRaw: unknown, text: unknown): Promise<QuickAddResult> {
  if (!(await deps.getUser())) return fail("需要登入");
  if (!(await deps.checkRateLimit("item.quick_add", 20, 60))) return fail("操作過於頻繁，請稍後再試");
  const tripId = uuid.safeParse(tripIdRaw);
  if (!tripId.success || typeof text !== "string" || text.length > QUICK_ADD_MAX_LINES * 2100) return fail("內容不正確");
  const ctx = await deps.load(tripId.data);
  if (!ctx) return fail("找不到這個行程");
  if (!ctx.canEdit) return fail("只有 Owner 與 Companion 可以編輯");
  const parsed = parseQuickAdd(text);
  if (!parsed.ok) return fail("請修正後再加入", parsed.issues.map((i) => (i.line ? `第 ${i.line} 行：${i.message}` : i.message)));

  const existing = new Set(ctx.items.map((i) => i.name_zh));
  const skipped = parsed.places.filter((p) => existing.has(p.name)).map((p) => p.name);
  const places = parsed.places.filter((p) => !existing.has(p.name));
  if (places.length === 0) return fail("這些地點已在行程中");

  const operations: ChangeOperation[] = places.map((p) => ({
    op: "add_item",
    itemId: deps.newId(),
    item: {
      name_zh: p.name,
      type: NEW_PLACE_DEFAULTS.type,
      address: null,
      suggested_stay_minutes: NEW_PLACE_DEFAULTS.stay,
      note: null,
      place_id: p.placeId,
      maps_url: p.mapsUrl,
      filled_by: "user",
    },
    date: null,
    start: null,
    end: null,
  }));
  const mode = editMode(ctx.tripStatus, [], ctx.role === "owner" ? "owner" : "companion");
  if (mode === "closed") return fail("行程已結束，不能再編輯");
  try {
    if (mode === "direct") await deps.editBatch(tripId.data, operations, draftSlots(ctx));
    else {
      const change = memberChange(operations, ctx.items, `新增 ${places.length} 個地點`);
      if (mode === "proposal") await deps.propose(tripId.data, ctx.baseVersion, change, []);
      else if ((await deps.applyOwner(tripId.data, ctx.baseVersion, change, [])) === "invalidated") return fail("行程剛被修改，請重新整理後再試");
    }
  } catch (error) {
    if (error instanceof EditStoreError && error.reason === "forbidden") return fail("沒有編輯權限");
    if (error instanceof EditStoreError && error.reason === "invalid") return fail("內容不正確，請檢查後再試");
    deps.logError("快速加入失敗");
    return fail("加入失敗，請稍後再試");
  }
  const message = mode === "proposal" ? `已送出提案（${places.length} 個地點）` : `已加入 ${places.length} 個地點到候選清單`;
  return { ok: true, mode, message, added: places.map((p) => p.name), skipped };
}
