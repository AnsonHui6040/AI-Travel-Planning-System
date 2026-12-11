# 遠端 MCP M0：OAuth 授權與 list_trips

| 項目 | 內容 |
|---|---|
| 決策 | `docs/decisions/0014-remote-mcp.md` |
| 分支 | `claude/project-thread-4unhqo` |
| 日期 | 2026-12-11 |

## 內容

| 項目 | 說明 |
|---|---|
| OAuth 伺服器 | `supabase/config.toml` 的 `[auth.oauth_server]`：啟用、同意頁 `/oauth/consent`、開放動態註冊 |
| PRM | `/.well-known/oauth-protected-resource` 與 `/.well-known/oauth-protected-resource/api/mcp`（RFC 9728），授權伺服器為 `<SUPABASE_URL>/auth/v1`；proxy 不攔截 |
| `/api/mcp` | Streamable HTTP、無狀態、JSON 回應；`guardMcpRequest` 檢查 Origin、Bearer token（`getClaims`）、`sub`、`client_id`、`aud`、速率限制（每分鐘 60 次）；以 token client 存取，RLS 照常生效 |
| `list_trips` | 本人參與的行程與角色，`readOnlyHint: true` |
| 同意頁 | 未登入先到 `/login`；顯示應用程式名稱、導回主機、範圍、登入帳號；允許、拒絕經 Server Action 呼叫 `approveAuthorization`、`denyAuthorization` |

## 驗證

| 項目 | 結果 |
|---|---|
| `mcp-auth.test.ts`、`mcp-tools.test.ts`、`oauth-consent-core.test.ts` | 30 通過（含以 SDK 的 in-memory client 呼叫 `list_trips`） |
| `pnpm test` | 2108＋4 通過 |
| `pnpm typecheck`、`pnpm lint`（含 depcruise）、`pnpm build` | 通過 |
| 本機 Supabase 與實際 OAuth 連接 | **未驗證**：雲端環境無法下載 Supabase 的 Docker image，改在使用者電腦實測（下一節） |

## 待在本機實測（M0 完成條件）

1. `supabase start`（套用新的 `[auth.oauth_server]` 設定），`pnpm --filter @atps/web dev`。
2. `claude mcp add --transport http atps http://localhost:3000/api/mcp`，在 Claude Code 執行 `/mcp` 完成授權。
3. 記錄：DCR 是否成功、同意頁顯示、access token 的 `aud` 與 `client_id` 實際值、`list_trips` 結果是否只含本人行程。
4. 確認 Custom Access Token Hook 把 `aud` 改為 MCP 端點網址後 PostgREST 是否仍接受（決定 M1 是否收窄 `aud`）。

## 已知限制

- `aud` 暫時接受 `authenticated`：同一 Supabase 專案的任何 OAuth client 發出的 token 都可通過，待第 4 點決定。
- 新增依賴 `@modelcontextprotocol/sdk` 1.32.2（版本固定；原已是 `@google/genai` 的間接依賴）。
