# 遠端 MCP M1：audience 綁定、資料庫限制、讀取工具與已連接的 agent

| 項目 | 內容 |
|---|---|
| 決策 | `docs/decisions/0014-remote-mcp.md`（第 4、5、6 節） |
| 分支 | `claude/project-thread-4unhqo` |
| 日期 | 2026-12-11 |

## 內容

| 項目 | 說明 |
|---|---|
| Audience 綁定 | migration `20261211100000_mcp_m1_audience_hook.sql`：`private.mcp_access_token_hook(event jsonb)`，claims 有 `client_id` 時把 `aud` 設為 `atps-mcp`，其餘不變；只授權 `supabase_auth_admin`（含 `private` schema 的 usage），撤銷 `public`、`anon`、`authenticated`、`service_role`；函式在 `private`，不經 PostgREST 公開。`supabase/config.toml` 啟用 `[auth.hook.custom_access_token]`（`pg-functions://postgres/private/mcp_access_token_hook`） |
| `guardMcpRequest` | 只接受 `aud` 含 `MCP_AUDIENCE`（`atps-mcp`）；不再接受 `authenticated` 與端點網址 |
| 資料庫限制 | migration `20261211110000_mcp_m1_oauth_restrictions.sql`：`private.is_oauth_client()`（`request.jwt.claims` 的 `client_id` 有值）；九張資料表（`bookings`、`expense_settings`、`expense_rates`、`expenses`、`expense_shares`、`expense_settlements`、`memories`、`memory_proposals`、`member_sensitive_fields`）各一個 `AS RESTRICTIVE` policy（`for all to authenticated`，using 與 with check 皆為 `not private.is_oauth_client()`）；七個 security definer 函式以 `create or replace` 重新定義（擁有者與授權沿用，內容與原定義相同，只在開頭加檢查，42501）：`save_sensitive_field`、`set_sensitive_sharing`、`list_trip_sensitive_fields`（原為 sql 函式，為了能 raise 改為 plpgsql，加 `#variable_conflict use_column`，查詢不變）、`trip_memories`、`save_expense`、`create_post_trip_memory_proposals`、`decide_memory_proposal` |
| 讀取工具 | `apps/web/lib/server/mcp-tools/`：`get_trip`、`export_trip_file`、`check_day`、`list_proposals`（加上 M0 的 `list_trips`），全部 `readOnlyHint: true`；載入器由 `mcp-loaders.ts` 以 OAuth token 建立的 client 注入 |
| 個資移除（S-07） | migration `20261211120000_mcp_m1_scrub_values.sql`：`public.mcp_scrub_values(p_trip, p_requester) returns setof text`（sql、stable、security definer、`search_path = ''`、擁有者 `atps_pii_keeper`，只授權 `service_role`，撤銷 `public`、`anon`、`authenticated`）：回傳該行程所有成員的敏感欄位解密值（不看分享開關，只用於移除文字，不回傳給任何人），請求者不是行程成員時回空集合。`ServerAccess.knownSensitiveValues`（選用）注入已知值提供者；`mcp-loaders.ts` 的 `mcpKnownValues(userId)` 經 `createSupabaseServiceClient()`（只在 `supabase.ts` 建立）呼叫該函式，請求者為已驗證的使用者；`loadTripFileContext` 有提供者時只用提供者、失敗就丟出例外（fail closed），沒有提供者（App）時行為不變。`McpLoaders.loadScrub` 讓 `get_trip`、`check_day`、`list_proposals` 的項目名稱、造訪說明、行程名稱、固定活動名稱與提案的摘要、提出者、變更說明、原因經同一份已知值移除（App 的 `loadDayDraft`、`loadProposals` 本來就不移除，MCP 輸出是送給 agent 的邊界，所以在工具輸出整形處移除）。共用函式在 `scrub-core.ts`（`makeScrub`、`resolveKnownValues`） |
| 載入器重構 | `loadDayDraft`、`loadEditContext`、`loadTripFileContext`、`loadProposals` 多一個選用參數 `ServerAccess`（`session-access.ts`：client＋已驗證的使用者編號）；沒有注入時行為與原本相同（cookie session） |
| 已連接的 agent | `/settings/agents`（首頁設定連結與「更多」頁連結）：`listGrants()` 列出名稱、網站主機、範圍與授權時間，每項一個撤銷按鈕（`danger`、`window.confirm`），Server Action 呼叫 `revokeGrant({ clientId })`；邏輯在 `lib/server/agents-core.ts`；`/styleguide` 加上清單項目樣板 |

