// MCP 工具的回傳格式：JSON 文字加 structuredContent；錯誤只帶短訊息，不帶堆疊或內部細節

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export function jsonResult(data: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

export function textResult(text: string, data: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text }], structuredContent: data };
}

export function errorResult(message: string): ToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export const GENERIC_FAILURE = "讀取失敗，請稍後再試";
export const TRIP_NOT_FOUND = "找不到這個行程，或你不是成員";
