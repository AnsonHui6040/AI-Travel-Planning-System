import { FEASIBILITY_LABELS, isDayBlocked, type ScheduleDay } from "@atps/core";
import type { DayDraftView } from "../day-draft";
import type { ProposalsView, ProposalView } from "../proposals";
import type { ScrubText } from "../scrub-core";

// 讀取工具的輸出整形（純函式）。只輸出行程結構：不含預約碼、全名、電話、電子郵件與備註；
// Google Maps 內容只有 place_id（D28）。名稱沿用行程中的項目名稱。
// 所有成員輸入的自由文字（項目名稱、造訪說明、提案摘要與原因、提出者名稱）都經 scrub 移除已知的全名、電話、電子郵件（S-07）。

type OkView = Extract<DayDraftView, { state: "ok" }>;

const OPEN_STATES = new Set(["candidate", "pending_verification", "verified"]);

export function roleOf(view: Pick<OkView, "isOwner" | "canEdit">): "owner" | "companion" | "viewer" {
  return view.isOwner ? "owner" : view.canEdit ? "companion" : "viewer";
}

function itemName(view: OkView, id: string | null, scrub: ScrubText): string | null {
  if (id === null) return null;
  const card = view.items[id];
  if (!card) return null;
  return scrub(card.visitNote ? `${card.nameZh}（${card.visitNote}）` : card.nameZh);
}

export function getTripOutput(view: OkView, tripId: string, scrub: ScrubText) {
  const placed = new Set<string>();
  const days = view.days.map((day) => {
    const entries = day.entries.map((entry, index) => {
      if (entry.kind === "fixed") return { order: index + 1, kind: "fixed" as const, name: scrub(entry.name), start: entry.start, end: entry.end };
      placed.add(entry.item_id);
      const card = view.items[entry.item_id];
      return {
        order: index + 1,
        kind: "item" as const,
        item_id: entry.item_id,
        name: itemName(view, entry.item_id, scrub) ?? "項目",
        start: entry.start,
        end: entry.end,
        type: card?.type ?? null,
        lifecycle: card?.lifecycle ?? null,
        verification_status: card?.verificationStatus ?? null,
        at_risk: card?.atRisk ?? false,
        place_id: card?.placeId ?? null,
        travel_minutes_before: entry.travel_minutes_before,
      };
    });
    return {
      date: day.date,
      status: day.status,
      blocked: isDayBlocked(day.issues, day.date),
      issue_count: day.issues.length,
      entries,
    };
  });
  const candidates = Object.values(view.items)
    .filter((card) => OPEN_STATES.has(card.lifecycle) && !placed.has(card.id))
    .map((card) => ({
      item_id: card.id,
      name: itemName(view, card.id, scrub) ?? scrub(card.nameZh),
      type: card.type,
      role: card.candidateRole,
      lifecycle: card.lifecycle,
      verification_status: card.verificationStatus,
      at_risk: card.atRisk,
      stay_minutes: card.stayMinutes,
      origin: card.origin,
      place_id: card.placeId,
    }));
  return {
    trip: {
      id: tripId,
      name: scrub(view.tripName),
      status: view.tripStatus,
      timezone: view.timezone,
      role: roleOf(view),
      base_version: view.baseVersion,
      manual_schedule: view.manualSchedule,
      start_date: view.days[0]?.date ?? null,
      end_date: view.days[view.days.length - 1]?.date ?? null,
    },
    days,
    candidates,
  };
}

// check_day：該日的 checkDay 問題（與畫面相同的十一項）。已批准的日期畫面顯示資料庫中的時段、不重新檢查，這裡同樣標示 checked: false
export function checkDayOutput(view: OkView, tripId: string, date: string, schedule: ScheduleDay | null, revision: number | null, scrub: ScrubText) {
  const day = view.days.find((d) => d.date === date);
  if (!day) return null;
  return {
    trip_id: tripId,
    date,
    status: day.status,
    checked: day.status === "draft",
    blocked: isDayBlocked(day.issues, date),
    issues: day.issues.map((issue) => ({
      check: issue.check,
      label: FEASIBILITY_LABELS[issue.check],
      blocking: issue.blocking,
      item_id: issue.item_id,
      item_name: itemName(view, issue.item_id, scrub),
    })),
    returned_to_candidates: day.returned.map((r) => ({
      item_id: r.item_id,
      item_name: itemName(view, r.item_id, scrub),
      checks: r.checks.map((c) => FEASIBILITY_LABELS[c]),
    })),
    // 設定檔匯出的每日時間（App 計算：到達、離開、交通分鐘、最晚結束）；基線未確認時沒有
    schedule,
    revision,
  };
}

export const PROPOSAL_STATUSES = ["pending", "applied", "rejected", "invalidated"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export function proposalOutput(proposal: ProposalView, scrub: ScrubText) {
  return {
    id: proposal.id,
    status: proposal.status,
    summary: scrub(proposal.summary),
    proposer: scrub(proposal.proposer),
    base_version: proposal.baseVersion,
    created_at: proposal.createdAt,
    dates: proposal.dates,
    operations: proposal.operations.map((op) => scrub(op)),
    reason: proposal.reason === null ? null : scrub(proposal.reason),
    version_kind: proposal.versionKind,
  };
}

export function listProposalsOutput(view: Extract<ProposalsView, { state: "ok" }>, tripId: string, status: ProposalStatus, scrub: ScrubText) {
  return {
    trip_id: tripId,
    status,
    current_version: view.currentVersion,
    can_decide: view.canDecide,
    proposals: view.proposals.filter((p) => p.status === status).map((p) => proposalOutput(p, scrub)),
  };
}
