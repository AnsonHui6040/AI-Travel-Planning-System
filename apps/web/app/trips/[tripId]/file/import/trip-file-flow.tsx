"use client";

import { FIELD_LABELS, type DiffEntry, type DiffSection } from "@atps/core";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { SafeLink } from "../../../../../components/safe-markdown";
import { copyText } from "../../../../../lib/copy-text";
import { REPORT_PROMPT } from "../../../../../lib/trip-file-guide";
import type { ConfirmResult, PreviewResult } from "../../../../../lib/server/trip-file-core";
import { confirmTripFileAction, previewTripFileAction } from "../actions";

// 決策 0012：匯入設定檔的三個畫面（同一個網址）：貼上或選擇檔案 → 差異 → 完成。
// 差異只存在畫面的狀態；確認時伺服器重新解析與計算，只套用勾選的 key。刪除預設不勾選，勾選後送出前再確認。
// 檔案內容一律當資料顯示（React 文字節點；連結經 SafeLink）。換畫面時切換的按鈕給不同 key
// 決策 0013 A：可能重複（只有名稱相同）的項目在詳情選擇更新或新增，伺服器以選擇重新計算差異；未選擇時不能套用
// 決策 0013 C：檔案錯誤與需要注意的差異（較舊的修訂、可能重複）附驗證報告，「複製給 AI」複製報告與修改的指令
// 五日 YAML 報告修正：每次改變勾選都由伺服器以同一份勾選重算（每日的時間與排不下的問題），確認時送回同一份勾選；
// 資料庫中已有的重複地點與清單標為「重複」，預設勾選刪除

type Step = "input" | "diff" | "done";
type Mode = Extract<PreviewResult, { state: "ok" }>["mode"];

const SECTION_LABELS: Record<DiffSection, string> = { trip: "行程設定", places: "地點", days: "每日", bookings: "預訂", checklists: "清單" };
const ACTION_LABELS: Record<DiffEntry["action"], string> = { add: "新增", change: "修改", remove: "刪除" };
const LABELS: Record<string, string> = { ...FIELD_LABELS, confirmation: "預約碼" };
const MAX_BYTES = 200_000;

function Back({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button className="ghost back-link" type="button" onClick={onClick}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M15 5l-7 7 7 7" />
      </svg>
      {label}
    </button>
  );
}

const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
const titleOf = (e: DiffEntry) => (e.section === "days" ? shortDate(e.title) : e.title);

