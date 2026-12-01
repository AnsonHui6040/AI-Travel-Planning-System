import { z } from "zod";
import { BOOKING_LIMITS } from "./bookings";
import { LIMITS, hhmm, httpsUrl, ianaTimezone, isoDate, text } from "./common";
import { bookingKind, checklistKind, itemType, placePriority, reservationRequirement } from "./enums";
import { googleMapsUrl, placeId } from "./maps-url";

// 決策 0012：行程設定檔（YAML）。App 匯出整個行程，使用者交給自己的對話 AI 修改後以同一份檔案匯入。
// 匯入的檔案是外部資料：一律 strictObject（拒絕未知欄位），文字只當資料顯示，連結只接受 Google Maps（maps-url.ts）。
// 每一筆有固定 id（資料庫編號的前 8 碼，重複時加長）；沒有 id 的是新增，檔案中消失的是刪除（差異畫面明確確認）。
// 已有的紀錄省略某個欄位表示不變，寫 null 表示清除；預約碼不匯出，匯入時省略表示不變。

export const TRIP_FILE_VERSION = 1;

export const TRIP_FILE_LIMITS = {
  bytes: 200_000,
  places: 300,
  bookings: 100,
  checklists: 20,
  checklistItems: 200,
  days: 60,
  dayPlaces: 50,
  lodgings: 30,
  fixedActivities: 50,
  openingHours: 20,
} as const;

// 設定檔中的 id：資料庫編號（uuid）去掉連字號後的前 8 碼以上
export const fileId = z.string().regex(/^[0-9a-f]{8,32}$/, "id 只能是 App 匯出的編號（8 碼以上的 0-9、a-f）");

// 當地時間：YYYY-MM-DD HH:mm（時區另外標示）
export const localDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d$/, "時間格式須為 YYYY-MM-DD HH:mm")
  .refine((v) => isoDate.safeParse(v.slice(0, 10)).success, "日期不存在");

export const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export const weekdayKey = z.enum(WEEKDAY_KEYS);

// 營業時間：每週（days）或特定日期（date）擇一；跨午夜請拆成兩段
export const fileOpeningHours = z
  .strictObject({
    days: z.array(weekdayKey).min(1).max(7).optional(),
    date: isoDate.optional(),
    open: hhmm,
    close: hhmm,
  })
  .refine((h) => (h.days === undefined) !== (h.date === undefined), "days 與 date 只能填一個")
  .refine((h) => h.open < h.close, "close 要晚於 open（跨午夜請拆成兩段）");

const optionalNullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

export const fileTrip = z.strictObject({
  id: fileId,
  name: text(120),
  destination: optionalNullable(text(120)),
  start_date: isoDate,
  end_date: isoDate,
  timezone: ianaTimezone,
});

// 唯讀：旅行基線的住宿與固定活動（在 App 的旅行基線修改）
export const fileLodging = z.strictObject({
  name: text(LIMITS.nameLocal),
  area: optionalNullable(text(LIMITS.area)),
  check_in: isoDate,
  check_out: isoDate,
  check_in_time: optionalNullable(hhmm),
});

export const fileFixedActivity = z.strictObject({
  name: text(LIMITS.nameZh),
  date: isoDate,
  start: hhmm,
  end: optionalNullable(hhmm),
  area: optionalNullable(text(LIMITS.area)),
});

export const fileBooking = z.strictObject({
  id: fileId.optional(),
  kind: bookingKind.optional(),
  title: text(BOOKING_LIMITS.title).optional(),
  start: localDateTime.optional(),
  end: optionalNullable(localDateTime),
  timezone: ianaTimezone.optional(),
  location: optionalNullable(text(BOOKING_LIMITS.location)),
  note: optionalNullable(text(BOOKING_LIMITS.note)),
  // 關聯的地點 id
  place: optionalNullable(fileId),
  // 不匯出；匯入時省略表示不變
  confirmation_code: optionalNullable(text(BOOKING_LIMITS.code)),
  // 決策 0013 B：航班起飛前的報到緩衝（分鐘）；null 為預設 120
  buffer_minutes: optionalNullable(z.int().min(0).max(600)),
});

