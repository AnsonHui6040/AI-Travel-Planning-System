"use client";

import { useState } from "react";
import { AI_PROMPT } from "../../../../lib/trip-file-guide";

// 決策 0012：複製給 AI（手機上直接貼到對話 AI）：指令加整份設定檔。檔案內容與下載相同，由同一個端點取得

export function CopyFileButton({ tripId }: { tripId: string }) {
  const [label, setLabel] = useState("複製給 AI");
  return (
    <button
      className="secondary"
      type="button"
      onClick={async () => {
        try {
          const response = await fetch(`/api/trips/${tripId}/file`, { cache: "no-store" });
          if (!response.ok) throw new Error("下載失敗");
          await navigator.clipboard.writeText(AI_PROMPT + (await response.text()));
          setLabel("已複製");
        } catch {
          setLabel("複製失敗");
        }
      }}
    >
      {label}
    </button>
  );
}