## 工具的輸出與限制

- `get_trip`：摘要（名稱、狀態、時區、角色、版本、日期範圍）、每天的項目（順序、時間、名稱、核實狀態、At Risk、`place_id`）與固定活動、候選清單；不含備註、地址、預訂；名稱與造訪說明經已知值移除個資。
- `export_trip_file`：與 App 下載相同的 YAML；Viewer 回 isError。OAuth token 讀不到預訂與敏感欄位，所以 YAML 的 `bookings` 是空的（`structuredContent.omitted` 標示）；自由文字以 `mcp_scrub_values` 取得的已知值（成員的全名、電話、電子郵件）與電話、電子郵件的規則移除；取不到已知值時匯出失敗，不退回只用規則。
- `check_day`：該日 `checkDay` 的問題（標籤、是否擋下）、退回候選清單的項目、設定檔 `schedule` 中該日的時間表。已批准的日期與 App 畫面一致，不重新檢查（`checked: false`）。沒有使用 `validationReport`：它只轉換匯入差異的錯誤（`DAY_OVERFLOW`、`FLIGHT_BUFFER` 等只在差異計算已修改的日期時產生），沒有差異可轉換；M2 的 `preview_trip_file` 會回傳驗證報告。預訂造成的固定活動（航班報到、餐廳預約）因預訂讀不到，不在 MCP 的檢查中，以基線的固定活動為準。
- `list_proposals`：預設 `pending`，可指定 `applied`、`rejected`、`invalidated`；內容與提案頁相同（摘要、提出者、影響日期、變更說明、原因），文字經已知值移除個資。

## 驗證

| 項目 | 結果 |
|---|---|
| `pnpm test` | 143 個檔案、2163 通過；`pnpm test:workflow` 4 通過 |
| `pnpm typecheck`、`pnpm lint`（含 depcruise）、`pnpm build` | 通過 |
| 新增或修改的單元測試 | `mcp-auth.test.ts` 18、`mcp-tools/server.test.ts` 26（以 SDK 的 in-memory client 呼叫五個工具，含個資移除與 fail closed）、`agents-core.test.ts` 7、`scrub-core.test.ts` 7、`trip-file-state.test.ts` 5（MCP 注入已知值、提供者失敗 fail closed、App 行為不變）、`mcp-loaders.test.ts` 8（service role 只呼叫 `mcp_scrub_values`、請求者為已驗證使用者、錯誤與格式不符丟出例外） |
| pgTAP | `35_mcp_audience_hook.test.sql`（11）、`35_mcp_oauth_restrictions.test.sql`（30）、`35_mcp_scrub_values.test.sql`（15：service_role 對成員請求者取得含未分享的全部值、非成員與不存在的行程回空、不混入其他行程、一般 session 與 OAuth token 都 42501、成員被移除後值不再回傳、security definer 與擁有者）：**已撰寫，未執行**（開發容器沒有 Docker 與 Supabase） |
| E2E | 未執行（`ux-logic.spec.ts` 只加了「更多」頁的設定連結檢查；沒有新的 E2E 流程） |

## 本機端到端結果（裝置測試）

| 項目 | 結果 |
|---|---|
| a–d（授權、`tools/list` 五個工具、`aud` 為 `atps-mcp`、PostgREST 對預訂等敏感資料的限制） | PASS |
| c：行程中的某位成員全名 | PASS，輸出中的全名被取代為〔已移除姓名〕 |
| e：`/settings/agents` 撤銷 | refresh token 之後失敗；但**修正前**已發出的 access token 在到期（最長 3600 秒）前 `/api/mcp` 仍可使用，原因是 `guardMcpRequest` 只以 `getClaims` 驗簽章與到期，Auth server 刪除 session 後看不出來 |
| e 修正後 | `guardMcpRequest` 在 claim 檢查與速率限制之後，以 `auth.getUser(token)` 向 Auth server 確認 session 仍存在且使用者等於 `sub`（依賴 `McpGuardDeps.sessionUserId`）；撤銷後 `/api/mcp` 回 401 invalid_token。單元測試：已撤銷 401、使用者不符 401、Auth server 例外 fail closed、session 有效通過、claim 不符與速率限制時不詢問 Auth server。**修正後的實機重測尚未執行**（需在本機重做 e） |
| 殘餘 | 直接以已撤銷但未到期的 token 呼叫 PostgREST 仍可用到 `exp`（最長一小時）：PostgREST 只驗 JWT 簽章與到期，不查 session；不在資料庫端處理。可讀寫範圍仍受 RESTRICTIVE policy 限制（預訂、記帳、記憶、敏感欄位仍被拒絕） |

