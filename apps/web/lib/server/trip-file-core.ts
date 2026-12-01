import { diffTripFile, editMode, memberChange, planTripFileApply, validationReport, type ApplyPlan, type DiffEntry, type FileState } from "@atps/core";
import { changePayload, uuid, type ChangePayload, type TripFile, type TripFileData } from "@atps/schemas";
import { describeIssue, fieldLabel, parseTripFileText, stringifyReport, type TextIssue } from "../trip-file-text";
import type { EditContext } from "./item-edit-core";

// 決策 0012：設定檔匯入的 Server Action 邏輯（可測試；資料庫存取由 deps 提供）。
// 預覽：解析與驗證（錯誤指出行與欄位）→ 以 core 的 diffTripFile 列出差異，不寫入。
// 確認：伺服器重新解析與計算（不信任畫面送回的差異），只套用勾選的項目，
// 以 apply_trip_file 在一個交易內經既有的寫入路徑寫入；鎖定後 Owner 直接套用、Companion 成為提案（決策 0011）。
// 預約碼不匯出；檔案中有寫時才更新（省略表示不變），只在這裡處理（core 的計算不讀取預約碼）。

export interface TripFileLoaded {
  state: FileState;
  edit: EditContext;
  role: "owner" | "companion" | "viewer";
  // 預訂的預約碼是否已填寫（只用於差異顯示，不讀出值給畫面）
  codes: Map<string, string | null>;
}

export interface ApplyArgs {
  baseVersion: number;
  settings: ApplyPlan["settings"];
  mode: "none" | "direct" | "applied" | "proposal";
  change: ChangePayload | { operations: ApplyPlan["operations"] } | null;
  draft: Array<{ itemId: string; date: string; start: string; end: string }>;
  dates: string[];
  bookings: {
    insert: Array<Record<string, unknown>>;
    update: Array<{ id: string; data: Record<string, unknown> }>;
    remove: string[];
  };
  lists: ApplyPlan["checklists"];
}

export class TripFileStoreError extends Error {
  constructor(readonly reason: "forbidden" | "stale" | "state" | "invalid" | "limit" | "unknown") {
    super(`設定檔套用失敗（${reason}）`);
  }
}

export interface TripFileDeps {
  getUser: () => Promise<{ id: string } | null>;
  checkRateLimit: (endpoint: string, limit: number, windowSeconds: number) => Promise<boolean>;
  load: (tripId: string) => Promise<TripFileLoaded | null>;
  apply: (tripId: string, args: ApplyArgs) => Promise<void>;
  warnings: (tripId: string, dates: string[]) => Promise<string[]>;
  newId: () => string;
  // 查詢日期的上限：地球上最晚的時區的今天
  today: () => string;
  logError: (message: string) => void;
}

// 決策 0013 C：report 是交給對話 AI 的驗證報告（YAML）；差異可以套用但需要注意時（較舊的修訂、可能重複）也有報告。
// 五日 YAML 報告修正：selected 是這次計算用的勾選（畫面以它為準，確認時送回）；blocking 是以這份勾選計算時不能套用的問題
export type PreviewResult =
  | {
      state: "ok";
      entries: DiffEntry[];
      baseVersion: number;
      mode: "none" | "direct" | "applied" | "proposal";
      warnings: string[];
      report: string | null;
      blocking: string[];
      selected: string[];
    }
  | { state: "invalid"; issues: string[]; report: string }
  | { state: "error"; message: string };

export type ConfirmResult = { ok: true; mode: "none" | "direct" | "applied" | "proposal"; message: string; warnings: string[] } | { ok: false; message: string };

const RATE = { endpoint: "trip.file", limit: 30, windowSeconds: 60 } as const;
export const MAX_DIRECT_OPERATIONS = 100;
export const MAX_CHANGE_OPERATIONS = 50;

function split(file: TripFile): { data: TripFileData; codes: Array<string | null | undefined> } {
  const codes = file.bookings.map((b) => b.confirmation_code);
  const bookings = file.bookings.map((b) => {
    const rest = { ...b };
    delete rest.confirmation_code;
    return rest;
  });
  return { data: { ...file, bookings }, codes };
}

