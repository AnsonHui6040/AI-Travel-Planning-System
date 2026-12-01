// 決策 0013 A：每日清單中的名稱（再訪附上說明，例如「新宿華盛頓飯店（領取行李）」）
export const visitLabel = (item: { nameZh: string; visitNote: string | null }) => (item.visitNote ? `${item.nameZh}（${item.visitNote}）` : item.nameZh);
