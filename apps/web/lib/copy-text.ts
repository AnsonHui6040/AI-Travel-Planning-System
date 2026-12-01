// 決策 0012：複製到剪貼簿。手機經區域網路以 http 開啟時不是安全環境，沒有 navigator.clipboard，
// 改以隱藏的輸入欄與 execCommand 複製；必須在點擊的同一個事件內呼叫（iOS 不允許之後再寫入剪貼簿）。只在瀏覽器端使用

export function copyText(text: string): boolean {
  if (window.isSecureContext && navigator.clipboard) {
    void navigator.clipboard.writeText(text);
    return true;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.className = "copy-buffer";
  document.body.appendChild(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, text.length);
  try {
    return document.execCommand("copy");
  } finally {
    area.remove();
  }
}
