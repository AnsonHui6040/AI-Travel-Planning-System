// 決策 0012：設定檔格式說明（格式說明頁）與「複製給 AI」的指令。內容與檔案開頭的註解（trip-file-text.ts）一致

export const AI_PROMPT =
  "以下是我的旅行行程設定檔。請依我的要求修改，查到的資料填 source（來源網址）與 checked（查詢日期 YYYY-MM-DD），只回傳完整 YAML（不要加 ``` 或說明文字，不要用錨點與別名）。\n我的要求：\n\n";

export const GUIDE_SECTIONS: ReadonlyArray<{ key: string; label: string; fields: string; edit: string }> = [
  { key: "trip", label: "行程", fields: "name、destination、start_date、end_date、timezone", edit: "可改" },
  { key: "lodgings", label: "住宿", fields: "旅行基線的住宿", edit: "唯讀" },
  { key: "fixed_activities", label: "固定活動", fields: "已付款或已約好的活動", edit: "唯讀" },
  { key: "bookings", label: "預訂", fields: "kind、title、start、end（YYYY-MM-DD HH:mm）、location、note、buffer_minutes（航班報到，預設 120）", edit: "可改，時間不移動" },
  {
    key: "places",
    label: "地點",
    fields: "name、type、maps_url、stay_minutes、opening_hours、area、reservation、note、source、checked",
    edit: "可改，AI 填寫",
  },
  { key: "days", label: "每日", fields: "date、start（HH:mm）、places 的順序", edit: "可改，時間由 App 推算" },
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
  "文字一律加雙引號；只有 version、stay_minutes、buffer_minutes 是數字",
  "只改要求的部分；查不到的資料寫 null，不要編造",
  "只輸出 YAML，不要加 ``` 或說明文字",
];
