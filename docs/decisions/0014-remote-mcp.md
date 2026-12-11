# 0014 遠端 MCP server：讓 agent 以使用者本人身分操作行程

| 項目 | 內容 |
|---|---|
| 日期 | 2026-12-11 |
| 狀態 | 已決定（2026-12-11 使用者選定第 2 節全部項目）；實作分 M0、M1、M2 三個 PR；M0 已在本機驗證（#77） |
| 原因 | 使用者希望在不同 agent（Claude.ai、Claude Code、ChatGPT、Cursor 等）的對話中直接讀取、修改、儲存行程與處理選擇，換 agent 或對話中斷都不會失去資料 |
| 原則 | agent 以使用者自己的訂閱思考，系統只經 MCP 提供工具；系統不經手任何 AI 憑證；寫入一律經現有核心函式，生效方式與 App 相同 |
| 設計草案 | Claude Doc「遠端 MCP server 設計（草案）」 |

## 1. 不採用的做法

| 做法 | 原因 |
|---|---|
| 以 ACP（Agent Client Protocol）登入 | ACP 是編輯器在本機啟動 agent 子程序的協定，沒有網站使用者登入；Vercel 無法長駐子程序 |
| 由系統代用使用者的 Claude 訂閱 | Anthropic 條款不允許第三方產品提供 Claude.ai 登入或代轉訂閱憑證（C-06 已不為 Claude 實作 `plan_oauth`） |
| 在對話中 @repo | agent 只讀到程式與文件，讀寫不到使用者的行程，也沒有核實、批准與 RLS |

行程設定檔（決策 0012）的匯出、匯入保留，作為不支援 MCP 的 agent 的替代方式。

## 2. 使用者決定（2026-12-11）

| 編號 | 項目 | 決定 |
|---|---|---|
| A | 寫入 | 第一版包含寫入：agent 可操作、儲存修改、處理匯入的選擇（例如「可能重複」），生效方式依 core 的 `editMode`，與 App 相同 |
| B | 批准 | agent 可批准、否決提案與批准日期；每次以 MCP elicitation 要求使用者在 agent 畫面確認，agent 不支援 elicitation 時拒絕執行 |
| C | client 註冊 | 開放 Dynamic Client Registration；同意頁顯示 client 名稱與 redirect 網域以防釣魚 |

## 3. 架構

- 端點 `apps/web/app/api/mcp`，Streamable HTTP，無狀態（不保存 MCP session），JSON 回應；SDK 為 `@modelcontextprotocol/sdk`（版本固定）。
- 授權伺服器為 Supabase Auth 的 OAuth 2.1 伺服器（beta），`supabase/config.toml` 的 `[auth.oauth_server]`；同意頁 `apps/web/app/oauth/consent`。
- Protected Resource Metadata（RFC 9728）在 `/.well-known/oauth-protected-resource` 與 `/.well-known/oauth-protected-resource/api/mcp`；未帶 token 時回 401 與 `WWW-Authenticate: Bearer resource_metadata="…"`。
- 資料庫一律以使用者的 access token 存取（RLS 照常生效），MCP 路徑不解密 Vault 中的 key、不對外 fetch，也不使用 service role；唯一的狹窄例外是移除個資（S-07）：OAuth token 呼叫不了 `list_trip_sensitive_fields`（42501），App 用來從自由文字移除成員全名、電話、電子郵件的已知值取不到，若略過就會在沒有移除的情況下送出。伺服器因此以 service role 只呼叫 `mcp_scrub_values(p_trip, p_requester)`（security definer，擁有者 `atps_pii_keeper`，只授權 `service_role`），回傳該行程所有成員的敏感欄位值（不看分享開關，因為只用來移除文字），請求者須為行程成員（任何角色）。值只留在伺服器記憶體，不回傳給使用者或 agent、不寫 log；取得失敗時 fail closed（工具回通用失敗訊息，不輸出任何行程內容），不退回空值。`get_trip`、`check_day`、`list_proposals` 的名稱與說明文字、`export_trip_file` 的自由文字都經同一份已知值移除。
- `guardMcpRequest` 取代瀏覽器用的 `guardRequest`：有 `Origin` 時須在允許清單（防 DNS rebinding）；token 須有 `sub` 與 `client_id`（只接受 OAuth 發出的 token），`aud` 須為 MCP 端點網址或 `authenticated`；每位使用者設速率限制。

