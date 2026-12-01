import { fieldLabel, type ValidationReport } from "@atps/core";
import { TRIP_FILE_LIMITS, tripFile, type TripFile } from "@atps/schemas";
import { Document, isAlias, isMap, isNode, isPair, isScalar, isSeq, LineCounter, parseAllDocuments, visit, type Node } from "yaml";
import type { z } from "zod";

// 決策 0012：行程設定檔的 YAML 文字。匯出時附上規則與給對話 AI 的說明（註解）；匯入時檔案是外部資料：
// 大小上限、只接受單一文件、不接受自訂標籤，以版本 1 的 schema 驗證（未知欄位拒絕）。
// 對話 AI 或序列化工具產生的合法 YAML 先整理再驗證（2026-12-01 使用者回報匯入失敗）：
// 去掉程式碼圍欄與前後說明；錨點、別名與合併鍵展開（別名展開次數有上限）；沒有引號的數字照原文當文字（id 開頭的 0 不會消失），
// 只有 version、revision、stay_minutes、min_stay_minutes、buffer_minutes、travel_minutes 是數字（schedule 是唯讀的，匯入時忽略）。錯誤指出第幾行與欄位，不包含檔案的其他內容。

// 檔案中可以是數字的欄位；其他沒有引號的數字照原文當文字
const NUMERIC_KEYS = new Set(["version", "revision", "stay_minutes", "min_stay_minutes", "buffer_minutes", "travel_minutes"]);
// 錨點與別名展開次數上限（防止展開爆量）；一般行程即使每個地點都引用同一份營業日也遠低於此數
const MAX_ALIAS_COUNT = 200;

// 對話 AI 常把 YAML 包在 ```yaml 程式碼圍欄裡，前後加說明：只取圍欄內的內容
export function unwrapTripFileText(text: string): string {
  // 圍欄必須在行首（檔案開頭的規則註解也提到 ```，不能當作圍欄）
  const fenced = /(?:^|\n)```[\w-]*[^\S\n]*\n([\s\S]*?)\n```[^\S\n]*(?:\n|$)/.exec(text);
  return fenced?.[1] !== undefined ? fenced[1] : text;
}

