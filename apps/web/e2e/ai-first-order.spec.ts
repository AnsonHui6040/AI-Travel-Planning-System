import { expect, test, type Page } from "@playwright/test";
import {
  countVersionsAsAdmin,
  createItem,
  createTrip,
  listItemsAsAdmin,
  listProposalsAsAdmin,
  markBaselineConfirmedAsAdmin,
  confirmTripAsAdmin,
  saveBaselineAsAdmin,
  scheduleItemAsAdmin,
  setDayStatusAsAdmin,
  setItemFieldsAsAdmin,
  setTripFieldsAsAdmin,
  signInAsNewUser,
} from "./support/auth";

// 決策 0012 B：AI 為主的編輯順序。新增地點先「丟進來」（一行一個 Google Maps 連結或名稱）→ 交給 AI 補資料；
// 每天的出發時間：改了之後依停留＋交通重排；依地區排序；鎖定後 Owner 直接套用、Companion 提案；390 與 1280 不捲動、不重疊

async function capture(page: Page, name: string) {
  if (process.env.CAPTURE_SCREENSHOTS !== "1") return;
  await page.screenshot({ path: `../../docs/verification/screenshots/0012-B-${name}-${page.viewportSize()?.width ?? 0}.png` });
}

async function expectNoScroll(page: Page, name: string) {
  const result = await page.evaluate(() => ({
    doc: { scroll: document.documentElement.scrollHeight, inner: window.innerHeight },
    overflow: [...document.querySelectorAll<HTMLElement>("main, main *")]
      .filter((el) => {
        const style = getComputedStyle(el);
        return (style.overflowY === "auto" || style.overflowY === "scroll" || el.tagName === "MAIN") && el.scrollHeight > el.clientHeight + 1;
      })
      // 清單（.scroll-area）與貼上的內容（輸入欄）可以在自己的範圍內捲動
      .filter((el) => !el.classList.contains("scroll-area") && el.tagName !== "TEXTAREA")
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
  }));
  expect(result.doc.scroll, `${name}：文件高度`).toBeLessThanOrEqual(result.doc.inner);
  expect(result.overflow, `${name}：只有清單捲動`).toEqual([]);
}

async function expectNoOverlap(page: Page, name: string) {
  const problems = await page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>("main input:not([type=hidden]), main select, main textarea, main button, main a.primary, main a.secondary")].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.checkVisibility({ checkVisibilityCSS: true, contentVisibilityAuto: true });
    });
    const label = (el: HTMLElement) => `${el.tagName.toLowerCase()}[${el.getAttribute("name") ?? el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 12) ?? ""}]`;
    const out: string[] = [];
    const width = document.documentElement.clientWidth;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.left < -0.5 || r.right > width + 0.5) out.push(`${label(el)} 超出畫面`);
    }
    for (let i = 0; i < els.length; i += 1) {
      for (let j = i + 1; j < els.length; j += 1) {
        const a = els[i] as HTMLElement;
        const b = els[j] as HTMLElement;
        if (a.contains(b) || b.contains(a)) continue;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const x = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const y = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (x > 1 && y > 1) out.push(`${label(a)} 與 ${label(b)} 重疊`);
      }
    }
    return out;
  });
  expect(problems, `${name}：輸入欄與按鈕不超出畫面、不重疊`).toEqual([]);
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

const slots = (items: Array<Record<string, unknown>>) =>
  items
    .filter((i) => i.scheduled_date)
    .sort((a, b) => String(a.scheduled_start).localeCompare(String(b.scheduled_start)))
    .map((i) => `${String(i.scheduled_start).slice(0, 5)} ${String(i.name_zh)}`);

