import { normalizeMapsUrl, placeIdFromMapsUrl } from "@atps/schemas";

// 決策 0012 B：AI 為主的編輯順序（純函式）。
// 1 丟進來：一行一個 Google Maps 連結或名稱；連結只接受 Google Maps 網域、不連線取得內容（D28：只保存使用者提供的連結與網址中的 place_id），
//   名稱取自網址本身（店家頁面的路徑或查詢字），沒有時以「Google Maps 地點 N」暫代，由 AI 補資料。
// 4 排序：同一地區（地區文字或 T27 的分區）排在一起，不呼叫 Google。

export const QUICK_ADD_MAX_LINES = 30;
const NAME_MAX = 80;

export interface QuickAddPlace {
  line: number;
  name: string;
  mapsUrl: string | null;
  placeId: string | null;
}

export type QuickAddResult = { ok: true; places: QuickAddPlace[] } | { ok: false; issues: Array<{ line: number | null; message: string }> };

function nameFromMapsUrl(url: string): string | null {
  const parsed = new URL(url);
  const place = /\/maps\/place\/([^/@]+)/.exec(parsed.pathname)?.[1];
  const raw = place ?? parsed.searchParams.get("query") ?? parsed.searchParams.get("q");
  if (!raw || raw.startsWith("place_id:")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const name = decoded.replace(/\+/g, " ").replace(/\s+/g, " ").trim();
  return name === "" || name.toLowerCase() === "google" ? null : name.slice(0, NAME_MAX);
}

export function parseQuickAdd(text: string): QuickAddResult {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const filled = lines.map((raw, i) => ({ line: i + 1, value: raw.trim() })).filter((l) => l.value !== "");
  if (filled.length === 0) return { ok: false, issues: [{ line: null, message: "請貼上至少一個連結或名稱" }] };
  if (filled.length > QUICK_ADD_MAX_LINES) return { ok: false, issues: [{ line: null, message: `一次最多 ${QUICK_ADD_MAX_LINES} 個` }] };
  const issues: Array<{ line: number | null; message: string }> = [];
  const places: QuickAddPlace[] = [];
  const seen = new Set<string>();
  let links = 0;
  for (const { line, value } of filled) {
    const looksLikeUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^(www\.|maps\.|goo\.gl)/i.test(value);
    if (looksLikeUrl) {
      const url = normalizeMapsUrl(value);
      if (!url) {
        issues.push({ line, message: "只接受 https 的 Google Maps 連結或名稱" });
        continue;
      }
      if (seen.has(url)) continue;
      seen.add(url);
      links += 1;
      const placeId = placeIdFromMapsUrl(url);
      const name = nameFromMapsUrl(url) ?? `Google Maps 地點 ${links}`;
      places.push({ line, name, mapsUrl: url, placeId });
      continue;
    }
    if (value.length > NAME_MAX) {
      issues.push({ line, message: `名稱最多 ${NAME_MAX} 字` });
      continue;
    }
    if (seen.has(`name:${value}`)) continue;
    seen.add(`name:${value}`);
    places.push({ line, name: value, mapsUrl: null, placeId: null });
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, places };
}

const areaKey = (area: string | null) => (area === null ? null : area.replace(/\s+/g, "").toLowerCase() || null);

// 同一地區排在一起：地區依第一次出現的位置排序，地區內與沒有地區的地點維持原本的相對順序
export function orderByArea(items: ReadonlyArray<{ id: string; area: string | null }>): string[] {
  const firstSeen = new Map<string, number>();
  items.forEach((item, index) => {
    const key = areaKey(item.area);
    if (key !== null && !firstSeen.has(key)) firstSeen.set(key, index);
  });
  return items
    .map((item, index) => {
      const key = areaKey(item.area);
      return { id: item.id, rank: key === null ? index : (firstSeen.get(key) ?? index), index };
    })
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((x) => x.id);
}
