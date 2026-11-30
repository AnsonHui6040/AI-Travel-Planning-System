"use client";

import { useState } from "react";

// 決策 0012：複製設定檔（手機上直接貼到對話 AI）。內容與下載相同，由同一個端點取得

export function CopyFileButton({ tripId }: { tripId: string }) {
  const [label, setLabel] = useState("複製");
  return (
    <button
      className="secondary"
      type="button"
      onClick={async () => {
        try {
          const response = await fetch(`/api/trips/${tripId}/file`, { cache: "no-store" });
          if (!response.ok) throw new Error("下載失敗");
          await navigator.clipboard.writeText(await response.text());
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
