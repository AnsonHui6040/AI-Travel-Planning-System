import type { Metadata } from "next";
import Link from "next/link";
import { AI_FILLED_STALE_DAYS, exportTripFile, staleAiFilled } from "@atps/core";
import { loadTripFileContext } from "../../../../lib/server/trip-file-state";
import { stringifyTripFile, tripFileName } from "../../../../lib/trip-file-text";
import { FileActions } from "./file-actions";
import "./file.css";

// 決策 0012：行程設定檔。下載（或複製）整個行程的 YAML，交給自己的對話 AI 修改後匯入。
// 一個畫面一件事、一個主要按鈕；由「更多」與「行程」標題列進入

export const metadata: Metadata = { title: "設定檔" };
export const dynamic = "force-dynamic";

export default async function TripFilePage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = await params;
  const ctx = await loadTripFileContext(tripId);
  const back = (
    <Link className="back-link" href={`/trips/${tripId}/more`}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M15 5l-7 7 7 7" />
      </svg>
      更多
    </Link>
  );
  if (!ctx || ctx.role === "viewer") {
    return (
      <main className="screen trip-file">
        <header className="screen-head">
          {back}
          <h1>設定檔</h1>
        </header>
        <p>{!ctx ? "找不到這個行程，或旅行基線尚未確認。" : "只有 Owner 與 Companion 可以下載設定檔。"}</p>
      </main>
    );
  }
  const { state } = ctx;
  const today = new Date().toISOString().slice(0, 10);
  const aiFilled = state.places.filter((p) => p.filledBy === "ai").length;
  const stale = staleAiFilled(state.places, today).length;
  const scheduled = state.days.reduce((sum, d) => sum + d.placements.length, 0);
  const rows: Array<{ name: string; meta: string; risk?: boolean }> = [
    { name: "行程", meta: `${state.baseline.start_date.slice(5).replace("-", "/")}–${state.baseline.end_date.slice(5).replace("-", "/")}，${state.days.length} 天` },
    { name: "地點", meta: `${state.places.length} 個，已排入 ${scheduled} 個` },
    { name: "預訂", meta: `${state.bookings.length} 筆` },
    { name: "清單", meta: `${state.checklists.length} 個` },
    { name: "AI 填寫", meta: stale > 0 ? `${aiFilled} 個，${stale} 個超過 ${AI_FILLED_STALE_DAYS} 天` : `${aiFilled} 個`, risk: stale > 0 },
    // 決策 0013 E：修訂號（匯入較舊的檔案時警告）
    { name: "修訂", meta: `第 ${state.trip.revision ?? 1} 版` },
  ];
  return (
    <main className="screen trip-file">
      <header className="screen-head">
        {back}
        <h1>設定檔</h1>
        <div className="file-head-line">
          <p>{state.trip.name}</p>
          <Link className="guide-link" href={`/trips/${tripId}/file/guide`}>
            格式說明
          </Link>
        </div>
      </header>
      <div className="screen-body">
        <ul aria-label="檔案內容" className="rows file-summary">
          {rows.map((r) => (
            <li key={r.name}>
              <div className="row">
                <span className="row-name">{r.name}</span>
                <span className={r.risk ? "row-meta risk" : "row-meta"}>{r.meta}</span>
              </div>
            </li>
          ))}
        </ul>
      </div>
      <FileActions tripId={tripId} text={stringifyTripFile(exportTripFile(state))} fileName={tripFileName(state.trip.name)} />
    </main>
  );
}
