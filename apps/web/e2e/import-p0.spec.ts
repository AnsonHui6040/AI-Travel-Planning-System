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

// 五日 YAML 匯入測試報告的 P0 修正（決策 0013 補記）：
// 資料庫中已有的重複地點標為「重複」、預設勾選刪除；改變勾選時以同一份勾選重算（預覽與確認相同）；
// 航班預訂關聯機場，機場造訪接報到不加 45 分鐘；檔案屬於另一個行程時只報這一項。390 與 1280 不捲動

async function capture(page: Page, name: string) {
  if (process.env.CAPTURE_SCREENSHOTS !== "1") return;
  await page.screenshot({ path: `../../docs/verification/screenshots/0013-P0-${name}-${page.viewportSize()?.width ?? 0}.png` });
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

type FileDoc = { trip: Record<string, unknown>; places: Array<Record<string, unknown>>; days: Array<{ date: string; start?: string | null; places: unknown[] }> };

const short = (id: string) => id.replace(/-/g, "").slice(0, 8);

async function newTrip(ownerId: string, name: string) {
  const tripId = await createTrip(ownerId, name);
  await saveBaselineAsAdmin(tripId, baseline);
  await markBaselineConfirmedAsAdmin(tripId);
  await confirmTripAsAdmin(tripId);
  await setTripFieldsAsAdmin(tripId, { manual_schedule: true });
  return tripId;
}

async function exported(page: Page, tripId: string): Promise<{ text: string; doc: FileDoc }> {
  await page.goto(`/trips/${tripId}/file`);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "複製給 AI" }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const text = copied.slice(copied.indexOf("# 行程設定檔"));
  return { text, doc: parse(text) as FileDoc };
}

test("重複的機場預設勾選刪除；取消勾選時預覽以同一份勾選重算並擋下；關聯機場的航班不加 45 分鐘", async ({ page, context, baseURL }) => {
  const owner = await signInAsNewUser(context, baseURL ?? "");
  const tripId = await newTrip(owner.userId, "回程修正");
  const hotel = await createItem(tripId, { name_zh: "新宿飯店" });
  const airport = await createItem(tripId, { name_zh: "成田國際機場" });
  const duplicate = await createItem(tripId, { name_zh: "成田國際機場" });
  for (const id of [hotel, airport, duplicate]) await setItemFieldsAsAdmin(id, { verification_status: "verified", lifecycle_status: "verified" });
  await setItemFieldsAsAdmin(hotel, { scheduled_date: "2026-12-02", scheduled_start: "09:00", scheduled_end: "09:30", suggested_stay_minutes: 30 });
  await setItemFieldsAsAdmin(airport, { scheduled_date: "2026-12-02", scheduled_start: "10:00", scheduled_end: "11:00" });
  await setItemFieldsAsAdmin(duplicate, { scheduled_date: "2026-12-02", scheduled_start: "11:30", scheduled_end: "12:30" });

  // 回程航班 15:00 起飛（報到 13:00），關聯機場
  await page.goto(`/trips/${tripId}/bookings/new`);
  await page.getByLabel("類型").selectOption("flight");
  await page.getByLabel("標題").fill("BR197");
  await page.getByLabel("開始日期").fill("2026-12-02");
  await page.getByLabel("開始時間").fill("15:00");
  await page.getByLabel("結束日期").fill("2026-12-02");
  await page.getByLabel("結束時間").fill("19:00");
  await page.getByLabel("機場（關聯地點）").selectOption(airport);
  await expectNoScroll(page, "航班表單");
  await capture(page, "flight-form");
  await page.getByRole("button", { name: "儲存" }).click();
  await expect(page.getByText("起飛前 120 分鐘")).toBeVisible();

  // 對話 AI 的修改：刪除重複的機場，機場停留 150 分鐘（10:00–12:30，接 13:00 報到）
  const { doc } = await exported(page, tripId);
  doc.places = doc.places.filter((p) => p.id !== short(duplicate));
  const kept = doc.places.find((p) => p.id === short(airport));
  if (kept) kept.stay_minutes = 150;
  doc.days = doc.days.map((d) => (d.date === "2026-12-02" ? { date: d.date, start: "09:00", places: [short(hotel), short(airport)] } : d));
  await page.goto(`/trips/${tripId}/file/import`);
  await page.getByLabel("或貼上設定檔").fill(stringify(doc));
  await page.getByRole("button", { name: "檢查差異" }).click();
  await expect(page.getByRole("heading", { name: "確認差異" })).toBeVisible();

  const removal = page.getByRole("checkbox", { name: "刪除 成田國際機場" });
  await expect(removal).toBeChecked();
  await expect(page.getByRole("region", { name: "刪除" })).toContainText("重複");
  const apply = page.getByRole("button", { name: /^套用 \d+ 項$/ });
  await expect(apply).toBeEnabled();
  await expectNoScroll(page, "重複");
  await capture(page, "duplicate");

  // 取消勾選刪除：重複的機場放回報到前，預覽與確認一樣擋下
  await removal.uncheck();
  await expect(page.getByRole("status").filter({ hasText: "BR197 報到（15:00 起飛）" })).toBeVisible();
  await expect(apply).toBeDisabled();
  await expectNoScroll(page, "取消勾選");
  await capture(page, "unchecked");

  await removal.check();
  await expect(page.getByRole("status").filter({ hasText: "BR197 報到" })).toHaveCount(0);
  await expect(apply).toBeEnabled();
  page.once("dialog", (d) => d.accept());
  await apply.click();
  await expect(page.getByRole("heading", { name: "已套用" })).toBeVisible();

  const items = await listItemsAsAdmin(tripId);
  expect(items.some((i) => i.id === duplicate)).toBe(false);
  expect(items.find((i) => i.id === airport)).toMatchObject({ scheduled_date: "2026-12-02", scheduled_start: "10:00:00", scheduled_end: "12:30:00" });
});

test("檔案屬於另一個行程：只列出這一項（兩個行程的名稱、日期），報告附兩個行程", async ({ page, context, baseURL }) => {
  const owner = await signInAsNewUser(context, baseURL ?? "");
  const tripA = await newTrip(owner.userId, "0013 report");
  const tripB = await newTrip(owner.userId, "東京自由行");
  const id = await createItem(tripA, { name_zh: "淺草寺" });
  await setItemFieldsAsAdmin(id, { verification_status: "verified", lifecycle_status: "verified" });
  const { text } = await exported(page, tripA);
  await page.goto(`/trips/${tripB}/file/import`);
  await page.getByLabel("或貼上設定檔").fill(text);
  await page.getByRole("button", { name: "檢查差異" }).click();
  const issues = page.getByRole("list", { name: "檔案錯誤" }).getByRole("listitem");
  await expect(issues).toHaveCount(1);
  await expect(issues).toContainText("另一個行程「0013 report」");
  await expect(issues).toContainText("目前的行程是「東京自由行」");
  await expectNoScroll(page, "另一個行程");
  await capture(page, "other-trip");
  await page.getByRole("button", { name: "複製給 AI" }).click();
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain('code: "OTHER_TRIP"');
  expect(report).toContain("file_trip:");
  expect(report).not.toContain("UNKNOWN_ID");
});