async function guard(deps: TripFileDeps, input: unknown) {
  if (!(await deps.getUser())) return { error: "需要登入" };
  if (!(await deps.checkRateLimit(RATE.endpoint, RATE.limit, RATE.windowSeconds))) return { error: "操作過於頻繁，請稍後再試" };
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const tripId = uuid.safeParse(raw.tripId);
  if (!tripId.success || typeof raw.text !== "string") return { error: "內容不正確" };
  const loaded = await deps.load(tripId.data);
  if (!loaded) return { error: "找不到這個行程，或你不是成員" };
  if (loaded.role === "viewer") return { error: "只有 Owner 與 Companion 可以匯入" };
  const parsed = parseTripFileText(raw.text);
  if (!parsed.ok) return { issues: parsed.issues.map(describeIssue), parseIssues: parsed.issues };
  return { tripId: tripId.data, loaded, parsed, raw, choices: choicesOf(raw.choices), selected: keysOf(raw.selected), known: keysOf(raw.known) };
}

// 畫面送回的勾選與已列出的 key（只接受字串，數量有上限）；沒有送時為 null
function keysOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((k): k is string => typeof k === "string" && k.length <= 80).slice(0, 2000);
}

// 決策 0013 A：可能重複的選擇（place:new:<index> 或 booking:new:<index> → 已有紀錄的 id 或 add）
function choicesOf(value: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, choice] of Object.entries(value as Record<string, unknown>).slice(0, 500)) {
    if (/^(place|booking):new:\d{1,4}$/.test(key) && typeof choice === "string" && /^(add|[0-9a-f]{8,32})$/.test(choice)) out.set(key, choice);
  }
  return out;
}

// 預約碼：只比較是否不同，不顯示值
function codeEntries(entries: DiffEntry[], loaded: TripFileLoaded, data: TripFileData, codes: Array<string | null | undefined>): DiffEntry[] {
  const out = [...entries];
  const exportedIds = new Map(loaded.state.bookings.map((b) => [b.id, b.id.replace(/-/g, "")]));
  data.bookings.forEach((b, i) => {
    const code = codes[i];
    if (code === undefined) return;
    const label = (v: string | null | undefined) => (v ? "已填寫" : "（空）");
    if (b.id === undefined) {
      const entry = out.find((e) => e.key === `booking:new:${i}`);
      if (entry && code) entry.fields = [...entry.fields, { field: "confirmation", before: "", after: "已填寫" }];
      return;
    }
    const id = [...exportedIds.entries()].find(([, compact]) => compact.startsWith(b.id ?? "-"))?.[0];
    if (!id || (loaded.codes.get(id) ?? null) === (code ?? null)) return;
    const field = { field: "confirmation", before: label(loaded.codes.get(id)), after: code ? "已更新" : "（空）" };
    const key = `booking:${b.id}`;
    const entry = out.find((e) => e.key === key);
    if (entry) entry.fields = [...entry.fields, field];
    else out.push({ key, section: "bookings", action: "change", title: b.title ?? "", fields: [field], aiFilled: null, disabled: null, defaultSelected: true, path: ["bookings", i], match: null });
  });
  return out;
}

function modeOf(loaded: TripFileLoaded, plan: ApplyPlan): ApplyArgs["mode"] | "closed" {
  if (plan.operations.length === 0) return "none";
  const locked = loaded.edit.tripStatus === "locked" || loaded.edit.tripStatus === "in_progress";
  const statusOf = (date: string) => loaded.edit.days.find((d) => d.date === date)?.status ?? (locked ? "approved" : "draft");
  return editMode(loaded.edit.tripStatus, plan.dates.map(statusOf), loaded.role === "owner" ? "owner" : "companion");
}

