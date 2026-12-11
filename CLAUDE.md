# AI 旅行規劃系統：專案守則

計畫與規則的唯一依據是 `docs/implementation-plan.md`。本檔與計畫衝突時以計畫為準。

## 指令

| 用途 | 指令 |
|---|---|
| 安裝 | `pnpm install` |
| 單元與工具測試 | `pnpm test`（含 `pnpm test:workflow`，須在 repo 根目錄執行） |
| 型別檢查 | `pnpm typecheck` |
| Lint 與依賴方向 | `pnpm lint`（含 `pnpm depcruise`） |
| Build | `pnpm build` |
| 資料庫（需 Docker） | `supabase start`；套用 migration `supabase db reset`；pgTAP `supabase test db` |
| E2E（390 與 1280） | `pnpm test:e2e`，首次執行前 `pnpm --filter @atps/web exec playwright install chromium` |
| AI 評估（錄製回應，報告寫入 `docs/verification/evals/`） | `pnpm evals:run`；指定場景 `EVAL_SCENARIOS=E6 pnpm evals:run` |

## 結構與依賴

- 目錄依計畫第 2.1 節；套件名稱為 `@atps/<目錄名>`。
- 依賴表只在 `tooling/package-graph.cjs` 修改，改完執行 `pnpm sync:manifests`。dependency-cruiser 規則由同一份表產生。
- 每個套件只經 `src/index.ts` 對外公開（`exports` 只開放 `.`）。`apps/web` 不得 import 套件內部檔案（M-02）。
- `packages/core` 不得 import 任何外部套件或 Node 內建模組；`packages/schemas` 只可 import zod（M-01）。
- 伺服器對外 fetch 一律經 `@atps/security` 的 `createAllowlistedFetch`；網域只在 `packages/security/src/fetch-allowlist.json` 經 PR 加入（S-05）。地區 pack 的 `officialSiteAllowlist` 必須與設定檔一致（`region-allowlist.test.ts`），新增官方來源前先以瀏覽器確認網址。`@atps/security` 使用 Node 內建模組，只可在伺服器端 import。
- TypeScript 6 的 `types` 預設為空；套件要用 Node 型別時在該套件 `tsconfig.json` 設 `"types": ["node"]`。

## 工作流程

- 一個 Task 一個 worktree、一條 branch、一個 Draft PR；PR 由使用者 merge。
- 先寫失敗測試，再實作。完成定義見計畫第 8.1 節。
- 證據寫入 `docs/verification/<Task 編號>.md`；新增或修改規則時更新 `docs/verification/traceability.md`。
- 完成一個 Task 即停止回報。

## 套件安裝

- `.npmrc` 設 `save-exact=true`，依賴版本固定（S-11）。
- `pnpm-workspace.yaml` 設 `strictDepBuilds: true`；需要執行安裝腳本的套件須明列於 `onlyBuiltDependencies`。
- TypeScript 固定 6.0.x：typescript-eslint 8.73 只支援 `<6.1.0`。

## 機密

- `.env` 與 `.env.*` 不納入版本控制，只提交 `.env.example`（S-12）。
- AI 與外部 API key 由使用者在設定頁輸入並存入 Vault，不放環境變數（C-02、D15）。
- pre-commit 以 gitleaks 掃描暫存內容，需先 `brew install gitleaks`；`pnpm install` 會經 `prepare` 啟用 husky。

## CI

- `.github/workflows/ci.yml` 的 job 名稱是分支保護要求的 status check 名稱，改名時同步更新分支保護。
- action 一律以 commit SHA 固定版本，註解標示對應 tag。
- Dependabot 只開 security updates，一般版本更新 PR 關閉（D25）。

## 資料庫