test("規劃中：依地區排序、改出發時間重排；新增地點一行一個連結或名稱，再交給 AI 補資料", async ({ page, context, baseURL }) => {
  const owner = await signInAsNewUser(context, baseURL ?? "");
  const tripId = await createTrip(owner.userId, "AI 為主的順序");
  await saveBaselineAsAdmin(tripId, baseline);
  await markBaselineConfirmedAsAdmin(tripId);
  await confirmTripAsAdmin(tripId);
  await setTripFieldsAsAdmin(tripId, { manual_schedule: true });
  for (const [name, area, start, end] of [
    ["淺草寺", "淺草", "09:00", "10:00"],
    ["新宿御苑", "新宿", "10:30", "11:30"],
    ["仲見世", "淺草", "12:00", "13:00"],
  ] as const) {
    const id = await createItem(tripId, { name_zh: name });
    await setItemFieldsAsAdmin(id, { verification_status: "verified", lifecycle_status: "verified", area, scheduled_date: "2026-12-01", scheduled_start: start, scheduled_end: end });
  }

  await page.goto(`/trips/${tripId}/days?date=2026-12-01`);
  await expect(page.getByLabel("出發")).toHaveValue("09:00");
  await expectNoScroll(page, "行程");
  await expectNoOverlap(page, "行程");
  await capture(page, "days");

  await page.getByRole("button", { name: "依地區排序" }).click();
  await expect(page.getByRole("status").filter({ hasText: "已儲存" })).toBeVisible();
  await expect.poll(async () => slots(await listItemsAsAdmin(tripId))).toEqual(["09:00 淺草寺", "10:30 仲見世", "12:00 新宿御苑"]);

  await page.getByLabel("出發").fill("10:00");
  await page.getByRole("button", { name: "重排時間" }).click();
  await expect.poll(async () => slots(await listItemsAsAdmin(tripId))).toEqual(["10:00 淺草寺", "11:30 仲見世", "13:00 新宿御苑"]);
  await expect(page.getByLabel("出發")).toHaveValue("10:00");

  // 1 丟進來：新增地點
  await page.getByRole("link", { name: "新增地點" }).click();
  await expect(page.getByRole("heading", { name: "新增地點" })).toBeVisible();
  await expectNoScroll(page, "新增地點");
  await expectNoOverlap(page, "新增地點");
  await capture(page, "quick-add");
  const textbox = page.getByLabel("Google Maps 連結或名稱，一行一個");
  await textbox.fill("一蘭拉麵\nhttps://evil.example/maps");
  await page.getByRole("button", { name: "加入" }).click();
  await expect(page.getByRole("list", { name: "需要修正的行" })).toContainText("第 2 行：只接受 https 的 Google Maps 連結或名稱");
  await expect(textbox).toHaveValue("一蘭拉麵\nhttps://evil.example/maps");
  expect(await listItemsAsAdmin(tripId)).toHaveLength(3);

  await textbox.fill("一蘭拉麵\nhttps://www.google.com/maps/place/%E6%99%B4%E7%A9%BA%E5%A1%94/@35.71,139.81,17z\n淺草寺");
  await page.getByRole("button", { name: "加入" }).click();
  await expect(page.getByRole("heading", { name: "已加入" })).toBeVisible();
  await expect(page.getByRole("list", { name: "加入的地點" })).toContainText("已在行程中");
  await expectNoScroll(page, "已加入");
  await capture(page, "quick-added");
  const items = await listItemsAsAdmin(tripId);
  expect(items.find((i) => i.name_zh === "晴空塔")).toMatchObject({ maps_url: "https://www.google.com/maps/place/%E6%99%B4%E7%A9%BA%E5%A1%94/@35.71,139.81,17z", place_id: null, filled_by: "user", scheduled_date: null });
  expect(items.find((i) => i.name_zh === "一蘭拉麵")).toMatchObject({ filled_by: "user", verification_status: "user_confirmed", scheduled_date: null });
  expect(items).toHaveLength(5);

  // 2 交給 AI 補資料：到設定檔（沒有 App 內 AI 的 key 時不顯示 App 內的匯入）
  await expect(page.getByRole("link", { name: "App 內的 AI" })).toHaveCount(0);
  await page.getByRole("link", { name: "交給 AI 補資料" }).click();
  await expect(page.getByRole("heading", { name: "設定檔" })).toBeVisible();
  await expect(page.getByRole("list", { name: "檔案內容" })).toContainText("5 個，已排入 3 個");
});

test("鎖定後：Owner 改出發時間直接套用，Companion 成為提案", async ({ page, context, browser, baseURL }) => {
  const owner = await signInAsNewUser(context, baseURL ?? "");
  const otherContext = await browser.newContext({ viewport: page.viewportSize() });
  const companion = await signInAsNewUser(otherContext, baseURL ?? "");
  const tripId = await createTrip(owner.userId, "鎖定後的出發時間", [{ userId: companion.userId, role: "companion" }]);
  await saveBaselineAsAdmin(tripId, baseline);
  await markBaselineConfirmedAsAdmin(tripId);
  await confirmTripAsAdmin(tripId);
  for (const [name, start, end] of [
    ["淺草寺", "09:00", "10:00"],
    ["晴空塔", "10:30", "11:30"],
  ] as const) {
    const id = await createItem(tripId, { name_zh: name });
    await scheduleItemAsAdmin(tripId, id, "2026-12-01", start, end);
  }
  await setDayStatusAsAdmin(tripId, "2026-12-01", "approved");
  await setDayStatusAsAdmin(tripId, "2026-12-02", "approved");

  await page.goto(`/trips/${tripId}/days?date=2026-12-01`);
  await page.getByLabel("出發").fill("08:00");
  await page.getByRole("button", { name: "重排時間" }).click();
  await expect(page.getByRole("status").filter({ hasText: "已套用" })).toBeVisible();
  expect(slots(await listItemsAsAdmin(tripId))).toEqual(["08:00 淺草寺", "09:30 晴空塔"]);
  expect(await countVersionsAsAdmin(tripId)).toBe(1);

  const other = await otherContext.newPage();
  await other.goto(`/trips/${tripId}/days?date=2026-12-01`);
  await other.getByLabel("出發").fill("10:00");
  await other.getByRole("button", { name: "重排時間" }).click();
  await expect(other.getByRole("status").filter({ hasText: "已送出提案" })).toBeVisible();
  expect((await listProposalsAsAdmin(tripId)).filter((p) => p.status === "pending")).toHaveLength(1);
  expect(slots(await listItemsAsAdmin(tripId))).toEqual(["08:00 淺草寺", "09:30 晴空塔"]);
  await otherContext.close();
});
