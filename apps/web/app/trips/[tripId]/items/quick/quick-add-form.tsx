"use client";

import Link from "next/link";
import { useActionState } from "react";
import type { QuickAddResult } from "../../../../../lib/server/quick-add-core";
import { quickAddPlaces } from "../actions";

// 決策 0012 B：快速加入。送出後換成完成畫面：主要按鈕「交給 AI 補資料」到設定檔；有 App 內 AI 的 key 時另有「App 內的 AI」。
// textarea 不受控（React 19 在 Server Action 後會重設表單），失敗時以伺服器帶回的文字重新建立

export function QuickAddForm({ tripId, tripName, aiKey }: { tripId: string; tripName: string; aiKey: boolean }) {
  const [state, action, pending] = useActionState<QuickAddResult | null, FormData>(quickAddPlaces, null);
  if (state?.ok) {
    return (
      <main className="screen trip-file">
        <header className="screen-head">
          <h1>{state.mode === "proposal" ? "已送出提案" : "已加入"}</h1>
          <p>{tripName}</p>
        </header>
        <div className="screen-body">
          <p role="status">{state.message}</p>
          <ul aria-label="加入的地點" className="rows file-summary">
            {state.added.map((name) => (
              <li key={name}>
                <div className="row">
                  <span className="row-name">{name}</span>
                  <span className="row-meta">候選清單</span>
                </div>
              </li>
            ))}
            {state.skipped.map((name) => (
              <li key={`skip-${name}`}>
                <div className="row">
                  <span className="row-name">{name}</span>
                  <span className="row-meta">已在行程中</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div className="screen-actions">
          <Link className="secondary" href={`/trips/${tripId}/days`}>
            行程
          </Link>
          {aiKey ? (
            <Link className="secondary" href={`/trips/${tripId}/import`}>
              App 內的 AI
            </Link>
          ) : null}
          <Link className="primary" href={`/trips/${tripId}/file`}>
            交給 AI 補資料
          </Link>
        </div>
      </main>
    );
  }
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
        <p>{tripName}</p>
      </header>
      <form action={action} className="screen-body file-input quick-add">
        <input type="hidden" name="tripId" value={tripId} />
        <label className="file-text">
          Google Maps 連結或名稱，一行一個
          <textarea key={state && !state.ok ? `retry-${state.issues.length}-${state.message}` : "new"} name="text" maxLength={60_000} spellCheck={false} required defaultValue={state && !state.ok ? state.text : undefined} />
        </label>
        {state && !state.ok ? (
          <div role="status" className="error">
            <p>{state.message}</p>
            {state.issues.length > 0 ? (
              <ul aria-label="需要修正的行" className="file-issues">
                {state.issues.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <div className="screen-actions">
          <Link className="secondary" href={`/trips/${tripId}/items/new`}>
            填寫表單
          </Link>
          <button className="primary" type="submit" disabled={pending}>
            {pending ? "加入中…" : "加入"}
          </button>
        </div>
      </form>
    </main>
  );
}