export const TRIP_FILE_HEADER = `# 行程設定檔（版本 1）
#
# 給 AI 的說明：這是一份旅行行程。請依使用者的要求修改後，回傳完整的同一份 YAML，不要加其他文字。
# 1. 保留每一筆的 id，不要修改或自己產生 id；新增的地點、預訂、清單與清單項目不要寫 id。
# 2. 時間格式：每日 start 與營業時間為 "HH:mm"（24 小時制）；預訂的 start、end 為 "YYYY-MM-DD HH:mm"（當地時間）。
# 3. 不要移動 fixed_activities（固定活動）與 bookings（預訂）的時間；lodgings、fixed_activities、revision 與 schedule 是唯讀的。
# 4. 每天的 places 依順序列出地點：已有的地點寫 id，新地點寫與 places 中相同的 name。時間由 App 依出發時間、停留與交通推算。
# 5. 上網查到的資料（營業時間、停留、地區、預約、Google Maps 連結）請填 source（來源網址）與 checked（查詢日期 YYYY-MM-DD）。
# 6. maps_url 只接受 https 的 Google Maps 連結；不知道時寫 null。不要加入評分、照片或其他欄位。
# 7. 要刪除的地點直接從 places 與 days 移除；App 匯入時會列出差異，由使用者確認。
#
# YAML 格式：
# 8. 只用基本 YAML：物件、清單、文字、數字、true／false、null。不要用錨點與別名（& 與 *）、合併鍵（<<）、標籤（!!）或多份文件（---）；
#    內容相同也要每一筆完整寫出。用程式產生 YAML 時關閉自動產生錨點。
# 9. 文字一律加雙引號，包括 id、日期、時間、網址與列舉值；只有 version、revision、stay_minutes、min_stay_minutes、buffer_minutes、
#    travel_minutes 是數字，true／false 與 null 不加引號。
# 10. 兩個空格縮排，不用 Tab；不要用多行文字（| 或 >）。
# 11. 不要新增沒有的欄位、重複的鍵或重複的 id；days 裡的地點必須是 places 中的 id 或新地點的 name。
# 12. 只改使用者要求的部分，其餘照原樣保留；不要改既有清單項目的 checked，新增的清單項目 checked 為 false。
# 13. 查不到或無法確認的資料寫 null，不要編造來源、日期或網址。
# 14. 使用者的要求與唯讀資料或預訂時間衝突時，保留唯讀資料與預訂時間。
# 15. 輸出前檢查語法、欄位、id 與地點引用；只輸出 YAML 本身，不要加 \`\`\` 或任何說明文字。
#
# 規劃：
# 16. 先讀完整份檔案：已有的地點、預訂、清單與項目不要再新增一次，沿用原本的 id。
# 17. 同一個地點再去一次：在 days 寫 {place: "id", note: "這次做什麼"}，不要新增同名地點。
# 18. 先排固定活動、預訂與航班報到（起飛前 buffer_minutes 分鐘，預設 120），再排其他地點。航班預訂的 place 填機場的地點 id：
#     機場造訪接報到時不另加交通與緩衝，沒有機場造訪時以到機場的交通計算。
# 19. 不要只把停留時間加總：以 schedule（App 計算的到達、離開、交通與交通來源）判斷一天排不排得下；schedule 的 revision 是計算時的版本，
#     修改地點後 schedule 不再準確，以匯入時的驗證報告為準。
# 20. 排不下時依序：刪除重複的造訪 → 刪除 optional 地點 → 把可移動的地點移到其他天 → 把停留縮短到 min_stay_minutes。
# 21. 不可刪除 priority 為 required 的地點、已付款的固定活動與預訂。
# 22. 收到 App 的驗證報告（validation）時，修正每一項錯誤，並重新檢查受影響的日期。
# 23. 無法解決時保留原本的資料，在該處加 YAML 註解（# 開頭）說明原因。
#
# 欄位：type 為 attraction、restaurant、shopping、photography、activity；reservation 為 none、recommended、required；
# priority 為 required（必去）、preferred（想去）、optional（可刪）；
# opening_hours 每一段為 {days: [mon, tue, ...], open, close} 或 {date: YYYY-MM-DD, open, close}；
# 預訂的 kind 為 flight、lodging、restaurant、ticket、transport、other；清單的 kind 為 packing、todo。
`;

export function stringifyTripFile(file: unknown): string {
  const doc = new Document(file, { version: "1.2" });
  return `${TRIP_FILE_HEADER}\n${doc.toString({ lineWidth: 0, defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN", nullStr: "null" })}`;
}

