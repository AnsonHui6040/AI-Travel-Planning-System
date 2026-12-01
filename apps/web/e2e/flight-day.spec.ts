import { expect, test, type Page } from "@playwright/test";
import {
  confirmTripAsAdmin,
  createItem,
  createTrip,
  markBaselineConfirmedAsAdmin,
  saveBaselineAsAdmin,
  setItemFieldsAsAdmin,
  setTripFieldsAsAdmin,
  signInAsNewUser,
} from "./support/auth";

// 決策 0013 B：航班起飛前 120 分鐘報到（每筆航班預訂可修改）；離開的航班之後不排地點，排不下的列出、不往後推；390 與 1280 不捲動

async function capture(page: Page, name: string) {
  if (process.env.CAPTURE_SCREENSHOTS !== "1") return;
  await page.screenshot({ path: `../../docs/verification/screenshots/0013-B-${name}-${page.viewportSize()?.width ?? 0}.png` });
}

async function expectNoScroll(page: Page, name: string) {
  const result = await page.evaluate(() => ({
    doc: { scroll: document.documentElement.scrollHeight, inner: window.innerHeight },
    overflow: [...document.querySelectorAll<HTMLElement>("main, main *")]
      .filter((el) => {
        const style = getComputedStyle(el);
        return (style.overflowY === "auto" || style.overflowY === "scroll" || el.tagName === "MAIN") && el.scrollHeight > el.clientHeight + 1;
      })
      .filter((el) => !el.classList.contains("scroll-area") && el.tagName !== "TEXTAREA")
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
  }));
  expect(result.doc.scroll, `${name}：文件高度`).toBeLessThanOrEqual(result.doc.inner);
  expect(result.overflow, `${name}：只有清單捲動`).toEqual([]);
}

const baseline = {
  start_date: "2026-12-01",
  end_date: "2026-12-02",
  timezone: "Asia/Tokyo",
  flights: [],
  lodgings: [],
  companions: 1,
  stamina_note: null,
  budget: null,
  fixed_activities: [],
  paid_items: [],
  must_visit: [],
  excluded: [],
  transport_preferences: [],
  photography_needs: null,
};

test("回程日：航班報到前排不下的地點列出，不推到起飛之後；航班可以修改報到緩衝", async ({ page, context, baseURL }) => {
  const owner = await signInAsNewUser(context, baseURL ?? "");
  const tripId = await createTrip(owner.userId, "回程日");
  await saveBaselineAsAdmin(tripId, baseline);
  await markBaselineConfirmedAsAdmin(tripId);
  await confirmTripAsAdmin(tripId);
  await setTripFieldsAsAdmin(tripId, { manual_schedule: true });
  const ids: string[] = [];
  for (const name of ["淺草寺", "晴空塔", "銀座中央通"]) {
    const id = await createItem(tripId, { name_zh: name });
    await setItemFieldsAsAdmin(id, { verification_status: "verified", lifecycle_status: "verified" });
    ids.push(id);
  }
  const short = (id: string) => id.replace(/-/g, "").slice(0, 8);

  // 新增回程航班（15:00 起飛），報到緩衝空白為 120 分鐘
  await page.goto(`/trips/${tripId}/bookings/new`);
  await page.getByLabel("類型").selectOption("flight");
  await page.getByLabel("標題").fill("BR197");
  await page.getByLabel("開始日期").fill("2026-12-02");
  await page.getByLabel("開始時間").fill("15:00");
  await page.getByLabel("結束日期").fill("2026-12-02");
  await page.getByLabel("結束時間").fill("17:30");
  await expect(page.getByLabel("報到（起飛前分鐘）")).toHaveAttribute("placeholder", "120");
  await expectNoScroll(page, "航班表單");
  await capture(page, "flight-form");
  await page.getByRole("button", { name: "儲存" }).click();
  await expect(page.getByText("起飛前 120 分鐘")).toBeVisible();

  // 設定檔：回程日排三個地點（各 60 分鐘），第三個無法在 13:00 報到前結束
  await page.goto(`/trips/${tripId}/file`);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "複製給 AI" }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("buffer_minutes: null");
  const exported = copied.slice(copied.indexOf("# 行程設定檔"));
  const edited = exported.replace(
    /- date: "2026-12-02"\n(\s+)start: null\n(\s+)places: \[\]/,
    `- date: "2026-12-02"\n$1start: "09:00"\n$2places: ["${short(ids[0] ?? "")}", "${short(ids[1] ?? "")}", "${short(ids[2] ?? "")}"]`,
  );
  expect(edited).not.toBe(exported);
  await page.goto(`/trips/${tripId}/file/import`);
  await page.getByLabel("或貼上設定檔").fill(edited);
  await page.getByRole("button", { name: "檢查差異" }).click();
  // 五日 YAML 報告修正：排不下的問題在差異畫面以這份勾選計算（與確認相同），不能套用
  await expect(page.getByRole("heading", { name: "確認差異" })).toBeVisible();
  const issues = page.getByRole("status").filter({ hasText: "銀座中央通" });
  await expect(issues).toContainText("BR197 報到（15:00 起飛）」13:00");
  await expect(page.getByRole("button", { name: /^套用 \d+ 項$/ })).toBeDisabled();
  await expectNoScroll(page, "排不下");
  await capture(page, "flight-overflow");

  // 改成國內線 60 分鐘：三個地點都排得下
  await page.goto(`/trips/${tripId}/bookings`);
  await page.getByRole("link", { name: /BR197/ }).first().click();
  await page.getByRole("link", { name: "修改" }).click();
  await page.getByLabel("報到（起飛前分鐘）").fill("60");
  await page.getByRole("button", { name: "儲存" }).click();
  await expect(page.getByText("起飛前 60 分鐘")).toBeVisible();
  await page.goto(`/trips/${tripId}/file/import`);
  await page.getByLabel("或貼上設定檔").fill(edited.replace("buffer_minutes: null", "buffer_minutes: 60"));
  await page.getByRole("button", { name: "檢查差異" }).click();
  await expect(page.getByRole("heading", { name: "確認差異" })).toBeVisible();
  await page.getByRole("button", { name: /^套用 \d+ 項$/ }).click();
  await expect(page.getByRole("heading", { name: "已套用" })).toBeVisible();

  // 行程：報到時段為固定活動，地點都在報到前
  await page.goto(`/trips/${tripId}/days?date=2026-12-02`);
  await expect(page.locator("main")).toContainText("BR197 報到（15:00 起飛）");
  await expect(page.locator("main")).toContainText("銀座中央通");
  await expectNoScroll(page, "回程日");
  await capture(page, "flight-day");
});
