import { normalizeMapsUrl, placeIdFromMapsUrl } from "@atps/schemas";
import { normalizePlaceName } from "./dedupe";

// 決策 0013 A：設定檔中沒有 id 的地點與已有地點比對（純函式）。
// 順序：Google place_id → 互相矛盾的特徵（place_id 不同、地址不同、座標相距超過 300 公尺）→ 連結相同 →
// 名稱相同且地址相同或座標 100 公尺內 → 內容完全相同（重複匯入同一份檔案）→ 只有名稱相同為「可能重複」。
// 只有名稱相同時不自動合併，由使用者在差異畫面選擇更新或新增。
// 座標只取連結本身帶有的地點座標（!3d!4d、q=緯度,經度），與資料庫中 30 日內的座標在記憶體中比較，不保存（D28）。

export interface Coords {
  lat: number;
  lng: number;
}

export interface MatchCandidate {
  id: string;
  name: string;
  address: string | null;
  mapsUrl: string | null;
  placeId: string | null;
  // 30 日內取得的座標（D28）；沒有時為 null
  coords: Coords | null;
}

export interface MatchInput {
  name: string;
  address?: string | null | undefined;
  mapsUrl?: string | null | undefined;
  placeId?: string | null | undefined;
  // 檔案中的欄位與這些已有地點完全相同（重複匯入同一份檔案）
  sameContent?: readonly string[];
}

export type MatchResult = { kind: "same"; id: string } | { kind: "maybe"; ids: string[] } | { kind: "new" };

export const MATCH_SAME_METERS = 100;
export const MATCH_DIFFERENT_METERS = 300;

// Unicode NFKC、英文小寫、去掉空白、標點與符號（與 T25 去重相同）
export const normalizeText = normalizePlaceName;

// 名稱結尾的括號說明：「新宿華盛頓飯店（領取行李）」→ 名稱「新宿華盛頓飯店」、說明「領取行李」
export function splitVisitNote(name: string): { base: string; note: string | null } {
  const m = /^(.*?)\s*[（(]([^（）()]+)[）)]\s*$/u.exec(name);
  const base = m?.[1]?.trim();
  const note = m?.[2]?.trim();
  return base && note ? { base, note } : { base: name.trim(), note: null };
}

export const normalizeName = (name: string) => normalizeText(splitVisitNote(name).base);

export function coordsFromMapsUrl(url: string | null | undefined): Coords | null {
  if (!url) return null;
  const valid = (lat: number, lng: number) => (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null);
  const pin = /!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/.exec(url);
  if (pin) return valid(Number(pin[1]), Number(pin[2]));
  const normalized = normalizeMapsUrl(url);
  if (!normalized) return null;
  const params = new URL(normalized).searchParams;
  for (const key of ["q", "query", "destination"]) {
    const m = /^(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(params.get(key) ?? "");
    if (m) return valid(Number(m[1]), Number(m[2]));
  }
  return null;
}

function distanceMeters(a: Coords, b: Coords): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const urlKey = (url: string | null | undefined) => {
  if (!url) return null;
  const normalized = normalizeMapsUrl(url);
  return normalized ? normalized.replace(/\/+$/, "").replace(/#.*$/, "") : null;
};

export function matchPlace(input: MatchInput, candidates: readonly MatchCandidate[]): MatchResult {
  const placeId = input.placeId ?? (input.mapsUrl ? placeIdFromMapsUrl(input.mapsUrl) : null);
  if (placeId) {
    const hit = candidates.find((c) => (c.placeId ?? (c.mapsUrl ? placeIdFromMapsUrl(c.mapsUrl) : null)) === placeId);
    if (hit) return { kind: "same", id: hit.id };
  }
  const name = normalizeName(input.name);
  const address = input.address ? normalizeText(input.address) : null;
  const url = urlKey(input.mapsUrl);
  const coords = coordsFromMapsUrl(input.mapsUrl);
  const same: string[] = [];
  const maybe: string[] = [];
  for (const c of candidates) {
    const cPlaceId = c.placeId ?? (c.mapsUrl ? placeIdFromMapsUrl(c.mapsUrl) : null);
    const cAddress = c.address ? normalizeText(c.address) : null;
    const cCoords = c.coords ?? coordsFromMapsUrl(c.mapsUrl);
    const meters = coords && cCoords ? distanceMeters(coords, cCoords) : null;
    const conflict = (placeId !== null && cPlaceId !== null) || (address !== null && cAddress !== null && address !== cAddress) || (meters !== null && meters > MATCH_DIFFERENT_METERS);
    if (conflict) continue;
    const nameSame = name !== "" && name === normalizeName(c.name);
    if (url !== null && url === urlKey(c.mapsUrl)) same.push(c.id);
    else if (nameSame && ((address !== null && address === cAddress) || (meters !== null && meters <= MATCH_SAME_METERS))) same.push(c.id);
    else if (nameSame && input.sameContent?.includes(c.id)) same.push(c.id);
    else if (nameSame) maybe.push(c.id);
  }
  const first = same[0];
  if (same.length === 1 && first !== undefined) return { kind: "same", id: first };
  if (same.length > 1) return { kind: "maybe", ids: same };
  return maybe.length > 0 ? { kind: "maybe", ids: maybe } : { kind: "new" };
}

// 資料庫中已有的重複地點（五日 YAML 報告修正）：完整名稱正規化後相同、沒有矛盾特徵（place_id 不同、地址不同、座標相距超過 300 公尺）。
// 依原本的順序分組，只回傳兩筆以上的組
export function duplicateGroups(candidates: readonly MatchCandidate[]): string[][] {
  const groups: MatchCandidate[][] = [];
  for (const c of candidates) {
    const name = normalizeText(c.name);
    if (name === "") continue;
    const group = groups.find((g) => {
      const first = g[0];
      return first !== undefined && normalizeText(first.name) === name && g.every((o) => !conflicting(o, c));
    });
    if (group) group.push(c);
    else groups.push([c]);
  }
  return groups.filter((g) => g.length > 1).map((g) => g.map((c) => c.id));
}

function conflicting(a: MatchCandidate, b: MatchCandidate): boolean {
  const pa = a.placeId ?? (a.mapsUrl ? placeIdFromMapsUrl(a.mapsUrl) : null);
  const pb = b.placeId ?? (b.mapsUrl ? placeIdFromMapsUrl(b.mapsUrl) : null);
  if (pa !== null && pb !== null) return pa !== pb;
  const aa = a.address ? normalizeText(a.address) : null;
  const ab = b.address ? normalizeText(b.address) : null;
  if (aa !== null && ab !== null && aa !== ab) return true;
  const ca = a.coords ?? coordsFromMapsUrl(a.mapsUrl);
  const cb = b.coords ?? coordsFromMapsUrl(b.mapsUrl);
  return ca !== null && cb !== null && distanceMeters(ca, cb) > MATCH_DIFFERENT_METERS;
}