export const filePlace = z.strictObject({
  id: fileId.optional(),
  name: text(LIMITS.nameZh).optional(),
  type: itemType.optional(),
  maps_url: optionalNullable(googleMapsUrl),
  place_id: optionalNullable(placeId),
  // 決策 0013 A：地址（比對沒有 id 的地點時使用）
  address: optionalNullable(text(LIMITS.address)),
  stay_minutes: z.int().min(LIMITS.stayMinutes.min).max(LIMITS.stayMinutes.max).optional(),
  opening_hours: z.array(fileOpeningHours).max(TRIP_FILE_LIMITS.openingHours).optional(),
  area: optionalNullable(text(LIMITS.area)),
  reservation: reservationRequirement.optional(),
  note: optionalNullable(text(LIMITS.itemNote)),
  // 查詢資料時的來源與日期；有其一即標示「AI 填寫」
  source: optionalNullable(httpsUrl),
  checked: optionalNullable(isoDate),
  // 決策 0013 E：優先順序（required 必去、preferred 想去、optional 可刪）與最短停留
  priority: placePriority.optional(),
  min_stay_minutes: optionalNullable(z.int().min(LIMITS.stayMinutes.min).max(LIMITS.stayMinutes.max)),
});

const placeRef = z.string().min(1).max(LIMITS.nameZh);

// 決策 0013 A：一次造訪。同一個地點可以排在不同天；同一天排兩次以上時要有 note
export const fileVisit = z.strictObject({
  place: placeRef,
  note: optionalNullable(text(LIMITS.visitNote)),
});

// 已有的地點寫 id；新地點寫與 places 相同的名稱；有說明的造訪寫 {place, note}
export const fileDay = z.strictObject({
  date: isoDate,
  start: optionalNullable(hhmm),
  places: z.array(z.union([placeRef, fileVisit])).max(TRIP_FILE_LIMITS.dayPlaces),
});

export const fileChecklistItem = z.strictObject({
  id: fileId.optional(),
  text: text(BOOKING_LIMITS.itemText),
  checked: z.boolean().optional(),
});

export const fileChecklist = z.strictObject({
  id: fileId.optional(),
  kind: checklistKind.optional(),
  title: text(BOOKING_LIMITS.listTitle).optional(),
  items: z.array(fileChecklistItem).max(TRIP_FILE_LIMITS.checklistItems),
});

export const tripFile = z.strictObject({
  version: z.literal(TRIP_FILE_VERSION),
  // 決策 0013 E：行程的修訂號（與格式的 version 分開）；沒有時視為較舊的檔案
  revision: z.int().min(1).optional(),
  trip: fileTrip,
  lodgings: z.array(fileLodging).max(TRIP_FILE_LIMITS.lodgings).optional(),
  fixed_activities: z.array(fileFixedActivity).max(TRIP_FILE_LIMITS.fixedActivities).optional(),
  bookings: z.array(fileBooking).max(TRIP_FILE_LIMITS.bookings),
  places: z.array(filePlace).max(TRIP_FILE_LIMITS.places),
  days: z.array(fileDay).max(TRIP_FILE_LIMITS.days),
  checklists: z.array(fileChecklist).max(TRIP_FILE_LIMITS.checklists),
  // 決策 0013 D：App 計算的每日時間（唯讀，匯入時忽略）
  schedule: z.unknown().optional(),
});

export type TripFile = z.infer<typeof tripFile>;
export type FilePlace = z.infer<typeof filePlace>;
export type FileBooking = z.infer<typeof fileBooking>;
export type FileDay = z.infer<typeof fileDay>;
export type FileVisit = z.infer<typeof fileVisit>;
export type FileChecklist = z.infer<typeof fileChecklist>;
export type FileOpeningHours = z.infer<typeof fileOpeningHours>;
export type FileLodging = z.infer<typeof fileLodging>;
export type FileFixedActivity = z.infer<typeof fileFixedActivity>;

// 預約碼只由 apps/web 處理；core 的計算使用不含預約碼的型別（tooling/booking-ai-boundary.test.ts）
export type TripFileBooking = Omit<FileBooking, "confirmation_code">;
export type TripFileData = Omit<TripFile, "bookings"> & { bookings: TripFileBooking[] };
