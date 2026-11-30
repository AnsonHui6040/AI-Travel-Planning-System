import type { Metadata } from "next";
import Link from "next/link";
import { loadTripHeader } from "../../../../../lib/server/trip-nav";
import { TripFileFlow } from "./trip-file-flow";
import "../file.css";

// 決策 0012：匯入設定檔。貼上或選擇檔案 → 差異（新增、修改、刪除，可取消個別項目）→ 套用。
// 每個畫面一個主要按鈕，390×844 與 1280×800 不用捲動（只有清單捲動）

export const metadata: Metadata = { title: "匯入設定檔" };
export const dynamic = "force-dynamic";

export default async function TripFileImportPage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = await params;
  const header = await loadTripHeader(tripId);
  const canEdit = header.state === "ok" && (header.role === "owner" || header.role === "companion");
  if (header.state !== "ok" || !canEdit) {
    return (
      <main className="screen trip-file">
        <header className="screen-head">
          <Link className="back-link" href={`/trips/${tripId}/more`}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" />
            </svg>
            更多
          </Link>
          <h1>匯入設定檔</h1>
        </header>
        <p>{header.state === "signed_out" ? "請先登入。" : header.state === "ok" ? "只有 Owner 與 Companion 可以匯入。" : "找不到這個行程，或你不是成員。"}</p>
      </main>
    );
  }
  return <TripFileFlow tripId={tripId} tripName={header.tripName} />;
}
