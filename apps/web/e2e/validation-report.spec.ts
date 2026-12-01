import { expect, test, type Page } from "@playwright/test";
import { parse, stringify } from "yaml";
import {
  confirmTripAsAdmin,
  createItem,
  createTrip,
  listItemsAsAdmin,
  markBaselineConfirmedAsAdmin,
  saveBaselineAsAdmin,
  setItemFieldsAsAdmin,
  setTripFieldsAsAdmin,
  signInAsNewUser,
} from "./support/auth";

// 決策 0013 C–E：匯出含修訂號與唯讀的 schedule；排不下時附驗證報告，「複製給 AI」複製報告；
// 匯入較舊的修訂時警告，勾選刪除要再確認；390 與 1280 不捲動

async function capture(page: Page, name: string) {
  if (process.env.CAPTURE_SCREENSHOTS !== "1") return;
  await page.screenshot({ path: `../../docs/verification/screenshots/0013-C-${name}-${page.viewportSize()?.width ?? 0}.png` });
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

type FileDoc = { revision?: number; places: Array<Record<string, unknown>>; days: Array<{ date: string; start?: string | null; places: unknown[] }>; schedule: unknown };

async function copied(page: Page, button: string): Promise<string> {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: button }).click();
  await expect(page.getByRole("button", { name: "已複製" })).toBeVisible();
  return page.evaluate(() => navigator.clipboard.readText());
}

async function setup(page: Page, context: Parameters<typeof signInAsNewUser>[0], baseURL: string | undefined, name: string) {
  const owner = await signInAsNewUser(context, baseURL ?? "");
  const tripId = await createTrip(owner.userId, name);
  await saveBaselineAsAdmin(tripId, baseline);
  await markBaselineConfirmedAsAdmin(tripId);
  await confirmTripAsAdmin(tripId);
  await setTripFieldsAsAdmin(tripId, { manual_schedule: true });
  const ids: string[] = [];
  for (const n of ["淺草寺", "晴空塔", "上野公園"]) {
    const id = await createItem(tripId, { name_zh: n });
    await setItemFieldsAsAdmin(id, { verification_status: "verified", lifecycle_status: "verified" });
    ids.push(id);
  }
  await setItemFieldsAsAdmin(ids[0] ?? "", { scheduled_date: "2026-12-01", scheduled_start: "09:00", scheduled_end: "10:00" });
  return { tripId, ids };
}

async function exported(page: Page, tripId: string): Promise<{ text: string; doc: FileDoc }> {
  await page.goto(`/trips/${tripId}/file`);
  const text = await copied(page, "複製給 AI");
  const file = text.slice(text.indexOf("# 行程設定檔"));
  return { text: file, doc: parse(file) as FileDoc };
}

test("排不下：列出原因並附驗證報告，「複製給 AI」複製報告；匯出含修訂號與唯讀的 schedule", async ({ page, context, baseURL }) => {
  const { tripId, ids } = await setup(page, context, baseURL, "驗證報告");
  const { text, doc } = await exported(page, tripId);
  expect(text).toMatch(/^revision: \d+$/m);
  expect(text).toContain("schedule:");
  expect(text).toContain('latest_end: "23:59"');
  expect(text).toContain("# 22. 收到 App 的驗證報告");
  await expect(page.getByRole("list", { name: "檔案內容" })).toContainText("修訂");

  // AI 把 12/2 排到 22:00 開始：三個地點排不下
  const short = (id: string) => id.replace(/-/g, "").slice(0, 8);
  const day2 = doc.days.find((d) => d.date === "2026-12-02");
  if (day2) {
    day2.start = "22:00";
    day2.places = [short(ids[1] ?? ""), short(ids[2] ?? "")];
  }
  const place = doc.places.find((p) => p.name === "上野公園");
  if (place) place.priority = "optional";
  await page.goto(`/trips/${tripId}/file/import`);
  await page.getByLabel("或貼上設定檔").fill(stringify(doc));
  await page.getByRole("button", { name: "檢查差異" }).click();
  // 五日 YAML 報告修正：排不下的問題在差異畫面以這份勾選計算（與確認相同），不能套用
  await expect(page.getByRole("heading", { name: "確認差異" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "排不下" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^套用 \d+ 項$/ })).toBeDisabled();
  await expectNoScroll(page, "排不下");
  await capture(page, "report-invalid");
  const report = await copied(page, "複製給 AI");
  expect(report).toMatch(/^以下是 App 檢查我剛才匯入的行程設定檔後的驗證報告/);
  expect(report).toContain('status: "failed"');
  expect(report).toContain('code: "DAY_OVERFLOW"');
  expect(report).toContain("adjustable_place_ids:");
  expect(report).toContain("刪除 optional 地點：上野公園");
  expect((await listItemsAsAdmin(tripId)).filter((i) => i.scheduled_date === "2026-12-02")).toHaveLength(0);
});

test("較舊的修訂：差異畫面警告並附報告；勾選刪除時確認訊息寫明修訂號", async ({ page, context, baseURL }) => {
  const { tripId, ids } = await setup(page, context, baseURL, "較舊的檔案");
  const { doc } = await exported(page, tripId);
  // 匯出之後在 App 改了晴空塔（修訂號增加）
  await setItemFieldsAsAdmin(ids[1] ?? "", { note: "之後在 App 修改" });
  doc.places = doc.places.filter((p) => p.name !== "上野公園");
  await page.goto(`/trips/${tripId}/file/import`);
  await page.getByLabel("或貼上設定檔").fill(stringify(doc));
  await page.getByRole("button", { name: "檢查差異" }).click();
  await expect(page.getByRole("heading", { name: "確認差異" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /檔案是第 \d+ 版，目前是第 \d+ 版/ })).toBeVisible();
  await expectNoScroll(page, "較舊的檔案");
  await capture(page, "stale");
  const report = await copied(page, "複製給 AI");
  expect(report).toContain('status: "needs_review"');
  expect(report).toContain('code: "STALE_REVISION"');

  await page.getByRole("checkbox", { name: "刪除 上野公園" }).check();
  let dialog = "";
  page.once("dialog", async (d) => {
    dialog = d.message();
    await d.accept();
  });
  await page.getByRole("button", { name: /^套用 \d+ 項$/ }).click();
  await expect(page.getByRole("heading", { name: "已套用" })).toBeVisible();
  expect(dialog).toMatch(/第 \d+ 版.*會刪除 1 項/);
  expect((await listItemsAsAdmin(tripId)).some((i) => i.name_zh === "上野公園")).toBe(false);
});
