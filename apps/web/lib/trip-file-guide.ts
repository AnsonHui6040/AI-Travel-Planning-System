// 決策 0012：設定檔格式說明（格式說明頁）與「複製給 AI」的指令。內容與檔案開頭的註解（trip-file-text.ts）一致

export const AI_PROMPT =
  "以下是我的旅行行程設定檔。請先讀完整份檔案，沿用已有的 id、不要重複新增，以 schedule（App 計算的時間）判斷一天排不排得下，再依我的要求修改。查到的資料填 source（來源網址）與 checked（查詢日期 YYYY-MM-DD），只回傳完整 YAML（不要加 ``` 或說明文字，不要用錨點與別名）。\n我的要求：\n\n";

// 決策 0013 C：匯入或差異畫面「複製給 AI」：App 的驗證報告
export const REPORT_PROMPT =
  "以下是 App 檢查我剛才匯入的行程設定檔後的驗證報告。請依報告修正每一項（suggested_action 是建議做法），重新檢查受影響的日期，回傳完整的同一份 YAML（不要加 ``` 或說明文字）。\n\n";

export const GUIDE_SECTIONS: ReadonlyArray<{ key: string; label: string; fields: string; edit: string }> = [
  { key: "revision", label: "修訂號", fields: "App 產生，較舊的檔案匯入時警告", edit: "唯讀" },
  { key: "trip", label: "行程", fields: "name、destination、start_date、end_date、timezone", edit: "可改" },
  { key: "lodgings", label: "住宿", fields: "旅行基線的住宿", edit: "唯讀" },
  { key: "fixed_activities", label: "固定活動", fields: "已付款或已約好的活動", edit: "唯讀" },
  { key: "bookings", label: "預訂", fields: "kind、title、start、end（YYYY-MM-DD HH:mm）、location、note、place（航班填機場的地點 id）、buffer_minutes（航班報到，預設 120）", edit: "可改，時間不移動" },
  {
    key: "places",
    label: "地點",
    fields: "name、type、maps_url、address、stay_minutes、min_stay_minutes、priority（required、preferred、optional）、opening_hours、area、reservation、note、source、checked",
    edit: "可改，AI 填寫",
  },
  { key: "days", label: "每日", fields: "date、start（HH:mm）、places 的順序；再訪寫 {place, note}", edit: "可改，時間由 App 推算" },
  { key: "schedule", label: "App 計算的時間", fields: "計算時的 revision、到達、離開、到下一站的交通與來源（user、estimate、default、same_place）、最晚結束、固定活動與緩衝", edit: "唯讀，匯入時忽略" },
  { key: "checklists", label: "清單", fields: "kind（packing、todo）、title、items", edit: "可改" },
];

export const GUIDE_RULES: ReadonlyArray<string> = [
  "保留每一筆的 id；新增的地點、預訂、清單不寫 id",
  "days 裡的新地點寫 places 中相同的 name",
  "要刪除的直接從檔案移除，匯入時逐項確認",
  "查到的資料填 source 與 checked，App 標示「AI 填寫」",
  "maps_url 只接受 https 的 Google Maps 連結",
  "檔案不含預約碼；匯入時保留原本的預約碼",
  "只用基本 YAML：不要用錨點與別名（& 與 *）、合併鍵、標籤",
  "文字一律加雙引號；只有 version、revision、stay_minutes、min_stay_minutes、buffer_minutes、travel_minutes 是數字",
  "只改要求的部分；查不到的資料寫 null，不要編造",
  "只輸出 YAML，不要加 ``` 或說明文字",
  "已有的項目不要再新增，沿用 id；同一個地點再去寫 {place, note}",
  "先排固定活動、預訂與航班報到（起飛前 120 分鐘），航班的 place 填機場；以 schedule 判斷排不排得下",
  "排不下時依序：刪除重複、刪除 optional、移到其他天、縮短到 min_stay_minutes；不刪 required 與預訂",
  "收到驗證報告時修正每一項；無法解決時保留資料並加 YAML 註解",
];
