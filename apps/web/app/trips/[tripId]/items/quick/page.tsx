import type { Metadata } from "next";
import Link from "next/link";
import { hasAiKey } from "../../../../../lib/server/arrange";
import { loadTripHeader } from "../../../../../lib/server/trip-nav";
import { QuickAddForm } from "./quick-add-form";
import "../../file/file.css";

// 決策 0012 B：新增地點的第一步「丟進來」。一行一個 Google Maps 連結或名稱，放進候選清單後交給 AI 補資料
// （設定檔交給自己的對話 AI；有 App 內 AI 的 key 時也可用 App 內的匯入）。逐欄填寫的表單在「填寫表單」

export const metadata: Metadata = { title: "新增地點" };
export const dynamic = "force-dynamic";

export default async function QuickAddPage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = await params;
  const header = await loadTripHeader(tripId);
  const canEdit = header.state === "ok" && (header.role === "owner" || header.role === "companion") && header.tripStatus !== "ended" && header.tripStatus !== "archived";
  if (header.state !== "ok" || !canEdit) {
    return (
      <main className="screen trip-file">
        <header className="screen-head">
          <Link className="back-link" href={`/trips/${tripId}/days`}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" />
            </svg>
            行程
          </Link>
          <h1>新增地點</h1>
        </header>
        <p>{header.state === "signed_out" ? "請先登入。" : header.state === "ok" ? "只有 Owner 與 Companion 可以新增地點，且行程尚未結束。" : "找不到這個行程，或你不是成員。"}</p>
      </main>
    );
  }
  return <QuickAddForm tripId={tripId} tripName={header.tripName} aiKey={await hasAiKey()} />;
}
