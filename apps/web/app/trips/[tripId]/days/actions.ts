"use server";

import { revalidatePath } from "next/cache";
import { approveDayAction, type DayApprovalResult } from "../../../../lib/server/day-approval-core";
import { dayApprovalDeps } from "../../../../lib/server/day-approval";
import { travelLegDeps } from "../../../../lib/server/trip-edit";
import { parseLegForm, submitLeg, type TripEditResult } from "../../../../lib/server/trip-edit-core";
import { loadArrangeContext } from "../../../../lib/server/arrange";
import { parseArrangeForm, planArrange } from "../../../../lib/server/arrange-core";
import { itemEditDeps } from "../../../../lib/server/item-edit";
import { submitBatch, type EditResult } from "../../../../lib/server/item-edit-core";

// Next.js 對 Server Action 比對 Origin 與 Host；登入與速率限制在 day-approval-core、trip-edit-core 內檢查（C-11）

export async function approveDay(_previous: DayApprovalResult | null, form: FormData): Promise<DayApprovalResult> {
  const tripId = form.get("tripId");
  const result = await approveDayAction(await dayApprovalDeps(), tripId, form.get("date"), form.get("baseVersion"));
  if (result.ok && typeof tripId === "string") revalidatePath(`/trips/${tripId}`, "layout");
  return result;
}

// 決策 0011：兩站之間的交通（成員輸入）
export async function saveTravelLeg(_previous: TripEditResult | null, form: FormData): Promise<TripEditResult> {
  const tripId = form.get("tripId");
  const parsed = parseLegForm(form);
  if (!parsed.ok) return parsed;
  const result = await submitLeg(await travelLegDeps(), tripId, parsed.input);
  if (result.ok && typeof tripId === "string") revalidatePath(`/trips/${tripId}`, "layout");
  return result;
}

// 決策 0012 B：依出發時間重排、依地區排序。計算後經行程編輯的批次寫入（登入、速率限制與生效方式在 submitBatch 內）
export async function arrangeDay(_previous: EditResult | null, form: FormData): Promise<EditResult> {
  const tripId = form.get("tripId");
  if (typeof tripId !== "string") return { ok: false, message: "行程不正確" };
  const parsed = parseArrangeForm(form);
  if (!parsed.ok) return parsed;
  const deps = await itemEditDeps();
  if (!(await deps.getUser())) return { ok: false, message: "需要登入" };
  const ctx = await loadArrangeContext(tripId);
  if (!ctx) return { ok: false, message: "找不到這個行程" };
  const planned = planArrange(ctx, parsed.input);
  if (!planned.ok) return planned;
  const result = await submitBatch(deps, tripId, planned.batch);
  if (result.ok) revalidatePath(`/trips/${tripId}`, "layout");
  return result;
}