// 決策 0013 C：驗證報告（YAML 區塊，交給對話 AI）
export function stringifyReport(report: ValidationReport): string {
  return new Document(report, { version: "1.2" }).toString({ lineWidth: 0, defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN", nullStr: "null" });
}

export interface TextIssue {
  line: number | null;
  field: string | null;
  message: string;
}

export type ParseResult = { ok: true; file: TripFile; lineOf: (path: ReadonlyArray<string | number>) => number | null } | { ok: false; issues: TextIssue[] };

// places.3.maps_url → places 第 4 筆 的 maps_url（core 的 fieldLabel）
export { fieldLabel };

function issueMessage(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case "unrecognized_keys":
      return `不認識的欄位：${issue.keys.join("、")}`;
    case "invalid_type":
      return issue.input === undefined ? "缺少這個欄位" : `格式不正確（應為${issue.expected === "array" ? "清單" : issue.expected === "object" ? "物件" : issue.expected === "string" ? "文字" : issue.expected === "number" ? "數字" : issue.expected === "boolean" ? " true 或 false" : issue.expected}）`;
    case "invalid_value":
      return `只能是 ${issue.values.map(String).join("、")}`;
    case "too_big":
      return issue.origin === "array" ? `最多 ${String(issue.maximum)} 筆` : issue.origin === "string" ? `最多 ${String(issue.maximum)} 字` : `不可大於 ${String(issue.maximum)}`;
    case "too_small":
      return issue.origin === "string" ? "不可為空" : issue.origin === "array" ? `至少 ${String(issue.minimum)} 筆` : `不可小於 ${String(issue.minimum)}`;
    case "invalid_format":
      return issue.format === "date" ? "日期格式須為 YYYY-MM-DD" : "格式不正確";
    case "invalid_union":
      return "格式不正確";
    case "custom":
      return issue.message;
    default:
      return issue.message;
  }
}

const decline = (line: number | null, message: string): ParseResult => ({ ok: false, issues: [{ line, field: null, message }] });

export function parseTripFileText(raw: string): ParseResult {
  const text = unwrapTripFileText(raw);
  if (new TextEncoder().encode(text).length > TRIP_FILE_LIMITS.bytes) return decline(null, `檔案太大（上限 ${TRIP_FILE_LIMITS.bytes / 1000} KB）`);
  if (text.trim() === "") return decline(null, "檔案是空的");
  const counter = new LineCounter();
  const docs = parseAllDocuments(text, { version: "1.2", schema: "core", merge: true, uniqueKeys: true, prettyErrors: false, lineCounter: counter });
  if (!Array.isArray(docs)) return decline(null, "YAML 格式不正確");
  if (docs.length !== 1) return decline(null, "只能有一份文件（不要使用 ---）");
  const doc = docs[0];
  if (!doc) return decline(null, "檔案是空的");
  const lineAt = (offset: number | undefined) => (offset === undefined ? null : counter.linePos(offset).line);
  const error = doc.errors[0];
  if (error) return decline(lineAt(error.pos[0]), "YAML 格式不正確，請檢查縮排、冒號與引號");

  const unsafe: Array<{ line: number | null; message: string }> = [];
  visit(doc, {
    Node(_, node) {
      if (node.tag) unsafe.push({ line: lineAt(node.range?.[0]), message: "不支援自訂標籤（!!）" });
      return unsafe.length > 0 ? visit.BREAK : undefined;
    },
  });
  const first = unsafe[0];
  if (first) return decline(first.line, first.message);

  // 另一次走訪：有 Scalar 時 yaml 不再對純量呼叫 Node，標籤檢查要先完成
  visit(doc, {
    // 沒有引號的數字：除 version、stay_minutes、buffer_minutes 外照原文當文字
    Scalar(_, node, path) {
      if (typeof node.value !== "number" || node.type !== "PLAIN" || typeof node.source !== "string") return;
      const parent = path[path.length - 1];
      const key = isPair(parent) && isScalar(parent.key) ? parent.key.value : null;
      if (isSeq(parent) || (typeof key === "string" && !NUMERIC_KEYS.has(key))) node.value = node.source;
    },
  });

  let json: unknown;
  try {
    json = doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT });
  } catch (error) {
    return decline(null, error instanceof ReferenceError ? "別名太多，請把每一筆完整寫出" : "YAML 格式不正確");
  }

  const lineOf = (path: ReadonlyArray<string | number>): number | null => {
    let node: unknown = doc.contents;
    let last: Node | null = isNode(node) ? node : null;
    for (const part of path) {
      if (isMap(node)) {
        const pair = node.items.find((p) => isPair(p) && isScalar(p.key) && p.key.value === part);
        if (!pair) break;
        if (isNode(pair.key)) last = pair.key;
        node = pair.value;
      } else if (node && typeof node === "object" && "items" in node && Array.isArray((node as { items: unknown[] }).items)) {
        const next = (node as { items: unknown[] }).items[Number(part)];
        if (next === undefined) break;
        node = next;
        if (isNode(next)) last = next;
      } else break;
      if (isNode(node) && !isAlias(node)) last = node;
    }
    return lineAt(last?.range?.[0]);
  };

  const parsed = tripFile.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 20).map((issue): TextIssue => {
      const path = issue.path.filter((p): p is string | number => typeof p !== "symbol");
      const keyPath = issue.code === "unrecognized_keys" && issue.keys[0] ? [...path, issue.keys[0]] : path;
      return { line: lineOf(keyPath), field: fieldLabel(path), message: issueMessage(issue) };
    });
    return { ok: false, issues };
  }
  return { ok: true, file: parsed.data, lineOf };
}

export function describeIssue(issue: TextIssue): string {
  const where = [issue.line !== null ? `第 ${issue.line} 行` : null, issue.field].filter(Boolean).join("，");
  return where ? `${where}：${issue.message}` : issue.message;
}

// 下載的檔名：行程名稱去掉檔名不允許的字元
export function tripFileName(tripName: string): string {
  return `${tripName.replace(/[\\/:*?"<>|\r\n]+/g, " ").trim() || "trip"}.yaml`;
}
