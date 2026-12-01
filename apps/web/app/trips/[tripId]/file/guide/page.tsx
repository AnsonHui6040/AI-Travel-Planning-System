import type { Metadata } from "next";
import Link from "next/link";
import { GUIDE_RULES, GUIDE_SECTIONS } from "../../../../../lib/trip-file-guide";
import "../file.css";

// 決策 0012：設定檔格式（使用者 2026-12-01 要求）。檔案區塊與規則；只有清單捲動

export const metadata: Metadata = { title: "設定檔格式" };

export default async function TripFileGuidePage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = await params;
  return (
    <main className="screen trip-file">
      <header className="screen-head">
        <Link className="back-link" href={`/trips/${tripId}/file`}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
          設定檔
        </Link>
        <h1>設定檔格式</h1>
      </header>
      <div className="scroll-area">
          <ul aria-label="檔案區塊" className="rows guide-sections">
            {GUIDE_SECTIONS.map((s) => (
              <li key={s.key}>
                <div className="row">
                  <span className="row-name">
                    <code>{s.key}</code> {s.label}
                  </span>
                  <span className="row-meta">{s.edit}</span>
                  <span className="guide-fields">{s.fields}</span>
                </div>
              </li>
            ))}
          </ul>
          <h2 className="guide-title">規則</h2>
          <ul aria-label="規則" className="guide-rules">
            {GUIDE_RULES.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
      </div>
    </main>
  );
}