export async function previewTripFile(deps: TripFileDeps, input: unknown): Promise<PreviewResult> {
  const g = await guard(deps, input);
  if ("error" in g) return { state: "error", message: g.error ?? "" };
  if ("issues" in g) {
    const report = validationReport({ issues: [], warnings: [], revision: { file: null, current: null }, parseIssues: (g.parseIssues ?? []).map(parseIssue) });
    return { state: "invalid", issues: g.issues ?? [], report: stringifyReport(report) };
  }
  const { loaded, parsed, choices, selected, known } = g;
  const { data, codes } = split(parsed.file);
  const role = loaded.role === "owner" ? "owner" : "companion";
  const selection = selected ? { selected: new Set(selected), known: new Set(known ?? []) } : {};
  const result = diffTripFile(loaded.state, data, { today: deps.today(), role, choices, ...selection });
  const revision = { file: data.revision ?? null, current: loaded.state.trip.revision ?? null };
  if (!result.ok) {
    const report = validationReport({ issues: result.issues, warnings: [], revision, lineOf: parsed.lineOf });
    return {
      state: "invalid",
      issues: result.issues.map((i) => describeIssue({ line: parsed.lineOf(i.path), field: fieldLabel(i.path), message: i.message })),
      report: stringifyReport(report),
    };
  }
  const entries = codeEntries(result.entries, loaded, data, codes);
  // 預約碼的項目（只在伺服器加入）：畫面已列出時沿用勾選，新的預設勾選
  const chosen = new Set(result.selected);
  for (const e of entries) {
    if (e.disabled !== null || result.entries.includes(e)) continue;
    if (!selected || !known?.includes(e.key) || selected.includes(e.key)) chosen.add(e.key);
  }
  const plan = planTripFileApply(loaded.state, data, { selected: chosen, today: deps.today(), newId: deps.newId, choices });
  const mode = plan.ok ? modeOf(loaded, plan.plan) : "none";
  if (mode === "closed") return { state: "error", message: "行程已結束，不能再匯入" };
  const needsReport = result.blocking.length > 0 || result.warnings.length > 0;
  const report = needsReport ? stringifyReport(validationReport({ issues: result.blocking, warnings: result.warnings, revision: result.revision, lineOf: parsed.lineOf })) : null;
  return {
    state: "ok",
    entries,
    baseVersion: loaded.edit.baseVersion,
    mode,
    warnings: result.warnings.map((w) => w.message),
    report,
    blocking: result.blocking.map((i) => i.message),
    selected: entries.filter((e) => chosen.has(e.key)).map((e) => e.key),
  };
}

