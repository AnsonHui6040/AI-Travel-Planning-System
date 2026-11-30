"use server";

import { revalidatePath } from "next/cache";
import { confirmTripFile, previewTripFile, type ConfirmResult, type PreviewResult } from "../../../../lib/server/trip-file-core";
import { tripFileDeps } from "../../../../lib/server/trip-file";

// 決策 0012：設定檔的預覽與確認。登入、速率限制、角色與檔案驗證在 trip-file-core 內檢查（C-11）；預覽不寫入

export async function previewTripFileAction(input: unknown): Promise<PreviewResult> {
  return previewTripFile(await tripFileDeps(), input);
}

export async function confirmTripFileAction(input: unknown): Promise<ConfirmResult> {
  const result = await confirmTripFile(await tripFileDeps(), input);
  const tripId = input && typeof input === "object" ? (input as { tripId?: unknown }).tripId : undefined;
  if (result.ok && typeof tripId === "string" && /^[0-9a-f-]{36}$/.test(tripId)) {
    for (const path of ["days", "today", "proposals", "bookings", "lists", "settings", "more", "file"]) revalidatePath(`/trips/${tripId}/${path}`);
  }
  return result;
}
