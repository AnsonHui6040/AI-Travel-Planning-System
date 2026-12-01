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

// 決策 0013 A：同一份 AI 修改的檔案匯入兩次不重複建立；同一個地點在另一天再訪；
// 只有名稱相同時標示可能重複，選擇更新後沿用已有地點；390 與 1280 不捲動

async function capture(page: Page, name: string) {
  if (process.env.CAPTURE_SCREENSHOTS !== "1") return;
  await page.screenshot({ path: `../../docs/verification/screenshots/0013-A-${name}-${page.viewportSize()?.width ?? 0}.png` });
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

type FileDoc = {
  places: Array<Record<string, unknown>>;
  days: Array<{ date: string; places: Array<string | { place: string; note?: string }> }>;
  checklists: Array<Record<string, unknown>>;
};

async function importText(page: Page, tripId: string, text: string) {
  await page.goto(`/trips/${tripId}/file/import`);
  await page.getByLabel("或貼上設定檔").fill(text);
  await page.getByRole("button", { name: "檢查差異" }).click();
  await expect(page.getByRole("heading", { name: "確認差異" })).toBeVisible();
}

async function exportedFile(page: Page, tripId: string): Promise<string> {
  await page.goto(`/trips/${tripId}/file`);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "複製給 AI" }).click();
  await expect(page.getByRole("button", { name: "已複製" })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  return copied.slice(copied.indexOf("# 行程設定檔"));
}

async function setup(page: Page, context: Parameters<typeof signInAsNewUser>[0], baseURL: string | undefined, name: string) {
  const owner = await signInAsNewUser(context, baseURL ?? "");
  const tripId = await createTrip(owner.userId, name);
  await saveBaselineAsAdmin(tripId, baseline);
  await markBaselineConfirmedAsAdmin(tripId);
  await confirmTripAsAdmin(tripId);
  await setTripFieldsAsAdmin(tripId, { manual_schedule: true });
  const ids: Record<string, string> = {};
  for (const n of ["淺草寺", "晴空塔"]) {
    ids[n] = await createItem(tripId, { name_zh: n });
    await setItemFieldsAsAdmin(ids[n] ?? "", { verification_status: "verified", lifecycle_status: "verified" });
  }
  await setItemFieldsAsAdmin(ids["淺草寺"] ?? "", { scheduled_date: "2026-12-01", scheduled_start: "09:00", scheduled_end: "10:00" });
  await setItemFieldsAsAdmin(ids["晴空塔"] ?? "", { scheduled_date: "2026-12-01", scheduled_start: "10:30", scheduled_end: "11:30" });
  return { tripId, ids };
}

test("同一份 AI 修改的檔案匯入兩次：不重複建立地點、再訪與清單；再訪在行程中顯示說明", async ({ page, context, baseURL }) => {
  const { tripId, ids } = await setup(page, context, baseURL, "重複匯入");
  const doc = parse(await exportedFile(page, tripId)) as FileDoc;
  const sensoji = String(doc.places.find((p) => p.name === "淺草寺")?.id);
  doc.places.push({ name: "成田國際機場", type: "activity", stay_minutes: 60 });
  const day2 = doc.days.find((d) => d.date === "2026-12-02");
  if (day2) day2.places = [{ place: sensoji, note: "再去求籤" }, "成田國際機場"];
  doc.checklists.push({ kind: "todo", title: "回程準備", items: [{ text: "退房" }, { text: "買伴手禮" }] });
  const aiText = stringify(doc);

  await importText(page, tripId, aiText);
  await expect(page.getByRole("checkbox", { name: "新增 成田國際機場" })).toBeChecked();
  await expectNoScroll(page, "差異");
  await capture(page, "first-import");
  await page.getByRole("button", { name: /^套用 \d+ 項$/ }).click();
  await expect(page.getByRole("heading", { name: "已套用" })).toBeVisible();

  // 同一份檔案再匯入：沒有差異
  await importText(page, tripId, aiText);
  await expect(page.getByText("沒有差異")).toBeVisible();
  await capture(page, "second-import");

  const items = await listItemsAsAdmin(tripId);
  expect(items.filter((i) => i.name_zh === "成田國際機場")).toHaveLength(1);
  const visit = items.find((i) => i.visit_of === ids["淺草寺"]);
  expect(visit).toMatchObject({ name_zh: "淺草寺", visit_note: "再去求籤", scheduled_date: "2026-12-02", scheduled_start: "09:00:00" });
  expect(items).toHaveLength(4);
  // 清單（service role 沒有清單的權限）：以匯出的檔案檢查
  const after = parse(await exportedFile(page, tripId)) as FileDoc;
  expect(after.checklists.filter((c) => c.title === "回程準備").map((c) => (c.items as unknown[]).length)).toEqual([2]);
  expect(after.places.filter((p) => p.name === "成田國際機場")).toHaveLength(1);

  await page.goto(`/trips/${tripId}/days?date=2026-12-02`);
  await expect(page.getByText("淺草寺（再去求籤）")).toBeVisible();
});

test("只有名稱相同：標示可能重複，未選擇前不能套用；選擇更新後沿用已有地點", async ({ page, context, baseURL }) => {
  const { tripId, ids } = await setup(page, context, baseURL, "名稱相同的地點");
  const doc = parse(await exportedFile(page, tripId)) as FileDoc;
  // AI 把晴空塔的 id 弄丟、又改了內容
  const sky = doc.places.find((p) => p.name === "晴空塔");
  if (sky) {
    delete sky.id;
    sky.note = "傍晚人多";
  }
  const day1 = doc.days.find((d) => d.date === "2026-12-01");
  if (day1) day1.places = day1.places.map((p) => (p === String(ids["晴空塔"]).replace(/-/g, "").slice(0, 8) ? "晴空塔" : p));
  await importText(page, tripId, stringify(doc));

  await expect(page.getByText("可能重複", { exact: true })).toBeVisible();
  await expect(page.getByText("1 項可能重複，尚未選擇更新或新增")).toBeVisible();
  await expect(page.getByRole("button", { name: /^套用 \d+ 項$/ })).toBeDisabled();
  await expectNoScroll(page, "可能重複");
  await capture(page, "maybe-duplicate");

  await page.getByRole("button", { name: /晴空塔/ }).first().click();
  const detail = page.getByRole("region", { name: "差異詳情" });
  await detail.getByRole("button", { name: "更新「晴空塔」" }).click();
  await expect(detail.getByRole("button", { name: "更新「晴空塔」" })).toHaveAttribute("aria-pressed", "true");
  await expectNoScroll(page, "選擇更新");
  await capture(page, "maybe-chosen");
  if ((page.viewportSize()?.width ?? 0) < 1024) await detail.getByRole("button", { name: "完成" }).click();
  await page.getByRole("button", { name: /^套用 \d+ 項$/ }).click();
  await expect(page.getByRole("heading", { name: "已套用" })).toBeVisible();

  const items = await listItemsAsAdmin(tripId);
  expect(items.filter((i) => i.name_zh === "晴空塔")).toEqual([expect.objectContaining({ id: ids["晴空塔"], note: "傍晚人多", scheduled_date: "2026-12-01" })]);
});