## 尚未驗證，需在本機執行

1. `supabase stop && supabase start`（`config.toml` 的 hook 設定生效）；`supabase db reset` 確認三個 migration 可套用（含 `mcp_scrub_values` 需要 `atps_pii_keeper` 對 `vault.decrypted_secrets`、`member_sensitive_fields`、`trip_members` 的既有權限）（特別是對擁有者為 `atps_*` 的函式做 `create or replace`，沿用 `approve_day` 等既有做法）。
2. `supabase test db`：確認 pgTAP 的 56 個測試通過，以及既有的 `10_sensitive_fields`、`27_memory`、`28_expenses`、`29_bookings_lists` 沒有退步（RESTRICTIVE policy 與函式檢查不影響一般 session）。
3. 端到端：`pnpm --filter @atps/web exec next dev --port 3000`，以 `demo:link` 建立使用者後走 DCR → 同意頁 → token：
   - 解碼 access token，`aud` 應為 `atps-mcp`、有 `client_id`；一般登入的 token `aud` 仍為 `authenticated`，呼叫 `/api/mcp` 回 401。
   - `/api/mcp` 的 `tools/list` 有五個工具；`get_trip`、`export_trip_file`、`check_day`、`list_proposals` 以示範資料（`demo:seed … --phase=planning`）回傳。
   - 在行程備註與項目名稱放入某位成員儲存的全名（該成員的敏感欄位開關全部關閉），`get_trip`、`export_trip_file`、`list_proposals` 的輸出不含該全名；暫時移除 service role key 時這些工具回通用失敗訊息（fail closed）。
   - 以該 access token 直接呼叫 PostgREST：`/rest/v1/bookings`、`/rest/v1/expenses`、`/rest/v1/memories` 回空陣列，`/rest/v1/rpc/list_trip_sensitive_fields` 回 42501；`/rest/v1/trips`、`/rest/v1/itinerary_items` 照常。
   - `/settings/agents` 列出剛授權的 client，撤銷後該 token 的 refresh 失敗、`/api/mcp` 呼叫回 401（修正後需重測，見上表）。

## 殘餘風險與後續

- 撤銷授權後，已發出的 access token 直接呼叫 PostgREST 仍有效到 `exp`（Supabase 預設最長 3600 秒）；只有 `/api/mcp` 會即時拒絕。畫面只顯示「已撤銷」，不宣稱 token 立即失效。縮短風險的方式是調低 Auth 的 `jwt_expiry`（影響所有登入，未採用）。

- OAuth token 仍可直接呼叫編輯與批准函式（`edit_trip_items`、`apply_owner_change`、`apply_trip_file`、`approve_proposal`、`approve_day`），權限與使用者的 App session 相同，但略過伺服器的重算與確認（決策 0014 第 5 節）。
- 個資移除只涵蓋已儲存的敏感欄位值與電話、電子郵件的規則：沒有儲存為敏感欄位的全名無法辨識（與 App 的匯出相同）。MCP 路徑因此有一處 service role 使用（`mcp_scrub_values`），範圍與理由見決策 0014 第 3 節。
- 其他經 RLS 可讀的資料（`readonly_links`、`trip_invitations`、`api_key_records` 的中繼資料）未納入限制，決策 0014 第 5 節只列預訂、記帳、記憶與敏感欄位。
- M2 的 `apply_trip_file` 會經 RLS 寫入預訂與清單：OAuth token 寫不進預訂，M2 要決定預訂變更的處理（預設為差異中標示不可套用）。
- 正式環境改用非對稱簽章後，Custom Access Token Hook 與 `getClaims` 的行為需再確認。