- 資料表欄位與 `packages/schemas` 的 row schema 必須一致（`tooling/schema-migration-consistency.test.ts`）；數值上下限見 `docs/decisions/0002-field-validation.md`。
- 新增資料表必須啟用 RLS，policy 依計畫第 6 節權限表，並在 `supabase/tests/` 加 pgTAP 測試。
- 權限判斷用 `private` schema 的 helper（security definer、`search_path = ''`）；`private` 不經 PostgREST 公開。
- E2E 的 `/api/*` 測試需要 `supabase start` 與 `apps/web/.env.local`（範本見 `.env.example`）。需要登入的 E2E 另需本機的 `SUPABASE_SERVICE_ROLE_KEY`（`supabase status -o env` 的 `SERVICE_ROLE_KEY`）。
- API key 只經 `save_api_key`、`decrypt_api_key`、`decrypt_job_api_key` 存取（擁有者 `atps_key_keeper`，只授權 service_role）；service role client 只在 `apps/web/lib/server/supabase.ts` 建立。
- 敏感欄位（全名、電話、電子郵件）只經 `save_sensitive_field`、`set_sensitive_sharing`、`list_trip_sensitive_fields`（session）與 `ai_sensitive_fields`（service_role）存取，擁有者 `atps_pii_keeper`。送往 AI 的 input 一律經 `@atps/security` 的 `buildAiPayload`（S-07）；伺服器 log 一律經 `createLogger`（S-10）。
- 送往 AI 的 input 以 `composeRoleInput` 組成：網頁、搜尋結果、成員自由文字與行程資料放在資料區塊（S-03）。AI 輸出一律經 `handleRoleRun`／`gateRoleOutput` 才寫入，去處只有候選、核實結果、交通估算與待批准提案（S-01）。新增 prompt injection 案例加在 `packages/ai/src/injection/cases.ts`。
- Google Maps 內容只保存 place_id 與 30 日內的座標（D28）；名稱、地址、評分、照片只即時顯示。逾期座標由 pg_cron 每日清除（`private.purge_expired_coordinates`）。導航只用 `directionsUrl`（Maps URLs，不含 key）。
- 照片只經伺服器 `sanitizeImage` 移除 EXIF 後以 service role 寫入 bucket `trip-photos`（使用者沒有 Storage 寫入權）；顯示經同源 `/api/photos/…`（S-09）。
- 即時資料（T22）：天氣用 Open-Meteo（座標只送小數第二位）；氣象廳警報讀 `bosai/warning/data/r8/`（舊的 `data/warning/` 已停止更新）；ODPT 只接 `JAPAN_ODPT_TRAIN_STATUS` 列出的基本ライセンス與 CC 資料集。路線狀態以 core 的 `routeLiveView` 顯示（沒有來源為「無即時資料」），異常營運以 `transitAtRiskChanges` 產生 At Risk 提案；官方運行情報頁的核實結果經 `acceptOfficialTransitReport`。
- 遠端 MCP（決策 0014，M1）：agent 以 Supabase OAuth token 經 `/api/mcp` 存取，`guardMcpRequest` 只接受 `aud` 含 `atps-mcp`（`MCP_AUDIENCE`；Custom Access Token Hook `private.mcp_access_token_hook` 只對有 `client_id` 的 token 改 `aud`），並在 claim 檢查與速率限制後以 `auth.getUser(token)`（`McpGuardDeps.sessionUserId`）確認 session 仍在且使用者等於 `sub`，撤銷授權後 `/api/mcp` 即時 401（直接呼叫 PostgREST 的 token 仍可用到 `exp`，殘餘風險，決策 0014 第 5 節）；MCP 路徑只用該 token 建立的 client（`createSupabaseTokenClient`），不解密 key、不對外 fetch，也不使用 service role，唯一的例外是移除個資（S-07）：OAuth token 呼叫不了 `list_trip_sensitive_fields`，伺服器經 `createSupabaseServiceClient` 只呼叫 `mcp_scrub_values`（擁有者 `atps_pii_keeper`，只授權 service_role，回傳行程所有成員的敏感欄位值，只用於從輸出移除文字、不回傳）；已知值經 `ServerAccess.knownSensitiveValues` 注入，提供者失敗時載入器與工具必須失敗（fail closed），不可當作沒有已知值（`scrub-core.ts`；`get_trip`、`check_day`、`list_proposals` 經 `McpLoaders.loadScrub`）；載入器經 `ServerAccess` 注入，工具在 `lib/server/mcp-tools/`，只讀取的工具標 `readOnlyHint`。JWT 有 `client_id`（`private.is_oauth_client()`）時，預訂、記帳、記憶與敏感欄位以 `AS RESTRICTIVE` policy 拒絕、相關 security definer 函式開頭以 42501 拒絕；新增處理這些資料的資料表或函式要同步加（`35_mcp_oauth_restrictions.test.sql`；`mcp_scrub_values` 的測試在 `35_mcp_scrub_values.test.sql`）。已連接的 agent 在 `/settings/agents`（`listGrants`、`revokeGrant`）。
- 旅行基線（T23）只經 `save_trip_baseline`、`confirm_trip_baseline`（擁有者 `atps_baseline_writer`）寫入；確認前 Server Action 以 core 的 `checkBaseline` 重新檢查，有矛盾不確認。authenticated 沒有 `trips` 的 UPDATE。確定性的評估場景放 `evals/baseline/`。
- 多 AI 研究（T24）：Research A–D 以 `researchTrackInput` 只帶行程與基線，不讀其他方向結論；候選只經 `add_research_candidates`（service_role，擁有者 `atps_candidate_writer`）寫入，一律 Unverified。AI 輸出含圖片網址由 `gateRoleOutput` 拒絕。AI 與網頁內容一律以 `apps/web/components/safe-markdown.tsx` 的 `SafeMarkdown`、`SafeLink` 呈現。
- 交叉核查（T25）：去重用 core 的 `findDuplicateGroups`，合併只經 `merge_duplicate_candidates`；核實結果先經 `crossCheck`（證據順序、Conflict、同一家上限）再經 `apply_verification` 寫入（擁有者 `atps_verification_writer`，資料庫再套一次同一家上限）。事實主張存 `fact_claims`，判定結果存 `facts`。確定性評估場景放 `evals/crosscheck/`。
- 候選篩選（T26，決策 0007 暫定）：core 的 `screenCandidates` 以確定性規則評八個維度與 Primary／Backup，只經 `apply_candidate_scores` 寫入。
- 地理分區（T27，D29）：以 Transport 的模型設定執行 `zoningSpec`；輸入以 core 的 `zoningInput` 組成，不可加入 place_id、座標等 Google Maps 內容；輸出經 `gateZoningOutput` 檢查、`ensureZoneBackups` 補 Backup 後只經 `apply_zoning` 寫入。
- 交通動線（T28，D27、決策 0008）：每個估算經 core 的 `withBuffer` 加固定緩衝（每段 10 分鐘＋每次轉乘 5 分鐘），`comparePlans` 產生四種方案；只經 `apply_mobility_segments` 寫入；Google Maps 連結用 `directionsUrl`（含 origin）。
- 每日草案（T29）：core 的 `draftDays` 只計算、不寫入；只排 Verified 與 Partially Verified，順序為固定活動、時段敏感、高優先、餐飲、彈性，Backup 只列清單。
- 可行性與鎖定（T30）：草案一律經 core 的 `planFeasibleDays`（排入時遵守營業時段、交通、固定活動前後 15 分鐘緩衝，再以 `checkDay` 核查十一項），放不下的項目留在 Candidate List。營業時段經 `set_item_availability`（service_role，AI 核實）或成員匯入設定檔（`add_trip_item` 等成員寫入函式）寫入。批准只經 `approve_day`（擁有者 `atps_change_writer`）：Server Action 重新計算草案、該日有會擋下的問題時不送出；所有日期批准後行程與項目進入已鎖定。
- 旅前再核實（T31，C-12）：只有 Owner 經 `set_reverify_schedule` 開關（預設關閉）。Vercel Cron 每天呼叫 `/api/cron/reverify`（`Authorization: Bearer $CRON_SECRET`，設定見 `apps/web/vercel.json`）；以 core 的 `dueReverification` 依目的地時區判斷 T-7、T-1，job 只經 `start_reverification` 建立（發起人固定為 Owner）。再核實不寫回核實狀態，問題項目只經 `submit_reverify_at_risk` 以 approved_fact_invalidated 提案標示 At Risk。
- 成員（T32）：authenticated 不能直接新增 `trip_members`；只經邀請連結加入（`create_trip_invitation` 只限 Owner、只回傳一次 token、資料庫只存 SHA-256，`accept_trip_invitation` 由受邀者本人，擁有者 `atps_member_manager`）。角色變更與移除沿用 T03 的 RLS。成員被移除或退出時，trigger `cleanup_removed_member` 刪除其行程記憶與通知（SH-07）。新資料表要先 `revoke all ... from anon, authenticated` 再授權（Supabase 預設權限會授予整張表）。
- 唯讀連結（T33，C-10、SH-08）：token 只經 `create_readonly_link`（只限 Owner）產生；讀取只經 `readonly_trip`（anon 可呼叫，擁有者 `atps_readonly_reader`，只有讀取權限）。`/r/[token]` 頁面不得載入 AI、外部資料來源、背景 job、service role 或 Server Action（`readonly-boundary.test.ts` 會檢查）。
- 共同批准（T34）：批准與否決經 `/trips/[tripId]/proposals` 的 Server Action，以 core 的 `applyChange` 與 `SupabaseChangeWriter`（使用者 session）執行，批准者取自 session。Realtime 由瀏覽器以 anon key 與本人 session 訂閱 `notifications`（訂閱前先 `realtime.setAuth`，否則 RLS 不推送）；CSP 的 `connect-src` 只另外允許 `NEXT_PUBLIC_SUPABASE_URL`。`packages/db` 讀取 `itinerary_items` 時把 Postgres 的 `HH:MM:SS` 轉為 `HH:MM`。
- 離線（T35，D11、SH-05）：當日包與佇列的計算在 `@atps/offline`（純函式）；瀏覽器端 IndexedDB 在 `apps/web/lib/client/offline-store.ts`。`public/sw.js` 只快取 `/offline-today`、`/_next/static`、`/api/photos`、`/icons`，`/trips/<id>/today` 離線時改回應 `/offline-today`；API 與 Server Action 不快取。離線修改只經 `/api/trips/[tripId]/offline-proposals` 建立待批准提案。
- Morning Check（T36）：core 的 `morningCheck` 計算十項（天氣、警報、交通、固定活動、預約、營業、第一段交通、行李、同行者、Backup），沒有資料標示「無資料」不當作通過；只經 `complete_morning_check`（擁有者 `atps_change_writer`，Owner、Companion）寫入：At Risk 以 approved_fact_invalidated 提案自動套用、Standby 提升候選、該日進入 Day Ready、結果存 `morning_checks`。確定性評估場景放 `evals/morning/`。
- 離開前檢查（T37）：core 的 `departureCheck`（純函式，瀏覽器端以當日包計算，離線可用）；偏差依決策 0004 的 `classifyDelay` 分級，L1 以上建議進入 Incident Mode。E2E 以 Playwright 的 `page.clock` 模擬旅行當天。
- Incident Mode（T38）：core 的 `planIncident`（純函式）計算分級、Current State Snapshot、重算範圍（只到下一個 Hard Constraint，最遲到達為開始前 15 分鐘）與最多三個替代方案（同區域、鄰近區域、交換今日順序、使用另一日候選、刪減活動），附交通與比較表。伺服器以使用者 session 讀取資料重新計算，只經 `start_incident`（擁有者 `atps_change_writer`）建立即時分支（同一 base version 的待批准提案），不改動行程；批准經 `/proposals` 的 `approve_proposal`。行程鎖定後，trigger `sync_lifecycle_with_schedule` 讓候選排入某日成為已修改、移回候選清單成為已核實。確定性評估場景放 `evals/incident/`。
- 移回候選清單（T38 修正）：行程鎖定後已排入的項目經提案移回候選清單時，trigger `sync_lifecycle_with_schedule` 設為待核實、未核實（Conflict 維持），須經 `apply_verification` 重新核實才會再被選用。
- Actual Timeline（T39）：成員以本人 session 寫入 `actual_timeline_entries`（trigger `check_actual_timeline_entry` 檢查同一行程、時間不晚於現在、該日未完成）；core 的 `actualTimeline` 計算 Planned vs Actual，只經 `produce_actual_timeline`（擁有者 `atps_change_writer`）保存於 `days.actual_timeline`。只有最後一筆紀錄為完成的項目成為已完成（資料庫依紀錄重新判斷），該日進入已完成；最後一日產生後行程進入已結束。
- 旅後（T40）：旅後狀態只經 `set_post_trip_status`（擁有者 `atps_change_writer`，行程須為已結束）；需要標記的是排入過或有紀錄的項目，去過（最後一筆為完成）才可標完成或不推薦，沒去過只可標略過、取消或再訪；全部標記後行程封存。MEM-04 比較報告由 core 的 `postTripReport` 以各日 `days.actual_timeline` 計算，不寫入記憶。
- 記憶（T41，決策 0009）：使用者以本人 session 手動新增、修改、刪除（來源只能是 manual）；旅後提案由 `@atps/memory` 的 `postTripMemoryProposals` 依比較報告產生，經 `create_post_trip_memory_proposals`、`decide_memory_proposal`（擁有者 `atps_memory_writer`）由本人批准後寫入。service_role 沒有 `memories` 的寫入權（AI 不可寫入記憶；E2E 以本人 session 建立測試記憶）。trigger `check_memory_write` 拒絕身分與聯絡資料。共同行程以 `trip_memories`（不回傳擁有者）或 service client 讀目前成員的記憶，經 `mergeMemories` 取最保守值，再以 `memoryBlockContent` 依角色 `memoryScope` 放入 member_preference 資料區塊。
- 記帳與分帳（決策 0010 X）：計算在 core 的 `expenses.ts`（以幣別最小單位整數計算；`currencyDecimals` 與資料庫 `private.currency_decimals` 相同，TWD 不用小數）。花費與分攤只經 `save_expense`（擁有者 `atps_expense_writer`，分攤總和等於金額、成員屬於行程）；主幣別、匯率、結算以本人 session 直接寫入（RLS 限 Owner、Companion）。匯率由使用者輸入，不呼叫外部匯率服務。service_role 沒有記帳資料的權限（不送 AI）。功能開關 `expense_ledger` 由 migration 開啟。
- 介面（ORYZO 工作版）：顏色、字級、圓角只用 `apps/web/app/globals.css` 的 token；頁面 CSS 不寫死顏色、不寫 `prefers-color-scheme`（`tooling/ui-tokens.test.ts` 檢查）。按鈕與輸入欄外觀 36px（`--control`），按鈕以 `::after` 把觸控範圍補到 44px（`--hit`），方形按鈕四邊都補；捲動區內的按鈕要留 4px 上下 padding，否則 `::after` 會造成捲動。畫面上不放說明文字，只留狀態、空清單與不能操作的原因（使用者 2026-11-29）；點綴色只用於 At Risk、衝突、晚到與錯誤。按鈕依 Meta Astryx：每個按鈕必須有 `primary`、`secondary`、`ghost`、`danger` 之一（`className` 放在第一個屬性），每個畫面一個 primary，會寫入的危險操作以 `window.confirm` 確認（`tooling/ui-buttons.test.ts`）；E2E 點到這些按鈕時要接受 dialog。元件樣板在 `/styleguide`（靜態），新增元件時一併加上。
- 使用者邏輯（`docs/verification/ux-logic-2026-11-27.md`）：行程內固定四個分頁 現在、行程、提案、更多（`components/trip-nav.tsx`，手機在底部、1024px 以上為左側欄）；新頁面歸入其中一個分頁，其他放「更多」（`/trips/[tripId]/more`），由分頁兩次點擊內可到。「現在」（`/today`）依行程狀態顯示規劃步驟、下一站或旅後標記（`lib/now-view.ts`）。工作畫面用 `app/shell.css` 的 `.screen`：在 390×844 與 1280×800 不用捲動，標題與按鈕固定、只有清單捲動（`ScrollKeeper`，篩選放網址），主要按鈕放在下方的 `.screen-actions`。清單每項一行（`.rows`），詳情另開；1024px 以上左清單、右詳情（`.split`）。共用樣式放 `shell.css`，不要依賴其他頁面載入的 CSS。換步驟時切換的按鈕要給不同 `key`（React 重用同一個 button 改成 submit 會直接送出）。E2E 以 `e2e/ux-logic.spec.ts` 量測；示範資料 `demo:seed 電子郵件 --phase=trip|planning|post`。
- 行程編輯（決策 0010 E）：成員新增的項目來源為 `user`、核實狀態為 `user_confirmed`（check constraint 綁定，AI 核實不能改寫），`canEnterDraft` 與 `approve_day` 接受。鎖定前且影響的日期都是草案時只經 `add_trip_item`、`update_trip_item`、`delete_trip_item`、`schedule_trip_items`（擁有者 `atps_item_editor`，Owner、Companion）；鎖定後或該日已批准，同一個畫面以 core 的 `memberChange` 建立提案（`add_item`、`update_item`、`remove_item`、`schedule_item`），只有成員提出的提案可含前三種（AI 的角色輸出用 `aiChangePayload`）。第一次手動排程時把畫面上的自動草案一併寫入並設 `trips.manual_schedule`，之後草案日改顯示資料庫中的排程（`manualDayDraft`），以 `checkDay` 只提示。Server Action 邏輯在 `apps/web/lib/server/item-edit-core.ts`。
- 完整的行程編輯（決策 0011）：生效方式以 core 的 `editMode(tripStatus, days, role)` 判定。鎖定後（或該日已批准）Owner 經 `apply_owner_change`（擁有者 `atps_change_writer`，以 Owner 名義建立提案並立即 `commit_proposal`，留下 Change Log、通知、SH-04）直接套用，Companion 照舊提案。行程分頁的清單內編輯模式在 `app/trips/[tripId]/days/day-editor.tsx`：自動順延用 core 的 `shiftDay`、`reorderDesired`（純函式，只往後移，固定活動不動），「完成」以 `saveDayBatch` 一次送出（草案日 `edit_trip_items` 一個交易）。兩站之間的交通存 `travel_legs`（RLS：Owner、Companion 直接寫入，只存項目編號，D28），排程間隔用 `legGapMinutes`。行程設定 `update_trip_settings`（擁有者 `atps_trip_settings_writer`，只限 Owner）同步寫入 Trip Baseline v1，改日期前 Server Action 以 `checkBaseline` 比較。表單格線的日期與時間輸入欄修正在 `app/shell.css`；E2E `full-edit.spec.ts` 檢查 390 與 1280 不超出、不重疊。
- 預訂與清單（決策 0010 B）：`bookings`、`checklists`、`checklist_items` 以本人 session 直接寫入（RLS：成員可讀，Owner、Companion 可寫）；先 `revoke all ... from anon, authenticated, service_role`，service_role 與 `atps_readonly_reader` 沒有權限（預約碼不送 AI、不出現在唯讀連結，`tooling/booking-ai-boundary.test.ts` 檢查 AI 入口不讀取預訂）。計算一律經 core 的 `withBookings` 把預訂換算為行程時區的固定活動（住宿不佔時段；跨日分成首尾兩段；有關聯項目且項目排在同一天時以項目代表），伺服器讀取用 `loadBookingConstraints`（不選預約碼）。`checkDay` 與 `morningCheck` 以關聯預訂視為已預約，Incident Mode 把關聯項目當 Hard Constraint，自動草案不另外排入關聯項目。旅行基線的航班與住宿在預訂畫面唯讀列出，不搬移。當日包含當天的預訂（含預約碼）與清單。
- 搜尋加入地點（決策 0010 S）：`createGoogleMapsClient().searchPlaces` 以使用者 Vault 的 Maps key，經 `createAllowlistedFetch({ allowlist: FETCH_API_HOSTS })`（`fetch-allowlist.json` 的 `apiHosts`，與讀取網頁的 `hosts` 分開；帶標頭或內容的請求不跟隨 redirect）。只保存 place_id，名稱預設為搜尋字；顯示「資料來源：Google Maps」。E2E 以 `E2E_PLACES_FIXTURE=1`（`playwright.config.ts`）改用合成回應。
- 行程匯入（決策 0010 I）：貼上的文字先經 `@atps/security` 的 `buildImportPayload` 移除全名、電話、電子郵件，以資料區塊「貼上的文字」送出；`importSpec()` 以 Master Planner 的設定與本人 Vault key 執行，輸出經 core 的 `gateImportOutput`，只回傳給本人的預覽（不保存、不寫 log）。確認的列在 `apps/web/lib/server/import-confirm-core.ts` 經 `saveBookingAction` 與 `parseEditForm`＋`submitEdit` 以本人 session 寫入（鎖定後 Companion 的地點成為提案、Owner 直接套用，不帶 place_id）。寫入的模組不可 import AI 模組（`tooling/booking-ai-boundary.test.ts`）。E2E 以 `E2E_AI_FIXTURE=1` 改用錄製回應（`import-fixture.ts`）。
- 行程設定檔（決策 0012 A）：YAML 的 schema 在 `packages/schemas/src/trip-file.ts`（版本 1、拒絕未知欄位、Google Maps 連結規則在 `maps-url.ts`），文字解析與行號在 `apps/web/lib/trip-file-text.ts`（`yaml` 只在 apps/web）。匯出、差異與套用計畫是 core 的 `exportTripFile`、`diffTripFile`、`planTripFileApply`（純函式，以 id 前 8 碼比對；未修改的檔案差異為空）。匯出只含可排入的地點，不含預約碼，自由文字經 `buildImportPayload` 的規則移除全名、電話、電子郵件。確認只經 `apply_trip_file`（security invoker，一個交易：`update_trip_settings`、`edit_trip_items` 或 `apply_owner_change` 或提案、預訂與清單的 RLS），伺服器重新計算差異、只套用勾選的 key。項目新欄位 `maps_url`、`filled_by`、`source_url`、`checked_at`；AI 填寫超過 14 天（`AI_FILLED_STALE_DAYS`）在「現在」規劃步驟與 Morning Check 提醒。
- App 內的編輯順序（決策 0012 B）：行程分頁的「新增地點」先到快速加入（`/trips/[tripId]/items/quick`，core 的 `parseQuickAdd`，一行一個 Google Maps 連結或名稱，放進候選清單），加入後「交給 AI 補資料」到設定檔。每天的出發時間是第一個地點的開始時間；「重排時間」與「依地區排序」（`orderByArea`，地區文字或 T27 分區）以 core 的 `dayPlacements` 推算，經 `submitBatch` 寫入（`apps/web/lib/server/arrange-core.ts`），`checkDay` 只提示。
- 匯入的身分與再訪（決策 0013 A）：地點是 `visit_of` 為空的 `itinerary_items` 列（id 永久不變），再訪是 `visit_of` 指向地點的另一列（`visit_note` 為這次造訪的說明；一列仍是一次造訪）。`visit_of` 只在新增時寫入、只能指向同一行程的地點（trigger `private.check_visit_of`）；地點的描述欄位由 trigger `private.sync_place_fields`（擁有者 `atps_place_sync`）同步到每一列，停留與時段不同步（設定檔改停留時對每一列寫入）。沒有 id 的地點依 core 的 `matchPlace`（place_id → 矛盾特徵 → 連結 → 名稱＋地址或 30 日內座標 → 內容完全相同）比對；只有名稱相同時差異畫面標示「可能重複」，選擇（`choices`，key 為 `place:new:<index>`、`booking:new:<index>`）前不能套用。預訂依類型＋開始時間＋標題、清單依類型＋標題、清單項目依文字比對；同一份檔案重複匯入沒有差異。每日的造訪可寫 `{place, note}`，同一天再訪要有 note。
- 航班日（決策 0013 B）：每個航班（預訂與旅行基線）經 core 的 `withBookings`／`tripFlightSegments` 從「起飛減緩衝」（`FLIGHT_BUFFER_MINUTES` 120，航班預訂的 `buffer_minutes` 可改，只有航班可填）成為「報到」固定活動；離開的航班（起飛日為最後一天、降落日晚於結束日或沒有降落時間）到 23:59，行程中的航班到降落。`dayPlacements` 在固定活動前後留 `FIXED_GAP_MINUTES`（30＋15，與 `checkDay` 的 `fixed_buffer` 相同），離開的航班前放不下時列為 `FLIGHT_BUFFER`、不往後推；`fixedOn` 不重複列出已由關聯地點代表的預訂。
- 驗證報告、排程、修訂號與優先順序（決策 0013 C–F）：`diffTripFile` 回傳 `warnings`（`STALE_REVISION`、尚未選擇的可能重複）與 `revision`；core 的 `validationReport` 把錯誤與警告轉成 `validation` 報告（代碼、App 計算的數字、`adjustable_place_ids`、`suggested_action`），apps/web 以 `stringifyReport` 輸出 YAML，匯入與差異畫面「複製給 AI」（`lib/copy-text.ts`、`REPORT_PROMPT`）。匯出含行程的 `revision`（`trips.revision`，可匯出的內容改變時由 trigger 加一，擁有者 `atps_revision_writer`；與 `current_version` 分開）與唯讀的 `schedule`（匯入忽略）；較舊的檔案勾選刪除時伺服器要求 `staleConfirmed`。地點的 `place_priority`（required、preferred、optional）與 `min_stay_minutes` 隨地點同步；排不下的建議順序為重複 → optional → 移到其他天 → 縮短，required、固定活動與預訂不刪。數字欄位：version、revision、stay_minutes、min_stay_minutes、buffer_minutes。
- 匯入的 P0 修正（決策 0013 第 10 節）：差異畫面每次改變勾選都由伺服器以同一份勾選重算（`diffTripFile` 的 `selected`、`known`，回傳 `selected` 與 `blocking`），確認時送回同一份，`blocking` 有內容時不寫入。資料庫中已有的重複地點（完整名稱相同、沒有矛盾特徵）與清單：檔案只保留一筆時其他筆標為「重複」、預設勾選刪除，參照改指向保留的那一筆；兩筆都在檔案中時只警告。`trip.id` 不符時只報 `OTHER_TRIP`。航班預訂可關聯機場（`item_id`），機場不固定在起飛時間，機場造訪接報到不加交通與緩衝（`FixedSlot.place`、`checkDay` 的 `fixedPlace`）；同一地點的造訪之間沒有交通資料時不加交通。`schedule` 為 `{revision, days}`，交通附 `travel_source`。
- 進入 App：`/login` 以 Email magic link 登入（本機信件在 Mailpit http://localhost:54324）；首頁為行程卡片（目前行程在最上），建立行程另開 `/trips/new`（id 由伺服器產生，RETURNING 受 RLS 限制）。本機示範資料：`pnpm --filter @atps/web demo:seed 電子郵件`（只可寫入本機）。本機一鍵登入：`pnpm --filter @atps/web demo:link 電子郵件` 印出一次性連結（`/auth/callback?token_hash=…`，伺服器以 `verifyOtp` 驗證，任何瀏覽器可開啟）。
- Session 更新：`proxy.ts` 每次頁面請求以 `auth.getUser()` 更新過期的 token 並寫回 cookie；Server Component 的 Supabase client 不寫 cookie（寫入失敗略過）。
- workflow 測試（`pnpm test:workflow`）會打包 repo 內所有 workflow；`tooling/workflow-test-loader.mjs` 讓測試 worker 載入工作區套件的 TypeScript 原始碼。
- React 19 在 Server Action 完成後會重設 `<form>`：受控的輸入欄位（尤其核取方塊）不要放在送出用的 form 內。
- 函式擁有者沒有 `auth` schema 權限；security definer 函式取目前使用者用 `private.session_user_id()`（T09）。
