import { z } from "zod";
import { LIMITS } from "./common";

// 決策 0012：設定檔中的 Google Maps 店家連結。檔案是外部資料：只接受 https 與 Google Maps 網域，
// 不連線取得連結內容（短網址也不展開）；只有網址本身帶有 place_id 時才解析（D28：只保存使用者提供的連結與 place_id）。
// 資料庫以相同規則的 check constraint 再檢查一次（20261201100000_0012_trip_file.sql）。

export const PLACE_ID_PATTERN = /^[A-Za-z0-9_-]{10,300}$/;

// maps.google.com、www.google.com/maps、maps.app.goo.gl、goo.gl/maps
function allowedHostPath(host: string, path: string): boolean {
  const under = (prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
  if (host === "maps.google.com" || host === "maps.app.goo.gl") return true;
  if (host === "www.google.com") return under("/maps");
  if (host === "goo.gl") return under("/maps");
  return false;
}

// 合法時回傳正規化後的網址（主機名稱小寫），否則為 null
export function normalizeMapsUrl(value: string): string | null {
  if (value.length > LIMITS.urlLength || /\s/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") return null;
  if (!allowedHostPath(url.hostname, url.pathname)) return null;
  return url.href.length > LIMITS.urlLength ? null : url.href;
}

export const isGoogleMapsUrl = (value: string) => normalizeMapsUrl(value) !== null;

// Maps URLs 的 query_place_id、destination_place_id、origin_place_id，以及 place_id 參數與 q=place_id:… 寫法
export function placeIdFromMapsUrl(value: string): string | null {
  const normalized = normalizeMapsUrl(value);
  if (!normalized) return null;
  const params = new URL(normalized).searchParams;
  for (const key of ["query_place_id", "destination_place_id", "origin_place_id", "place_id"]) {
    const v = params.get(key);
    if (v && PLACE_ID_PATTERN.test(v)) return v;
  }
  for (const key of ["q", "query"]) {
    const m = /^place_id:([A-Za-z0-9_-]+)$/.exec(params.get(key) ?? "");
    if (m?.[1] && PLACE_ID_PATTERN.test(m[1])) return m[1];
  }
  return null;
}

// 只有 place_id 時的店家連結（Maps URLs，不含 key）
export const mapsUrlForPlaceId = (placeId: string) => `https://www.google.com/maps/search/?api=1&query=Google&query_place_id=${encodeURIComponent(placeId)}`;

export const googleMapsUrl = z
  .string()
  .max(LIMITS.urlLength)
  .refine(isGoogleMapsUrl, "連結只接受 https 的 Google Maps 網址（maps.google.com、www.google.com/maps、maps.app.goo.gl、goo.gl/maps）")
  .transform((v) => normalizeMapsUrl(v) ?? v);

export const placeId = z.string().regex(PLACE_ID_PATTERN, "place_id 格式不正確");
