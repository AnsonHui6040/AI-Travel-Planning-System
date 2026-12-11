import type { DayDraftView } from "../day-draft";
import type { ProposalsView } from "../proposals";
import type { TripFileContext } from "../trip-file-state";

// 測試用的假資料：一個三天的行程（第 1 天草案、第 2 天已批准、第 3 天空）
export const TRIP = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
export const ITEM_A = "b0000000-0000-4000-8000-000000000001";
export const ITEM_B = "b0000000-0000-4000-8000-000000000002";
export const ITEM_C = "b0000000-0000-4000-8000-000000000003";

type OkView = Extract<DayDraftView, { state: "ok" }>;

const card = (id: string, nameZh: string, over: Partial<OkView["items"][string]> = {}): OkView["items"][string] => ({
  id,
  nameZh,
  visitNote: null,
  stayMinutes: 60,
  verificationStatus: "verified",
  atRisk: false,
  photo: { kind: "none" } as never,
  type: "attraction",
  address: "東京都台東區 1-1-1",
  note: "私人備註 090-1234-5678",
  placeId: null,
  origin: "ai",
  lifecycle: "verified",
  candidateRole: "primary",
  scheduledDate: null,
  filledBy: "ai",
  sourceUrl: null,
  checkedAt: null,
  mapsUrl: null,
  area: null,
  zoneId: null,
  ...over,
});

export function okDayView(over: Partial<OkView> = {}): OkView {
  return {
    state: "ok",
    tripName: "東京五日",
    tripStatus: "planning",
    timezone: "Asia/Tokyo",
    canEdit: true,
    isOwner: true,
    reverifyEnabled: false,
    canApprove: true,
    baseVersion: 3,
    manualSchedule: false,
    days: [
      {
        date: "2027-03-01",
        zone_ids: [],
        backups: [],
        unplaced: [],
        status: "draft",
        entries: [
          { kind: "fixed", name: "航班", start: "08:00", end: "10:00" },
          { kind: "item", item_id: ITEM_A, category: "flexible", start: "11:00", end: "12:00", travel_minutes_before: 20, movable_from: "09:00", movable_to: "18:00" },
        ],
        issues: [{ check: "opening_hours", date: "2027-03-01", item_id: ITEM_A, blocking: true }],
        returned: [{ item_id: ITEM_B, date: "2027-03-01", checks: ["closed_day"] }],
      },
      { date: "2027-03-02", zone_ids: [], backups: [], unplaced: [], status: "approved", entries: [], issues: [], returned: [] },
      { date: "2027-03-03", zone_ids: [], backups: [], unplaced: [], status: "draft", entries: [], issues: [], returned: [] },
    ],
    items: {
      [ITEM_A]: card(ITEM_A, "淺草寺", { placeId: "ChIJ-asakusa" }),
      [ITEM_B]: card(ITEM_B, "上野公園", { candidateRole: "backup", verificationStatus: "partially_verified" }),
      [ITEM_C]: card(ITEM_C, "一蘭拉麵", { type: "restaurant", lifecycle: "approved", scheduledDate: "2027-03-02" }),
    },
    travel: {},
    ...over,
  } as OkView;
}

export function okProposalsView(): Extract<ProposalsView, { state: "ok" }> {
  const base = { proposer: "小明", baseVersion: 3, createdAt: "2027-02-01T00:00:00Z", dates: ["2027-03-01"], operations: ["淺草寺改為 03/01 10:00–11:00"], reason: "避開人潮", versionKind: "minor" as const };
  return {
    state: "ok",
    userId: "u1",
    tripName: "東京五日",
    currentVersion: 3,
    canDecide: true,
    proposals: [
      { id: "p1", status: "pending", summary: "調整淺草寺時間", ...base },
      { id: "p2", status: "applied", summary: "新增上野公園", ...base },
      { id: "p3", status: "pending", summary: "刪除一蘭拉麵", ...base },
    ],
    changeLog: [],
  };
}

export function fileContext(role: "owner" | "companion" | "viewer" = "owner"): TripFileContext {
  return {
    role,
    shortTripId: "3f2504e0",
    edit: {} as TripFileContext["edit"],
    state: {
      trip: { id: TRIP, name: "東京五日", destination: "東京", timezone: "Asia/Tokyo", status: "planning", revision: 7 },
      baseline: { start_date: "2027-03-01", end_date: "2027-03-03", timezone: "Asia/Tokyo", flights: [], lodgings: [], fixed_activities: [] } as never,
      places: [
        {
          id: ITEM_A,
          name: "淺草寺",
          type: "attraction",
          mapsUrl: null,
          placeId: "ChIJ-asakusa",
          stayMinutes: 60,
          availability: [],
          area: null,
          reservation: "none",
          note: null,
          sourceUrl: null,
          checkedAt: null,
          filledBy: "user",
        },
      ],
      days: [
        { date: "2027-03-01", status: "draft", placements: [{ itemId: ITEM_A, start: "10:00", end: "11:00" }] },
        { date: "2027-03-02", status: "draft", placements: [] },
        { date: "2027-03-03", status: "draft", placements: [] },
      ],
      bookings: [],
      checklists: [],
      gap: () => 20,
    },
  };
}