export async function confirmTripFile(deps: TripFileDeps, input: unknown): Promise<ConfirmResult> {
  const g = await guard(deps, input);
  if ("error" in g) return { ok: false, message: g.error ?? "" };
  if ("issues" in g) return { ok: false, message: g.issues?.[0] ?? "檔案格式不正確" };
  const { tripId, loaded, parsed, raw, choices } = g;
  const baseVersion = Number(raw.baseVersion);
  const selectedRaw = g.selected ?? [];
  if (!Number.isInteger(baseVersion)) return { ok: false, message: "內容不正確" };
  if (baseVersion !== loaded.edit.baseVersion) return { ok: false, message: "行程剛被修改，請重新匯入檔案" };

  const { data, codes } = split(parsed.file);
  const role = loaded.role === "owner" ? "owner" : "companion";
  // 與預覽同一份計算：送回的勾選就是完整的勾選（每日的時間與排不下的檢查都以它計算）
  const diff = diffTripFile(loaded.state, data, { today: deps.today(), role, choices, selected: new Set(selectedRaw) });
  if (!diff.ok) return { ok: false, message: diff.issues[0]?.code === "OTHER_TRIP" ? (diff.issues[0]?.message ?? "") : "檔案與目前的行程不符，請重新匯入" };
  // 可能重複：勾選的項目必須已選擇更新或新增；沒有勾選的視為新增（不會建立）
  for (const e of diff.entries) {
    if (!e.match || e.match.choice !== null) continue;
    if (selectedRaw.includes(e.key)) return { ok: false, message: "有可能重複的項目尚未選擇更新或新增" };
    choices.set(e.key, "add");
  }
  const entries = codeEntries(diff.entries, loaded, data, codes);
  const allowed = new Set(entries.filter((e) => e.disabled === null).map((e) => e.key));
  const selected = new Set(selectedRaw.filter((k) => allowed.has(k)));
  if (selected.size === 0) return { ok: false, message: "沒有勾選要套用的項目" };
  const blocking = diff.blocking[0];
  if (blocking) return { ok: false, message: blocking.message };
  // 決策 0013 E：較舊的檔案勾選了刪除時，需要另外確認
  const stale = diff.warnings.find((w) => w.code === "STALE_REVISION");
  if (stale && raw.staleConfirmed !== true && entries.some((e) => e.action === "remove" && selected.has(e.key))) {
    return { ok: false, message: `檔案比目前的行程舊，套用刪除前請再確認（${stale.message}）` };
  }

  const planned = planTripFileApply(loaded.state, data, { selected, today: deps.today(), newId: deps.newId, choices, requireChoices: true });
  if (!planned.ok) return { ok: false, message: planned.issues[0]?.message ?? "檔案內容不正確" };
  const plan = planned.plan;
  const mode = modeOf(loaded, plan);
  if (mode === "closed") return { ok: false, message: "行程已結束，不能再匯入" };
  if (plan.settings && role !== "owner") return { ok: false, message: "只有 Owner 可以修改行程設定" };

  // 預約碼：新預訂一併寫入；已有的預訂只在勾選且與目前不同時更新
  const bookings: ApplyArgs["bookings"] = {
    insert: plan.bookings.insert.map((b) => ({ ...b.data, ...(codes[b.ref] ? { confirmation_code: codes[b.ref] } : {}) })),
    update: plan.bookings.update.map((u) => ({ id: u.id, data: { ...u.data } })),
    remove: plan.bookings.remove,
  };
  data.bookings.forEach((b, i) => {
    const code = codes[i];
    if (code === undefined || b.id === undefined || !selected.has(`booking:${b.id}`)) return;
    const id = loaded.state.bookings.find((s) => s.id.replace(/-/g, "").startsWith(b.id ?? "-"))?.id;
    if (!id || (loaded.codes.get(id) ?? null) === (code ?? null)) return;
    const existing = bookings.update.find((u) => u.id === id);
    if (existing) existing.data.confirmation_code = code;
    else bookings.update.push({ id, data: { confirmation_code: code } });
  });

  let change: ApplyArgs["change"] = null;
  if (mode === "direct") {
    if (plan.operations.length > MAX_DIRECT_OPERATIONS) return { ok: false, message: `變更太多（${plan.operations.length} 項），請取消部分項目後分次匯入` };
    change = { operations: plan.operations };
  } else if (mode === "applied" || mode === "proposal") {
    if (plan.operations.length > MAX_CHANGE_OPERATIONS) return { ok: false, message: `變更太多（${plan.operations.length} 項），請取消部分項目後分次匯入` };
    const payload = memberChange(plan.operations, loaded.edit.items, "匯入設定檔");
    const checked = changePayload.safeParse(payload);
    if (!checked.success) return { ok: false, message: "變更內容不正確" };
    change = checked.data;
  }
  const draft = loaded.edit.manualSchedule
    ? []
    : loaded.edit.days.filter((d) => d.status === "draft").flatMap((d) => d.placements.map((p) => ({ itemId: p.itemId, date: d.date, start: p.start, end: p.end })));

  try {
    await deps.apply(tripId, { baseVersion, settings: plan.settings, mode, change, draft, dates: plan.dates, bookings, lists: plan.checklists });
  } catch (error) {
    if (error instanceof TripFileStoreError) {
      if (error.reason === "stale") return { ok: false, message: "行程剛被修改，請重新匯入檔案" };
      if (error.reason === "forbidden") return { ok: false, message: "沒有權限套用這些變更" };
      if (error.reason === "state") return { ok: false, message: "行程或某天已批准，請重新匯入檔案" };
      if (error.reason === "invalid") return { ok: false, message: "內容不符合規則（例如日期不在行程期間內），行程沒有變更" };
      if (error.reason === "limit") return { ok: false, message: "預訂或清單已達上限" };
    }
    deps.logError("套用設定檔失敗");
    return { ok: false, message: "套用失敗，行程沒有變更，請稍後再試" };
  }
  const warnings = plan.dates.length > 0 && mode !== "proposal" ? await deps.warnings(tripId, plan.dates) : [];
  const count = selected.size;
  const message = mode === "proposal" ? `已送出提案（${count} 項），批准後生效` : mode === "applied" ? `已套用 ${count} 項，其他成員會收到通知` : `已套用 ${count} 項`;
  return { ok: true, mode, message, warnings };
}

// YAML 與欄位格式的錯誤 → 驗證報告（沒有欄位的是 YAML 語法錯誤）
function parseIssue(issue: TextIssue): { code: "INVALID_YAML" | "INVALID_FIELD"; line: number | null; field: string | null; message: string } {
  return { code: issue.field === null ? "INVALID_YAML" : "INVALID_FIELD", line: issue.line, field: issue.field, message: issue.message };
}