## 4. 工具

| 工具 | 類別 | 階段 |
|---|---|---|
| `list_trips` | 讀取 | M0 |
| `get_trip`、`export_trip_file`、`check_day`、`list_proposals` | 讀取 | M1 |
| `quick_add_places`、`edit_items`、`arrange_day`、`preview_trip_file`、`apply_trip_file` | 寫入 | M2 |
| `approve_proposal`、`reject_proposal`、`approve_day` | 批准（需確認） | M2 |

不開放：預訂、記帳、記憶、成員與邀請、唯讀連結、API key、AI 設定，以及由系統呼叫 AI 的功能（研究、核實、匯入預覽）。

## 5. 資料庫的額外限制（M1）

OAuth access token 是一般的使用者 JWT，agent 可以繞過 MCP 直接呼叫 PostgREST。`auth.jwt() ->> 'client_id'` 有值時，以 `AS RESTRICTIVE` policy 與函式檢查拒絕讀取 `bookings`、`expenses`、`memories` 與敏感欄位函式，並以 pgTAP 測試。編輯與批准函式對 OAuth token 開放（MCP 工具需要）；直接呼叫時權限與使用者的 App session 相同，但略過伺服器的重算與確認，列為殘餘風險。

撤銷授權（`revokeGrant`）會刪除 Auth session：refresh token 立即失效，`/api/mcp` 的 `guardMcpRequest` 在 claim 檢查與速率限制之後以 `auth.getUser(token)` 向 Auth server 確認 session 仍存在且使用者等於 `sub`（失敗或例外一律 401，fail closed），所以撤銷後 MCP 即時停止。直接呼叫 PostgREST 的 access token 只驗簽章與到期，撤銷後仍可用到 `exp`（最長一小時）；不在資料庫端處理（每次請求查 `auth.sessions` 會讓所有 RLS 查詢變慢），列為殘餘風險，畫面只顯示「已撤銷」。

## 6. 階段

| 階段 | 內容 | 完成條件 |
|---|---|---|
| M0 | OAuth 伺服器設定、同意頁、PRM、只有 `list_trips` 的端點 | 以 Claude Code 完成授權並讀到行程；確認 `aud` 的實際值與 Custom Access Token Hook 能否改 `aud` 而不影響 PostgREST；確認哪些 agent 可經 DCR 連接 |
| M1 | 讀取工具、RESTRICTIVE policy、設定頁的已連接 agent 清單與撤銷 | pgTAP 證明 OAuth token 讀不到預訂、記帳、記憶 |
| M2 | 寫入、匯入選擇與批准工具 | 結果與 App 相同；未處理「可能重複」或 `blocking` 有內容時拒絕套用；批准無確認時拒絕 |

## 7. 待驗證

- Supabase OAuth 2.1 伺服器仍為 beta。
- M0 實測（Supabase CLI 3.2.0）：不支援 Client ID Metadata Document，`resource` 參數不影響 `aud`；改以 Custom Access Token Hook 設定 `aud`，PostgREST 不檢查 `aud`（M1 實作）。
- 正式環境的 JWT 改用非對稱簽章（RS256 或 ES256），以 JWKS 驗證。

## 來源

- [MCP Authorization（2026-07-28）](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/index)
- [Supabase OAuth 2.1 Server](https://supabase.com/docs/guides/auth/oauth-server)
- [Supabase MCP Authentication](https://supabase.com/docs/guides/auth/oauth-server/mcp-authentication)
- [Claude Code Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
