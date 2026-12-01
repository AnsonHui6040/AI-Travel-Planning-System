"use client";

import Link from "next/link";
import { useState } from "react";
import { AI_PROMPT } from "../../../../lib/trip-file-guide";

// 決策 0012：複製給 AI 與下載。檔案內容由頁面在伺服器端產生後傳入，不另外請求下載端點：
// 手機經區域網路以 http 開啟時不是安全環境，瀏覽器不帶 Sec-Fetch-Site（端點會拒絕），也沒有 navigator.clipboard，
// 而且先等網路請求再複製會失去點擊，iOS 不允許寫入剪貼簿

function copyText(text: string): boolean {
  if (window.isSecureContext && navigator.clipboard) {
    void navigator.clipboard.writeText(text);
    return true;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.className = "copy-buffer";
  document.body.appendChild(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, text.length);
  try {
    return document.execCommand("copy");
  } finally {
    area.remove();
  }
}

export function FileActions({ tripId, text, fileName }: { tripId: string; text: string; fileName: string }) {
  const [label, setLabel] = useState("複製給 AI");
  return (
    <div className="screen-actions">
      <button className="secondary" type="button" onClick={() => setLabel(copyText(AI_PROMPT + text) ? "已複製" : "複製失敗")}>
        {label}
      </button>
      <Link className="secondary" href={`/trips/${tripId}/file/import`}>
        匯入
      </Link>
      <button
        className="primary"
        type="button"
        onClick={() => {
          const url = URL.createObjectURL(new Blob([text], { type: "text/yaml;charset=utf-8" }));
          const link = document.createElement("a");
          link.href = url;
          link.download = fileName;
          document.body.appendChild(link);
          link.click();
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
        }}
      >
        下載
      </button>
    </div>
  );
}
