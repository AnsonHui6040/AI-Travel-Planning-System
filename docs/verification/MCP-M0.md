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
| 本機端到端（2026-12-11，使用者的 MacBook，Supabase CLI 3.2.0、GoTrue v2.198.0） | 全部通過，見下一節 |

## 本機實測（M0 完成條件）

| 步驟 | 結果 |
|---|---|
| PRM | `resource` 為 `http://localhost:3000/api/mcp`，`authorization_servers` 為 `http://127.0.0.1:54321/auth/v1` |
| 無 token 呼叫 `/api/mcp` | 401，`WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/api/mcp"` |
| 授權伺服器 metadata | 位於 `<API_URL>/auth/v1/.well-known/oauth-authorization-server`（`<API_URL>/.well-known/oauth-authorization-server/auth/v1` 為 404）；`registration_endpoint` 為 `…/auth/v1/oauth/clients/register`；`code_challenge_methods_supported` 為 S256、plain；沒有 `client_id_metadata_document_supported`（不支援 CIMD） |
| DCR → 同意頁 → token | DCR 201；同意頁顯示應用程式、導回主機、範圍與登入帳號；允許後取得 code，state 相符，換發 200 |
| access token | `aud` 為 `authenticated`（Supabase 不理會 `resource` 參數）、`client_id` 為 DCR 的 id、`iss` 為 `…/auth/v1`、有效 3600 秒 |
| MCP | `initialize` 200（協定 2025-06-18）；`tools/list` 為 `list_trips`；`list_trips` 只回本人的行程 |
| 一般 session token（沒有 `client_id`） | 401，`error="invalid_token"` |
| Custom Access Token Hook 把 `aud` 改為 MCP 端點網址 | PostgREST 仍回 200（不檢查 `aud`），`/api/mcp` 照常；測試後已移除 hook |

## 結論與後續

- M0 完成：OAuth（DCR、PKCE、同意頁）與 `list_trips` 可用。
- M1：加入 Custom Access Token Hook，OAuth client 發出的 token `aud` 改為 MCP 端點網址，`guardMcpRequest` 不再接受 `authenticated`。
- `SITE_URL` 決定 PRM 與 `WWW-Authenticate` 的網址，部署時須為實際網址。
- 本機啟動：`pnpm --filter @atps/web exec next dev --port 3000`；`demo:seed` 前先以 `demo:link` 建立使用者。改 `[auth.oauth_server]` 後要 `supabase stop` 再 `supabase start`。

## 已知限制

- `aud` 暫時接受 `authenticated`：同一 Supabase 專案的任何 OAuth client 發出的 token 都可通過，M1 收窄。
- 新增依賴 `@modelcontextprotocol/sdk` 1.32.2（版本固定；原已是 `@google/genai` 的間接依賴）；cross-spawn 覆寫提高到 7.1.2（GHSA-w3gc-668g-rf8f）。
