import { describe, expect, it, vi } from "vitest";
import type { EditContext, EditDeps } from "./item-edit-core";
import { submitQuickAdd } from "./quick-add-core";

// 決策 0012 B：快速加入。放進候選清單（filled_by user）；鎖定前一個批次，鎖定後 Owner 直接套用、Companion 提案

const TRIP = "aaaaaaaa-0000-4000-8000-000000000000";

function deps(status: EditContext["tripStatus"], role: "owner" | "companion"): EditDeps & { editBatch: ReturnType<typeof vi.fn>; propose: ReturnType<typeof vi.fn>; applyOwner: ReturnType<typeof vi.fn> } {
  let count = 0;
  const ctx: EditContext = {
    tripStatus: status,
    baseVersion: 3,
    canEdit: true,
    role,
    manualSchedule: false,
    dates: ["2026-12-01"],
    days: [{ date: "2026-12-01", status: status === "planning" ? "draft" : "approved", placements: [{ itemId: "11111111-0000-4000-8000-000000000001", start: "09:00", end: "10:00" }] }],
    items: [{ id: "11111111-0000-4000-8000-000000000001", name_zh: "淺草寺", scheduled_date: null, suggested_stay_minutes: 60 }],
  };
  return {
    getUser: async () => ({ id: "u" }),
    checkRateLimit: async () => true,
    load: async () => ctx,
    newId: () => `00000000-0000-4000-8000-${String((count += 1)).padStart(12, "0")}`,
    addItem: vi.fn(),
    updateItem: vi.fn(),
    deleteItem: vi.fn(),
    scheduleItems: vi.fn(),
    propose: vi.fn(async () => {}),
    applyOwner: vi.fn(async () => "applied" as const),
    editBatch: vi.fn(async () => {}),
    warnings: async () => [],
    logError: vi.fn(),
  };
}

const TEXT = "淺草寺\n一蘭拉麵\nhttps://www.google.com/maps/search/?api=1&query=Ichiran&query_place_id=ChIJ8T1GpMGOGGARDYGSgpooDWw";

describe("快速加入", () => {
  it("規劃中：一個批次放進候選清單，連結只保存使用者提供的網址與 place_id；已在行程中的略過", async () => {
    const d = deps("planning", "owner");
    const r = await submitQuickAdd(d, TRIP, TEXT);
    expect(r).toEqual({ ok: true, mode: "direct", message: "已加入 2 個地點到候選清單", added: ["一蘭拉麵", "Ichiran"], skipped: ["淺草寺"] });
    const [, ops, draft] = d.editBatch.mock.calls[0] ?? [];
    expect(ops).toEqual([
      expect.objectContaining({ op: "add_item", date: null, item: expect.objectContaining({ name_zh: "一蘭拉麵", maps_url: null, place_id: null, filled_by: "user" }) }),
      expect.objectContaining({
        op: "add_item",
        item: expect.objectContaining({ name_zh: "Ichiran", place_id: "ChIJ8T1GpMGOGGARDYGSgpooDWw", maps_url: expect.stringContaining("query_place_id"), filled_by: "user" }),
      }),
    ]);
    // 第一次手動編輯時寫入畫面上的自動草案（決策 0010）
    expect(draft).toEqual([{ itemId: "11111111-0000-4000-8000-000000000001", date: "2026-12-01", start: "09:00", end: "10:00" }]);
  });

  it("鎖定後：Owner 直接套用、Companion 成為提案", async () => {
    const owner = deps("locked", "owner");
    expect(await submitQuickAdd(owner, TRIP, "一蘭拉麵")).toMatchObject({ ok: true, mode: "applied" });
    expect(owner.applyOwner).toHaveBeenCalledTimes(1);
    const companion = deps("locked", "companion");
    expect(await submitQuickAdd(companion, TRIP, "一蘭拉麵")).toMatchObject({ ok: true, mode: "proposal", message: "已送出提案（1 個地點）" });
    expect(companion.propose).toHaveBeenCalledTimes(1);
  });

  it("不是 Google Maps 的連結：指出第幾行，不寫入", async () => {
    const d = deps("planning", "owner");
    expect(await submitQuickAdd(d, TRIP, "一蘭拉麵\nhttps://evil.example/maps")).toEqual({ ok: false, message: "請修正後再加入", issues: ["第 2 行：只接受 https 的 Google Maps 連結或名稱"] });
    expect(d.editBatch).not.toHaveBeenCalled();
  });
});
