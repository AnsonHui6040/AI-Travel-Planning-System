import { describe, expect, it } from "vitest";
import { coordsFromMapsUrl, matchPlace, normalizeName, normalizeText, splitVisitNote, type MatchCandidate } from "./place-match";

// 決策 0013 A：沒有 id 的地點以名稱、地址、座標與 Google Maps 連結比對。只有名稱相同時不自動合併

const candidate = (id: string, name: string, extra: Partial<MatchCandidate> = {}): MatchCandidate => ({
  id,
  name,
  address: null,
  mapsUrl: null,
  placeId: null,
  coords: null,
  ...extra,
});

describe("正規化", () => {
  it("全形、大小寫、空白與標點不影響比較", () => {
    expect(normalizeText("Ｓｈｉｂｕｙａ　Sky！")).toBe(normalizeText("shibuya sky"));
    expect(normalizeName("一蘭 拉麵・新宿店")).toBe(normalizeName("一蘭拉麵新宿店"));
  });

  it("名稱結尾的括號說明另外取出（成為這次造訪的 note）", () => {
    expect(splitVisitNote("新宿華盛頓飯店（領取行李）")).toEqual({ base: "新宿華盛頓飯店", note: "領取行李" });
    expect(splitVisitNote("成田國際機場 (T2)")).toEqual({ base: "成田國際機場", note: "T2" });
    expect(splitVisitNote("淺草寺")).toEqual({ base: "淺草寺", note: null });
    expect(normalizeName("新宿華盛頓飯店（領取行李）")).toBe(normalizeName("新宿華盛頓飯店"));
  });

  it("只取 Google Maps 連結中的地點座標（!3d!4d、q=緯度,經度），不取畫面中心 @", () => {
    expect(coordsFromMapsUrl("https://www.google.com/maps/place/x/data=!3d35.7148!4d139.7967")).toEqual({ lat: 35.7148, lng: 139.7967 });
    expect(coordsFromMapsUrl("https://maps.google.com/?q=35.6586,139.7454")).toEqual({ lat: 35.6586, lng: 139.7454 });
    expect(coordsFromMapsUrl("https://www.google.com/maps/@35.7,139.8,15z")).toBeNull();
    expect(coordsFromMapsUrl(null)).toBeNull();
  });
});

describe("比對", () => {
  const sensoji = candidate("A", "淺草寺", { placeId: "ChIJ8T1GpMGOGGARDYGSgpooDWw", coords: { lat: 35.7148, lng: 139.7967 } });
  const ichiran = candidate("B", "一蘭", { address: "東京都新宿區新宿3-34-11", mapsUrl: "https://maps.app.goo.gl/abc123" });

  it("Google place_id 相同：同一個地點（名稱不同也是）", () => {
    expect(matchPlace({ name: "Senso-ji", placeId: "ChIJ8T1GpMGOGGARDYGSgpooDWw" }, [sensoji])).toEqual({ kind: "same", id: "A" });
  });

  it("Google Maps 連結相同：同一個地點（改名）", () => {
    expect(matchPlace({ name: "一蘭拉麵 新宿中央東口店", mapsUrl: "https://maps.app.goo.gl/abc123" }, [ichiran])).toEqual({ kind: "same", id: "B" });
  });

  it("名稱相同且地址相同或座標 100 公尺內：同一個地點", () => {
    expect(matchPlace({ name: "一蘭", address: "東京都新宿區新宿 3-34-11" }, [ichiran])).toEqual({ kind: "same", id: "B" });
    expect(matchPlace({ name: "淺草寺", mapsUrl: "https://www.google.com/maps/place/x/data=!3d35.7150!4d139.7968" }, [sensoji])).toEqual({ kind: "same", id: "A" });
  });

  it("只有名稱相同：可能重複，不自動合併", () => {
    expect(matchPlace({ name: "淺草寺" }, [sensoji])).toEqual({ kind: "maybe", ids: ["A"] });
    expect(matchPlace({ name: "淺草寺（求籤）" }, [sensoji])).toEqual({ kind: "maybe", ids: ["A"] });
  });

  it("名稱相同但不同分店（place_id 不同、地址不同或座標相距遠）：新地點", () => {
    expect(matchPlace({ name: "淺草寺", placeId: "ChIJOtherBranch0000000000" }, [sensoji])).toEqual({ kind: "new" });
    expect(matchPlace({ name: "一蘭", address: "東京都澀谷區神南1-22-7" }, [ichiran])).toEqual({ kind: "new" });
    expect(matchPlace({ name: "淺草寺", mapsUrl: "https://maps.google.com/?q=35.6586,139.7454" }, [sensoji])).toEqual({ kind: "new" });
  });

  it("名稱不同、只有座標相近：新地點（同一棟建築的不同店）", () => {
    expect(matchPlace({ name: "雷門", mapsUrl: "https://maps.google.com/?q=35.7149,139.7967" }, [sensoji])).toEqual({ kind: "new" });
  });

  it("內容完全相同（重複匯入同一份檔案）：同一個地點", () => {
    expect(matchPlace({ name: "淺草寺", sameContent: ["A"] }, [sensoji])).toEqual({ kind: "same", id: "A" });
  });

  it("多個候選都符合：可能重複，列出全部", () => {
    const other = candidate("C", "淺草寺");
    expect(matchPlace({ name: "淺草寺" }, [sensoji, other])).toEqual({ kind: "maybe", ids: ["A", "C"] });
  });
});