export function TripFileFlow({ tripId, tripName }: { tripId: string; tripName: string }) {
  const [step, setStep] = useState<Step>("input");
  const [text, setText] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const [entries, setEntries] = useState<DiffEntry[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [baseVersion, setBaseVersion] = useState(0);
  const [mode, setMode] = useState<Mode>("none");
  const [open, setOpen] = useState<string | null>(null);
  const [result, setResult] = useState<ConfirmResult | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [report, setReport] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [blocking, setBlocking] = useState<string[]>([]);
  const [copyLabel, setCopyLabel] = useState("複製給 AI");
  const [pending, startTransition] = useTransition();
  // 連續改變勾選時只採用最後一次的結果
  const request = useRef(0);

  if (step === "input") {
    return (
      <main className="screen trip-file">
        <header className="screen-head">
          <Link className="back-link" href={`/trips/${tripId}/file`}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" />
            </svg>
            設定檔
          </Link>
          <h1>匯入設定檔</h1>
          <p>{tripName}</p>
        </header>
        <div className="screen-body file-input">
          <label className="file-upload">
            <span>檔案</span>
            <input
              type="file"
              accept=".yaml,.yml,application/yaml,text/yaml,text/plain"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (file.size > MAX_BYTES) {
                  setIssues([`檔案太大（上限 ${MAX_BYTES / 1000} KB）`]);
                  return;
                }
                setIssues([]);
                setText(await file.text());
              }}
            />
          </label>
          <label className="file-text">
            或貼上設定檔
            <textarea value={text} maxLength={MAX_BYTES} spellCheck={false} onChange={(e) => setText(e.target.value)} />
          </label>
          {issues.length > 0 ? (
            <div role="status" className="error">
              <ul aria-label="檔案錯誤" className="file-issues">
                {issues.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <div className="screen-actions">
          {report && issues.length > 0 ? (
            <button key="copy-report" className="secondary" type="button" onClick={() => setCopyLabel(copyText(REPORT_PROMPT + report) ? "已複製" : "複製失敗")}>
              {copyLabel}
            </button>
          ) : null}
          <button
            key="check"
            className="primary"
            type="button"
            disabled={pending || text.trim() === ""}
            onClick={() =>
              startTransition(async () => {
                setIssues([]);
                setReport(null);
                setCopyLabel("複製給 AI");
                const r = await previewTripFileAction({ tripId, text });
                if (r.state === "invalid") {
                  setIssues(r.issues);
                  setReport(r.report);
                } else if (r.state === "error") setIssues([r.message]);
                else {
                  setChoices({});
                  setReport(r.report);
                  setWarnings(r.warnings);
                  setBlocking(r.blocking);
                  setEntries(r.entries);
                  setSelected(new Set(r.selected));
                  setBaseVersion(r.baseVersion);
                  setMode(r.mode);
                  setOpen(null);
                  setResult(null);
                  setStep("diff");
                }
              })
            }
          >
            {pending ? "檢查中…" : "檢查差異"}
          </button>
        </div>
      </main>
    );
  }

  if (step === "done" && result?.ok) {
    return (
      <main className="screen trip-file">
        <header className="screen-head">
          <h1>{result.mode === "proposal" ? "已送出提案" : "已套用"}</h1>
          <p>{tripName}</p>
        </header>
        <div className="screen-body">
          <p role="status">{result.message}</p>
          {result.warnings.length > 0 ? (
            <ul aria-label="提醒" className="rows">
              {result.warnings.map((w) => (
                <li key={w}>
                  <div className="row">
                    <span className="row-name">{w}</span>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="screen-actions">
          <Link className="secondary" href={`/trips/${tripId}/file`}>
            設定檔
          </Link>
          <Link className="primary" href={`/trips/${tripId}/${result.mode === "proposal" ? "proposals" : "days"}`}>
            {result.mode === "proposal" ? "查看提案" : "查看行程"}
          </Link>
        </div>
      </main>
    );
  }

  const current = entries.find((e) => e.key === open);
  const removals = entries.filter((e) => e.action === "remove");
  const groups = (Object.keys(SECTION_LABELS) as DiffSection[])
    .map((section) => ({ title: SECTION_LABELS[section], items: entries.filter((e) => e.section === section && e.action !== "remove") }))
    .concat([{ title: "刪除", items: removals }])
    .filter((g) => g.items.length > 0);
  const count = selected.size;
  const removing = removals.filter((e) => selected.has(e.key)).length;
  const undecided = entries.filter((e) => e.match && e.match.choice === null && selected.has(e.key)).length;
  // 勾選或可能重複的選擇改變時，伺服器以同一份勾選重新計算差異（新出現的項目用預設勾選）
  function recompute(nextSelected: Set<string>, nextChoices: Record<string, string>) {
    const id = (request.current += 1);
    const known = entries.map((e) => e.key);
    setSelected(nextSelected);
    startTransition(async () => {
      const r = await previewTripFileAction({ tripId, text, choices: nextChoices, selected: [...nextSelected], known });
      if (id !== request.current) return;
      if (r.state !== "ok") {
        setResult({ ok: false, message: r.state === "invalid" ? (r.issues[0] ?? "檔案內容不正確") : r.message });
        return;
      }
      setChoices(nextChoices);
      setReport(r.report);
      setWarnings(r.warnings);
      setBlocking(r.blocking);
      setEntries(r.entries);
      setSelected(new Set(r.selected));
      setBaseVersion(r.baseVersion);
      setMode(r.mode);
      setResult(null);
    });
  }
  const choose = (key: string, value: string) => recompute(selected, { ...choices, [key]: value });
  // 勾選了刪除時，送出前再確認一次
  const stale = warnings.find((w) => w.includes("版"));
  function apply() {
    if (removing > 0 && !window.confirm(stale ? `${stale}。會刪除 ${removing} 項，確定套用？` : `會刪除 ${removing} 項，確定套用？`)) return;
    startTransition(async () => {
      const r = await confirmTripFileAction({ tripId, text, baseVersion, selected: [...selected], choices, staleConfirmed: removing > 0 && stale !== undefined });
      setResult(r);
      if (r.ok) setStep("done");
    });
  }
  const toggle = (key: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(key);
    else next.delete(key);
    recompute(next, choices);
  };

  return (
    <main className="screen wide trip-file">
      <header className="screen-head">
        <Back label="重新選擇檔案" onClick={() => setStep("input")} />
        <h1>確認差異</h1>
        <p>{tripName}</p>
      </header>
      <div className="split" data-detail={current ? "open" : "none"}>
        <section aria-label="差異" className="split-list">
          {entries.length === 0 ? (
            <p role="status">沒有差異</p>
          ) : (
            <div className="scroll-area">
              {groups.map((g) => (
                <section key={g.title} aria-label={g.title}>
                  <h2>{g.title}</h2>
                  <ul className="rows diff-rows">
                    {g.items.map((e) => (
                      <li key={e.key}>
                        <div className="row">
                          <input
                            type="checkbox"
                            aria-label={`${ACTION_LABELS[e.action]} ${titleOf(e)}`}
                            checked={selected.has(e.key)}
                            disabled={e.disabled !== null}
                            onChange={(ev) => toggle(e.key, ev.target.checked)}
                          />
                          <button className="ghost diff-open" type="button" aria-current={open === e.key ? "true" : undefined} onClick={() => setOpen(e.key)}>
                            <span className="row-name">{titleOf(e)}</span>
                            <span className={e.action === "remove" || e.disabled || (e.match && e.match.choice === null) ? "row-meta risk" : "row-meta"}>
                              {e.aiFilled ? <span className="tag">AI 填寫</span> : null}{" "}
                              {e.disabled ?? (e.match?.choice === null ? "可能重複" : e.duplicateOf ? "重複" : ACTION_LABELS[e.action])}
                            </span>
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
          {result && !result.ok ? (
            <p role="status" className="error">
              {result.message}
            </p>
          ) : blocking.length > 0 ? (
            <p role="status" className="error">
              {blocking[0]}
            </p>
          ) : undecided > 0 ? (
            <p role="status" className="error">
              {undecided} 項可能重複，尚未選擇更新或新增
            </p>
          ) : stale ? (
            <p role="status" className="error">
              {stale}
            </p>
          ) : null}
          <div className="screen-actions">
            {report ? (
              <button key="copy-report" className="secondary" type="button" onClick={() => setCopyLabel(copyText(REPORT_PROMPT + report) ? "已複製" : "複製失敗")}>
                {copyLabel}
              </button>
            ) : null}
            <button
              key="apply"
              className="primary"
              type="button"
              disabled={pending || count === 0 || undecided > 0 || blocking.length > 0}
              onClick={apply}
            >
              {pending ? "套用中…" : mode === "proposal" ? `送出提案（${count} 項）` : `套用 ${count} 項`}
            </button>
          </div>
        </section>
        <section aria-label="差異詳情" className="split-detail">
          {current ? (
            <div className="diff-detail">
              <Back label="差異" onClick={() => setOpen(null)} />
              <h2>
                {ACTION_LABELS[current.action]}
                {SECTION_LABELS[current.section]}：{titleOf(current)}
              </h2>
              {current.aiFilled ? (
                <p className="tags">
                  <span className="tag">AI 填寫</span>
                  {current.aiFilled.checked ? <span className="tag">查詢 {current.aiFilled.checked}</span> : null}
                  {current.aiFilled.source ? <SafeLink href={current.aiFilled.source}>來源</SafeLink> : null}
                </p>
              ) : null}
              {current.disabled ? <p className="error">{current.disabled}</p> : null}
              {current.match ? (
                <div className="match-choice" role="group" aria-label="可能重複">
                  {current.match.candidates.map((c) => (
                    <button
                      key={`update-${c.id}`}
                      className="secondary"
                      type="button"
                      aria-pressed={current.match?.choice === c.id}
                      disabled={pending}
                      onClick={() => choose(current.key, c.id)}
                    >
                      更新「{c.name}」
                    </button>
                  ))}
                  <button key="add" className="secondary" type="button" aria-pressed={current.match.choice === "add"} disabled={pending} onClick={() => choose(current.key, "add")}>
                    新增
                  </button>
                </div>
              ) : null}
              <dl className="diff-fields">
                {current.fields.map((f, k) => (
                  <div key={`${f.field}-${k}`} className="diff-field">
                    <dt>{LABELS[f.field] ?? f.field}</dt>
                    <dd>
                      {current.action === "change" ? <span className="diff-before">{f.before}</span> : null}
                      {f.after}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="screen-actions diff-detail-actions">
                <button key="close-detail" className="secondary" type="button" onClick={() => setOpen(null)}>
                  完成
                </button>
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}
