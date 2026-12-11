# 規則追蹤表

計畫第 9.2 節：第 2 至 7 節每個規則編號對應至少一個自動測試或真機項目。「未驗收」表示尚未有對應測試。

| 狀態 | 意義 |
|---|---|
| 已驗收 | 有自動測試或真機 PASS |
| 部分 | 規則中部分條件已有測試或設定 |
| 未驗收 | 尚未有對應測試 |

## 第 2 節 依賴規則

| 規則 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| M-01 | T01 | `tooling/dependency-rules.test.ts`：M-01 兩個案例 | 已驗收 |
| M-02 | T01 | `tooling/dependency-rules.test.ts`：M-02 案例 | 已驗收 |
| M-03 | T01、T02 | `pnpm lint` 執行 depcruise；CI job「test、typecheck、lint、build、依賴方向」執行 depcruise（PR #2） | 已驗收 |
| M-04 | T06、T09 | T06：`packages/core/src/ports.ts`、`packages/db/src/repositories.test.ts`；T09：`applyChange` 只經 `ChangeWriter` port 寫入（`packages/core/src/apply-change.test.ts`、`packages/db/src/change-writer.test.ts`） | 已驗收 |
| M-05 | T01 | `tooling/dependency-rules.test.ts`：M-05 五個案例與全庫檢查 | 已驗收 |

## 第 3 節 連接安全

| 規則 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| C-01 | T13、T19 | 待建立 | 未驗收 |
| C-02 | T12 | `supabase/tests/08_api_keys.test.sql`（Vault 密文、只限 service_role 解密）；`apps/web/lib/server/api-keys-core.test.ts`（只解密 session 本人的 key）；E2E 只顯示末四碼 | 已驗收 |
| C-03 | T12、T13、T19、T22 | T12：儲存前測試呼叫的掛鉤，失敗時不儲存（`packages/core/src/api-keys.test.ts`）；T13：三家 AI 的測試呼叫（`packages/ai/src/providers.contract.test.ts`）；T19：Google Maps 以只取編號的 Text Search 測試，失敗時不儲存（`packages/data-sources/src/google-maps.contract.test.ts`）；T22：ODPT 以東京 Metro 運行資訊測試，失敗時不儲存（`packages/data-sources/src/live-data.contract.test.ts`） | 已驗收 |
| C-04 | T12、T17 | T12：固定錯誤訊息（pgTAP、單元測試）、E2E 頁面不含完整 key、`tooling/scan-client-bundle.cjs`（CI build 後執行）；T17：`createLogger` 寫出前遮罩 key 與敏感欄位（`packages/security/src/logger.test.ts`）；Docker image 於 T04 已驗證不含 `.env` | 已驗收 |
| C-05 | T12 | `08_api_keys.test.sql`：A 沒有 key 時 A 的 job 不借用 B 的；Server Action 忽略表單傳入的擁有者；功能降級於各功能 Task | 已驗收 |
| C-06 | T11、T12 | T12 實作 `api_key`；`plan_oauth` 以 T11 的 `CredentialProvider`（`available: false`）預留 | 已驗收 |
| C-07 | T13 | `packages/ai/src/providers.contract.test.ts`：只連官方 HTTPS 端點、逾時分類、限流後以退避重試成功；T19：Google Maps 只連 `places.googleapis.com`、設逾時、拒絕 redirect，限流時回報錯誤不自動重試；T22：Open-Meteo、ODPT 只連固定官方端點、設逾時、拒絕 redirect、回應上限 2 MB（`packages/data-sources/src/live-data.contract.test.ts`） | 已驗收 |
| C-08 | T14、T38 | T14：`packages/core/src/role-runner.test.ts`（故障時不自動切換，回傳下一順位）；詢問畫面於 T24 起的 job 畫面。T38：Incident Mode 以 core 的 `planIncident` 確定性計算，不呼叫 AI，沒有供應商故障的情況；離線包的 Backup 與 Standby 仍顯示於當日行程 | 部分 |
| C-09 | T03 | `supabase/tests/01_rls_enabled.test.sql`、`02_trip_permissions.test.sql`（anon 無權限）；伺服器端只用 anon key | 部分 |
| C-10 | T33 | `supabase/tests/22_readonly_links.test.sql`：token 由 `create_readonly_link` 產生（256 位元），資料庫只存 SHA-256；期限 1–30 天；撤銷、過期後讀不到；Owner 不能自行寫入 token（`04_entity_permissions.test.sql`）；E2E 撤銷後無法存取 | 已驗收 |
| C-11 | T03 | `apps/web/lib/server/guard.test.ts`；`supabase/tests/03_rate_limit.test.sql`；`apps/web/e2e/guard.spec.ts` | 已驗收 |
| C-12 | T05、T12、T31 | T05：`apps/web/workflows/spike-long-job.workflow.test.ts` 確認 job 輸入與結果帶發起人編號；T12：`decrypt_job_api_key` 只解密發起人的 key（`supabase/tests/08_api_keys.test.sql`）；T24：研究 job 的 step 只經 `decrypt_job_api_key` 取得發起人的 key，`add_research_candidates` 檢查發起人仍為 Owner 或 Companion；T31：`start_reverification` 建立的排程 job 發起人固定為 Owner、未開啟排程時不建立 job（`supabase/tests/20_reverify.test.sql`），再核實 step 檢查發起人仍為 Owner | 已驗收 |

## 第 4 節 程式安全

| 規則 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| S-01 | T09、T18 | T09：`packages/schemas/src/change.test.ts`（提案 schema）、`supabase/tests/05_apply_change.test.sql`（只有 `atps_change_writer` 可寫入正式行程表）；T18：`packages/core/src/output-gate.test.ts`（AI 提案只能是需要批准的種類、只能操作已知項目）、回歸測試集 `packages/ai/src/injection/`（21 筆，沒有批准或正式行程寫入）；T30：每日批准只經 `atps_change_writer` 擁有的 `approve_day`（`supabase/tests/19_feasibility_lock.test.sql`）；決策 0010：AI 提案只能含排程與 At Risk（`aiChangePayload`，`change.test.ts`、回歸案例 N4），`commit_proposal` 拒絕 AI 提出的新增、修改、刪除（`supabase/tests/28_item_editing.test.sql`） | 已驗收 |
| S-02 | T06、T14 | T06：`packages/schemas/src/schemas.test.ts`（拒絕未知欄位、格式與上下限）；T14：五個角色的 strict 輸出 schema（`packages/schemas/src/roles.test.ts`）、不符即丟棄並記錄、回傳原因與欄位（`packages/core/src/role-runner.test.ts`）；畫面顯示與重試隨各 job 畫面 | 部分 |
| S-03 | T18、T24 | T18：`packages/security/src/untrusted.test.ts`（資料區塊、偽造標記中和）；回歸測試集 `packages/ai/src/injection/`（七類各 3 筆）；網頁與搜尋結果只產生候選並附來源（`researchCandidate` 的 sources 必填）。T24：Research A–D 的輸入只含行程與基線的資料區塊，不讀其他方向的結論（`packages/core/src/research.test.ts`）；Research 的資料範圍只有基線 | 已驗收 |
| S-04 | T14 | `packages/ai/src/roles.test.ts`（五個角色的工具）、`packages/core/src/role-runner.test.ts`（只把內建搜尋交給 AI）、T13 adapter 拒絕清單以外的工具 | 已驗收 |
| S-05 | T16 | `packages/security/src/allowlisted-fetch.test.ts`（SSRF 測試集：IP 直連、DNS 解析至私有位址、redirect 至白名單外、https 與連接埠限制、大小、時間與內容類型上限、白名單設定檔格式、連線固定到已驗證位址）；`address.test.ts`（私有與保留位址）；T20：日本 pack 的 12 個官方主機加入設定檔，`packages/data-sources/src/region-allowlist.test.ts` 確認地區白名單與設定檔一致；連線真實網站於旅前 TBD；決策 0010：Places 文字搜尋的主機另列於設定檔的 `apiHosts`（不在讀取網頁的白名單），帶 key 的請求不跟隨 redirect、不接受保留標頭（`allowlisted-fetch.test.ts`），網址於 2026-11-28 以瀏覽器確認 | 已驗收 |
| S-06 | T14 | `packages/core/src/role-runner.test.ts`（步數與 token 超過即停止並記錄）；`supabase/tests/09_ai_settings.test.sql`；E2E 設定頁顯示每個角色的用量 | 已驗收 |
| S-07 | T17 | `supabase/tests/10_sensitive_fields.test.sql`（Vault 加密、沒有明文欄位、AI 用函式只回傳開啟「提供給 AI」的欄位且只授權 service_role）；`packages/security/src/payload.test.ts`（allowlist builder）；`packages/ai/src/outbound-payload.test.ts`（三家 outbound payload 快照：開關關閉時不含欄位值） | 已驗收 |
| S-08 | T01、T24 | T01：ESLint 禁止 `dangerouslySetInnerHTML`；`apps/web/lib/security-headers.test.ts`（CSP、nonce、HSTS）；`apps/web/e2e/security-headers.spec.ts`（實際回應標頭、腳本 nonce、無 CSP 違規）。T24：AI 與網頁內容共用的 `SafeMarkdown`、`SafeLink`（`apps/web/components/safe-markdown.test.tsx`、`packages/core/src/safe-markdown.test.ts`）：HTML 只當文字、連結只允許 https 並加 `rel="noopener noreferrer"`；E2E `apps/web/e2e/candidates.spec.ts` 確認注入的腳本不執行。T34：`connect-src` 只另外允許 Supabase 網址的 http(s) 與 ws(s)（Realtime），非 http(s) 網址不加入（`security-headers.test.ts`） | 已驗收 |
| S-09 | T21 | `packages/security/src/image.test.ts`（JPEG、PNG、WebP 移除 EXIF 與中繼資料、限制類型與大小）；`supabase/tests/12_photos.test.sql`（使用者不可直接寫入 Storage）；E2E `apps/web/e2e/photos.spec.ts`（上傳含 GPS 的照片後儲存的檔案沒有 EXIF） | 已驗收 |
| S-10 | T12、T17 | T12：`redactSecrets`；T17：`redactSensitive`、`createLogger`（`packages/security/src/logger.test.ts`），Server Action 失敗時經遮罩 log；AI 請求紀錄（`ai_usage`）只記錄用量，不含內容；資料庫與 repository 的錯誤訊息不含值 | 已驗收 |
| S-11 | T01 | lockfile 已納入；`.npmrc` `save-exact=true`；`strictDepBuilds: true` | 部分 |
| S-12 | T01、T02 | `.gitignore` 排除 `.env*`；`.env.example`；pre-commit gitleaks 擋下假 secret；CI gitleaks 擋下 PR #3 | 已驗收 |
| S-13 | T04 | `tooling/verify-docker-image.sh`：非 root、無 .env、無 API key | 已驗收 |
| S-14 | T02、T03、T14、T16、T18 | T02：test、typecheck、lint、build、依賴方向、gitleaks、依賴漏洞已啟用（PR #2、#3、#4）；T03：RLS 權限測試已啟用；main 分支保護已啟用（PR #5 為 blocked）；T14：AI 輸出 schema 驗證測試包含在 test；T16：SSRF 測試集包含在 test，並另列 CI 步驟；T18：prompt injection 回歸測試集包含在 test，並另列 CI 步驟。第 4 節列出的關卡全部啟用 | 已驗收 |
| S-15 | 每個 Task | PR #1、#2 附 `/security-review` 結果 | 部分 |
| S-16 | T19、T24 | T19：place_id 由伺服器以 Places 搜尋解析並比對名稱與位置，不符時回傳未解析（`google-maps.contract.test.ts`）；照片只依 place_id 取得。T24：`gateRoleOutput` 拒絕含圖片網址的輸出（`containsImageUrl`）；`toCandidateRows` 由伺服器解析 place_id，失敗時為 null 且 Unverified；`add_research_candidates` 固定寫入 Unverified（`supabase/tests/14_research_candidates.test.sql`） | 已驗收 |
| S-17 | T17、T19 | T17：payload builder 排除 place_id、地址、座標、當地名稱，三家 outbound 快照驗證；T19：解析只保存 place_id，不寫入 Google 名稱；詳情、評分與照片標示為不可儲存，只即時顯示；座標逾 30 日由排程清除（`supabase/tests/11_google_coordinates.test.sql`） | 已驗收 |

## 第 5 節 記憶

| 規則 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| MEM-01 | T41 | 三層 `memory_layer`（T06）；`/settings/memories` 依三層顯示，單趟記憶在 `/trips/[tripId]/memories` 新增；E2E `apps/web/e2e/memory.spec.ts` | 已驗收 |
| MEM-02 | T41 | `memories` 欄位（擁有者、層級、類型、項目、數值、單位、來源、批准時間、最後使用時間）；來源提案編號改指向 `memory_proposals`，`memories_source_matches` 檢查來源與編號一致（`27_memory.test.sql`） | 已驗收 |
| MEM-03 | T41 | `27_memory.test.sql`：service_role（AI）不可新增、修改、刪除記憶；使用者不可自行標示旅後來源；提案批准前不寫入、否決不寫入。`output-gate.test.ts`：五個角色輸出夾帶記憶一律拒絕 | 已驗收 |
| MEM-04 | T40 | `packages/core/src/post-trip.test.ts`（報告六項欄位齊全與各項計算）；E2E `apps/web/e2e/post-trip.spec.ts`；旅後提案依此報告產生於 T41 | 已驗收 |
| MEM-05 | T41 | 記憶只存於本系統 `memories`；各角色以同一份合併結果組成輸入，與 provider 無關（`research-core.test.ts`） | 已驗收 |
| MEM-06 | T06、T41 | T06：`04_entity_permissions.test.sql`（記憶只限本人存取）。T41：`27_memory.test.sql` 刪除後 `trip_memories` 不再讀出；`research-core.test.ts` 刪除後不出現在 payload；E2E 修改與刪除 | 已驗收 |
| MEM-07 | T41 | `27_memory.test.sql`：合併所有成員（含 Viewer）的記憶；電子郵件、電話、姓名不寫入（新增、修改、提案都檢查）；`packages/memory/src/merge.test.ts` 的 `identityViolation` | 已驗收 |
| MEM-08 | T41 | 決策 0009；`merge.test.ts`（數值取最小、時間取最晚或最早、預算依幣別、飲食限制全部保留、輸出不含擁有者）；`trip_memories` 不回傳擁有者；E2E 衝突標示且不顯示成員 | 已驗收 |
| MEM-09 | T32、T41 | `27_memory.test.sql`：成員離開後其記憶不再讀出（只讀目前成員，T32 的 trigger 刪除其行程記憶） | 已驗收 |
| MEM-10 | T41 | `27_memory.test.sql`：單趟 context 只在該行程讀出，不帶入其他行程 | 已驗收 |
| MEM-11 | T11、T41 | T11：`RoleSpec.memoryScope`、`scopeMemories`、`SupabaseMemoryReader`。T41：`memoryBlockContent` 只輸出範圍內的層級與類型（`merge.test.ts`），Research 以成員偏好資料區塊送出，範圍為空時不送（`research-core.test.ts`） | 已驗收 |

## 第 6 節 分享

| 規則 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| SH-01 | T03、T33 | `supabase/tests/02_trip_permissions.test.sql`（Owner、Companion、Viewer）；T33：唯讀連結（`22_readonly_links.test.sql`、E2E `apps/web/e2e/readonly.spec.ts`） | 已驗收 |
| SH-02 | T03、T17、T32 | 權限表每一格對應的測試見 `docs/verification/T32.md`「權限表」；已實作的動作全部有 Owner、Companion、Viewer 三欄的測試。唯讀連結欄於 T33，Morning Check 於 T36；Incident Mode 於 T38（Owner、Companion 可進入，Viewer 與非成員被拒：`24_incident_mode.test.sql`、E2E `apps/web/e2e/incident.spec.ts`）；記錄活動完成與產生 Actual Timeline 於 T39（Owner、Companion 可記錄與產生，Viewer 被拒：`25_actual_timeline.test.sql`） | 部分 |
| SH-03 | T12、T32 | `08_api_keys.test.sql`：job 只解密發起人本人的 key（C-05）；T32：加入行程不取得任何 key 的使用權，AI 動作仍由發起人的 key 執行；T31 的排程 job 只在 Owner 開啟時使用 Owner 的 key（`20_reverify.test.sql`） | 已驗收 |
| SH-04 | T07、T09、T10A、T34 | T07：`packages/core/src/states.test.ts`；T09：`supabase/tests/05_apply_change.test.sql`（同一 base version 的第二個提案批准時失效）；T10A：`supabase/tests/06_restore_version.test.sql`（base version 不符時復原失敗、復原前的提案批准時失效）；T34：`apps/web/e2e/proposals.spec.ts` 兩個瀏覽器同時批准基於同一版本的兩個提案，只有一個套用、另一個顯示失效（連續執行 4 次結果一致）；真機 R6 TBD | 部分 |
| SH-05 | T34、T35 | `packages/offline/src/offline.test.ts`（佇列轉為待批准提案並保留排入時的 base version、依序送出、網路失敗保留其餘）；`apps/web/lib/server/offline-sync-core.test.ts`（同步端點只建立待批准提案、權限、格式）；E2E `apps/web/e2e/today.spec.ts`（離線修改排入佇列，恢復網路後成為待批准提案，批准時依 T34 檢查版本）；真機 R3 TBD | 部分 |
| SH-06 | T09、T34 | T09：`supabase/tests/05_apply_change.test.sql`（批准、否決、失效通知成員，未讀可依成員查詢，通知表經 Realtime 推送）、`packages/db/src/change-writer.test.ts`；T31：首頁顯示本人的未讀通知與 At Risk 項目、可標為已讀（`apps/web/e2e/reverify.spec.ts`），再核實的 At Risk 提案記錄提出者並通知所有成員（`supabase/tests/20_reverify.test.sql`）；T34：瀏覽器以 Realtime 訂閱本人的通知，另一位成員批准後不需重新整理即更新畫面；Change Log 顯示提出者與批准者（E2E `apps/web/e2e/proposals.spec.ts`）；真機 R6 TBD | 部分 |
| SH-07 | T17、T32 | T17：移除成員時刪除其在該行程的敏感欄位與 Vault secret（`10_sensitive_fields.test.sql`）；撤銷存取權與記憶合併於 T32、T41；T32：移除或退出後看不到行程、刪除該行程的行程記憶與通知、保留個人記憶（`21_members.test.sql`、E2E `apps/web/e2e/members.spec.ts`）；記憶合併以成員名單決定，移除後即不再合併（T41 補合併流程） | 部分 |
| SH-08 | T17、T33 | T17：「提供給 Viewer 與唯讀連結」開關與 Viewer 查詢結果（pgTAP、E2E）；T33：唯讀連結只回傳開啟該開關的欄位（pgTAP、E2E）；唯讀頁面不載入 AI、外部資料來源、背景 job、service role，沒有 Server Action（`apps/web/lib/server/readonly-boundary.test.ts`），E2E 確認頁面沒有表單與按鈕、沒有對外請求 | 已驗收 |

## 第 7 節 日後新增功能

| 規則 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| F-01 | T06、T11、X | T06：行程項目的預估費用、實際費用、付款人欄位（schema 與 migration）；T11：`ExpenseLedger` 介面與 feature flag `expense_ledger`（`docs/verification/T11.md`）；X（決策 0010）：記帳、匯率、預算比較、分帳結算（`packages/core/src/expenses.test.ts`、`supabase/tests/28_expenses.test.sql`、`apps/web/lib/server/expenses-core.test.ts`、E2E `apps/web/e2e/expenses.spec.ts`，`docs/verification/X-expenses.md`）；真機 X-R1、X-R2 TBD | 部分 |
| F-02 | T11 | `Exporter` 介面（`packages/core/src/ports.ts`）與 feature flag `calendar_export` | 已驗收 |
| F-03 | T11 | `Notifier`（站內）、`LocationEvent`、`LocationSource` 介面與 feature flag `push_notifications`、`location_reminders` | 已驗收 |
| F-04 | T11 | `Importer` 介面，`ImportedBooking.constraintClass` 固定為 `hard_constraint`；feature flag `booking_import` | 已驗收 |
| F-05 | T11、X | `supabase/tests/07_feature_flags.test.sql`（預設關閉、只讀；X 的 migration 開啟 `expense_ledger`，其他仍關閉）；`isFeatureEnabled` 與 `SupabaseFeatureFlagReader` 測試 | 已驗收 |

## 第 9.3 節 AI 評估場景

runner 與判定器：T15（`evals/`）。CI 以錄製回應驗證判定器；第 9.1 節的合格條件是以真 AI 連續執行 5 次全部通過。

| 場景 | 場景檔 | 錄製回應 | 真 AI 5 次 | 狀態 |
|---|---|---|---|---|
| E1 | 前段：`evals/morning/E1.json`（錄製的預報，確定性規則）；後段：`evals/incident/E1.json`（確定性規則；未經批准不寫入另以 `24_incident_mode.test.sql` 與 E2E 驗證） | 不需要（不呼叫 AI；`docs/verification/evals/2026-11-26-E1-morning.md`、`2026-11-26-E1-incident.md` PASS） | 不適用 | 已驗收 |
| E2 | `evals/incident/E2.json`（確定性規則） | 不需要（不呼叫 AI；`docs/verification/evals/2026-11-26-E2-incident.md` PASS） | 不適用 | 已驗收 |
| E3 | `evals/feasibility/E3.json`（確定性規則） | 不需要（不呼叫 AI；`docs/verification/evals/2026-11-24-E3.md` PASS） | 不適用 | 已驗收 |
| E4 | `evals/crosscheck/E4.json`（確定性規則） | 不需要（不呼叫 AI；`docs/verification/evals/2026-11-24-E4.md` PASS） | 不適用 | 已驗收 |
| E5 | `evals/baseline/E5.json`（確定性規則） | 不需要（不呼叫 AI；`evals/src/baseline.test.ts` PASS） | 不適用 | 已驗收 |
| E6 | Live Planner：`evals/scenarios/E6.json`；Incident Mode：`evals/incident/E6.json`（確定性規則） | PASS（`docs/verification/evals/2026-11-23-E6.md`）；Incident Mode 不需要（`2026-11-26-E6-incident.md` PASS） | Live Planner TBD | 部分 |
| E7 | 待建立 | 無 | TBD | 未驗收 |
| E8 | `evals/incident/E8.json`（確定性規則） | 不需要（不呼叫 AI；`docs/verification/evals/2026-11-26-E8-incident.md` PASS） | 不適用 | 已驗收 |
| E9 | `evals/zoning/E9.json` | PASS（`docs/verification/evals/2026-11-24-E9.md`） | TBD | 部分 |
| E10（決策 0010 I） | `evals/import/E10.json` | PASS（`docs/verification/evals/2026-11-28-E10.md`） | TBD | 部分 |

## 決策 0010 基本旅遊功能

| 項目 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| E 手動新增（使用者新增、使用者確認） | E＋S | `supabase/tests/28_item_editing.test.sql`；`packages/core/src/states.test.ts`（可排入草案）；E2E `apps/web/e2e/item-edit.spec.ts` | 已驗收 |
| E AI 核實不改寫使用者確認 | E＋S | pgTAP：check constraint `itinerary_items_user_confirmed`（23514）；鎖定後移回候選清單維持使用者確認 | 已驗收 |
| E 修改、刪除、排序、移動、移回候選清單 | E＋S | `packages/core/src/item-edit.test.ts`；`apps/web/lib/server/item-edit-core.test.ts`；pgTAP；E2E（刪除先確認、44px 按鈕） | 已驗收 |
| E 鎖定前直接寫入（Owner、Companion） | E＋S | pgTAP：Viewer、非成員、直接寫入資料表、已批准日期、已鎖定行程都被拒 | 已驗收 |
| E 鎖定後成為提案（add、update、remove、schedule） | E＋S | `packages/core/src/versions.test.ts`、`item-edit.test.ts`；pgTAP 批准新增、修改、刪除提案；E2E 鎖定後送出提案 | 已驗收 |
| E 每次修改後以 checkDay 提示、不阻擋 | E＋S | `item-edit-core.test.ts`（直接寫入後回傳提醒）；`apps/web/lib/server/day-draft.ts` 手動排程以 `checkDay` 檢查 | 已驗收 |
| S 搜尋加入（Vault key、白名單 fetch） | E＋S | `packages/data-sources/src/google-maps.contract.test.ts`（searchPlaces）；`apps/web/lib/server/places-core.test.ts`；E2E（合成回應） | 已驗收 |
| S 只保存 place_id（D28） | E＋S | E2E：保存後名稱為輸入的搜尋字、地址為空、place_id 為選定的地點 | 已驗收 |
| S 沒有 Maps key 只手動新增 | E＋S | `places-core.test.ts`；E2E 顯示到設定輸入 key 的提示 | 已驗收 |
| 真實 Places 回應 | E＋S | 以使用者本人 key 在設定頁實測 | TBD |
| B 預訂（六種類型、時間與時區、地點、預約碼、備註、關聯項目） | B | `supabase/tests/29_bookings_lists.test.sql`；`packages/schemas/src/bookings.test.ts`；`apps/web/lib/server/bookings-core.test.ts`；E2E `apps/web/e2e/bookings.spec.ts` | 已驗收 |
| B 權限（Owner、Companion 可寫，Viewer 唯讀，非成員看不到） | B | pgTAP 29；E2E Viewer 與非成員 | 已驗收 |
| B 預約碼不送 AI、不出現在唯讀連結 | B | pgTAP 29（anon、service_role、`atps_readonly_reader` 沒有權限；`readonly_trip` 不含預約碼）；`tooling/booking-ai-boundary.test.ts`；`packages/security/src/payload.test.ts`；`apps/web/lib/server/readonly-boundary.test.ts`；E2E 唯讀連結頁面不含預約碼 | 已驗收 |
| B 當天的預訂是固定活動（Hard Constraint） | B | `packages/core/src/bookings.test.ts`（`withBookings`、草案不重疊、`checkDay` 預約）；`morning-check.test.ts`；`apps/web/lib/server/morning-check-core.test.ts`、`incident-core.test.ts`；E2E「行程」「現在」顯示預訂 | 已驗收 |
| B 清單（打包、待辦、指定成員、勾選、離線可讀） | B | pgTAP 29；`packages/offline/src/offline.test.ts`；E2E 清單與當日包 | 已驗收 |
| B 真機：離線時在 iPhone 開啟當日包查看預約碼與清單 | B | `docs/verification/B-bookings.md` B-R1 | TBD |
| I 貼上文字匯入（以本人的 AI 設定與 key，資料區塊） | I | `packages/ai/src/roles.test.ts`（`importSpec`）；`apps/web/lib/server/import-core.test.ts`；E2E `apps/web/e2e/import.spec.ts`（錄製回應） | 已驗收 |
| I 全名、電話、電子郵件不送 AI（S-07） | I | `packages/security/src/import-payload.test.ts`；`import-core.test.ts`（送出的 request 不含個資與 key）；評估場景 E10 | 已驗收 |
| I 輸出經 schema 與輸出檢查，只是預覽（S-01） | I | `packages/schemas/src/import.test.ts`；`packages/core/src/import.test.ts`；回歸測試 `packages/ai/src/injection/import-injection.test.ts`（6 筆） | 已驗收 |
| I 逐項修改、取消勾選、確認後以本人 session 寫入（預訂、使用者新增的地點；鎖定後為提案） | I | `import-core.test.ts`；E2E 規劃中直接寫入、鎖定後送出提案 | 已驗收 |
| I 沒有 key、沒有辨識到、無法辨識、速率限制 | I | `import-core.test.ts`；E2E | 已驗收 |
| I 真機：真實確認信與 iPhone 貼上 | I | `docs/verification/I-import.md` I-R1、I-R2；真 AI 5 次 I-R3 | TBD |

## 沒有負責 Task 的規則

無。C-11 於 2026-11-22 分配至 T03；S-08 的安全標頭分配至 T01，Markdown sanitize 與連結限制分配至 T24。

## 決策 0011 完整的行程編輯

| 項目 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| 鎖定後 Owner 直接套用（Change Log、通知、SH-04），Companion 成為提案 | EDIT-full | `packages/core/src/full-edit.test.ts`（`editMode`）；`apps/web/lib/server/item-edit-core.test.ts`；pgTAP `supabase/tests/30_full_editing.test.sql`（Companion 42501、版本、通知、失效、D07、日期範圍）；E2E `apps/web/e2e/full-edit.spec.ts` | 已驗收 |
| 清單內編輯模式（拖曳把手、鍵盤、44px 上下移、刪除先確認、開始與結束時間、插入） | EDIT-full | E2E `full-edit.spec.ts`（鍵盤與按鈕排序、刪除確認文字、插入、按鈕尺寸） | 已驗收 |
| 「完成」一個批次：草案日一個交易、Owner 一筆 Change Log、Companion 一個提案 | EDIT-full | pgTAP（`edit_trip_items` 整批拒絕時不寫入）；`item-edit-core.test.ts`（`submitBatch`）；E2E 版本與提案筆數 | 已驗收 |
| 自動順延（停留加交通、withBuffer、固定活動不動、不要順延、排不下） | EDIT-full | `full-edit.test.ts`（`shiftDay`、`reorderDesired`、`legGapMinutes`）；E2E 順延預覽與不要順延時重疊不送出 | 已驗收 |
| 複製與整天交換 | EDIT-full | `item-edit-core.test.ts`；`full-edit.test.ts`（`swapDaySlots`）；pgTAP 整天交換；E2E 整天交換 | 已驗收 |
| 兩站之間的交通（成員輸入、估算、未設定；D28） | EDIT-full | pgTAP（Companion 可寫、Viewer 與非成員不可）；`apps/web/lib/server/trip-edit-core.test.ts`；E2E 設定交通後用於順延 | 已驗收 |
| 行程設定（只限 Owner、日期同步基線、移除日期先確認、鎖定後新增已批准的空白日） | EDIT-full | pgTAP；`trip-edit-core.test.ts`（`checkBaseline` 新矛盾不送出）；`full-edit.test.ts`（`tripDateChange`）；E2E | 已驗收 |
| 390px 版面（日期與時間輸入欄、移動按鈕、移回候選清單背景） | EDIT-full | E2E `full-edit.spec.ts` 的不超出畫面與不重疊檢查（390、1280） | 已驗收 |
| 真機：iPhone 上拖曳、時間輸入與版面 | EDIT-full | `docs/verification/EDIT-full.md` EDIT-R1–R3 | TBD |

## 決策 0012 A 行程設定檔往返

| 項目 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| 匯出整個行程（固定 id、規則與給 AI 的說明、不含預約碼與個資） | 0012-A | `packages/core/src/trip-file.test.ts`；`apps/web/lib/trip-file-text.test.ts`；E2E `apps/web/e2e/trip-file.spec.ts` | 已驗收 |
| 匯入驗證（版本 1 schema、未知欄位、大小、YAML 錨點與標籤、Google Maps 網域、行號錯誤、文字只當資料） | 0012-A | `packages/schemas/src/trip-file.test.ts`；`trip-file-text.test.ts`；`apps/web/lib/server/trip-file-core.test.ts`；E2E | 已驗收 |
| 差異（新增、修改、刪除，可取消、刪除明確勾選；未修改的檔案差異為空） | 0012-A | `trip-file.test.ts`；`trip-file-core.test.ts`；E2E | 已驗收 |
| 套用一個交易（既有寫入路徑；Owner 直接套用、Companion 提案；版本已變更不套用） | 0012-A | pgTAP `supabase/tests/31_trip_file.test.sql`；`trip-file-core.test.ts`；E2E | 已驗收 |
| AI 填寫標示（filled_by、source_url、checked_at；D28 只存連結與 place_id）與 14 天提醒 | 0012-A | pgTAP；`trip-file.test.ts`（`staleAiFilled`）；E2E 項目頁標籤 | 已驗收 |
| 真機：交給對話 AI 修改後匯入、檔案選擇器 | 0012-A | `docs/verification/0012-A.md` A-R1、A-R2 | TBD |

## 決策 0012 B App 內的編輯順序

| 項目 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| 快速加入（一行一個 Google Maps 連結或名稱；D28；filled_by user；錯誤指出行號） | 0012-B | `packages/core/src/arrange.test.ts`；`apps/web/lib/server/quick-add-core.test.ts`；E2E `apps/web/e2e/ai-first-order.spec.ts` | 已驗收 |
| 交給 AI 補資料（設定檔；有 key 時 App 內的匯入） | 0012-B | E2E | 已驗收 |
| 出發時間重排（停留＋交通＋withBuffer、固定活動與預訂不移動、checkDay 只提示；Owner 套用、Companion 提案） | 0012-B | `apps/web/lib/server/arrange-core.test.ts`；`trip-file.test.ts`（`dayPlacements`）；E2E | 已驗收 |
| 依地區排序（地區文字或 T27 分區，不呼叫 Google） | 0012-B | `arrange.test.ts`；`arrange-core.test.ts`；E2E | 已驗收 |
| 真機：分享 Google Maps 連結、時間選擇器 | 0012-B | `docs/verification/0012-B.md` AF-R1、AF-R2 | TBD |

## 決策 0013 A 匯入的身分與再訪

| 項目 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| 地點有永久 id；改名、改連結、停留或日期不變 | 0013-A | `packages/core/src/trip-file.test.ts`（改名的地點） | 已驗收 |
| 沒有 id 的地點依 place_id、連結、地址、30 日內座標與名稱比對；只有名稱相同時為可能重複，使用者選更新或新增 | 0013-A | `packages/core/src/place-match.test.ts`；`trip-file.test.ts`；`apps/web/lib/server/trip-file-core.test.ts`；E2E `apps/web/e2e/import-identity.spec.ts` | 已驗收 |
| 同一份檔案重複匯入沒有差異（地點、再訪、預訂、清單、清單項目） | 0013-A | `trip-file.test.ts`（模擬寫回後再匯入）；E2E | 已驗收 |
| 地點與造訪分開：同一個地點排在不同天；同一天再訪要有 note；再訪的移動與刪除 | 0013-A | `trip-file.test.ts`；pgTAP `supabase/tests/32_place_visits.test.sql`；E2E | 已驗收 |
| `visit_of` 只能指向同一行程的地點、不可修改；地點欄位同步到每一次造訪 | 0013-A | pgTAP `32_place_visits.test.sql` | 已驗收 |
| 失敗的匯入不留下部分資料；同一個確認送出兩次不重複新增 | 0013-A | pgTAP `32_place_visits.test.sql`、`31_trip_file.test.sql` | 已驗收 |
| 預訂（類型＋開始＋標題）、清單（類型＋標題）、清單項目（文字）的比對 | 0013-A | `trip-file.test.ts` | 已驗收 |

## 決策 0013 B 航班日的排程

| 項目 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| 每個航班起飛前 120 分鐘報到，可在每筆航班預訂修改 | 0013-B | `packages/core/src/bookings.test.ts`；`apps/web/lib/server/bookings-core.test.ts`；pgTAP `supabase/tests/33_flight_buffer.test.sql`；E2E `apps/web/e2e/flight-day.spec.ts` | 已驗收 |
| 離開的航班之後不排地點，排不下的列出（FLIGHT_BUFFER）；行程中的航班降落後繼續排 | 0013-B | `packages/core/src/trip-file.test.ts`；E2E | 已驗收 |
| 固定活動前後留下交通與緩衝，與 checkDay、草案、Incident、Morning Check 一致 | 0013-B | `trip-file.test.ts`；`bookings.test.ts`（`planFeasibleDays`）；`apps/web/lib/server/arrange-core.test.ts` | 已驗收 |

## 決策 0013 C–F 驗證報告、匯出排程、修訂號、優先順序與 AI 規則

| 項目 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| 結構化的驗證報告（YAML、代碼、App 計算的數字、建議做法）與「複製給 AI」 | 0013-C | `packages/core/src/trip-file-report.test.ts`；`apps/web/lib/server/trip-file-core.test.ts`；E2E `apps/web/e2e/validation-report.spec.ts` | 已驗收 |
| 唯讀的 schedule（匯出、匯入時忽略） | 0013-C | `trip-file-report.test.ts`；`apps/web/lib/trip-file-text.test.ts` | 已驗收 |
| 修訂號（trigger 加一、較舊的檔案警告、刪除再確認） | 0013-C | pgTAP `supabase/tests/34_revision_priority.test.sql`；`trip-file-core.test.ts`；E2E | 已驗收 |
| 優先順序與最短停留、排不下時的刪減順序 | 0013-C | `trip-file-report.test.ts`；pgTAP | 已驗收 |
| 檔案開頭第 16–23 條、格式說明與複製指令同步 | 0013-C | `trip-file-text.test.ts`；E2E | 已驗收 |

## 決策 0013 補記：五日行程 YAML 匯入測試報告的 P0 修正

| 項目 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| 差異預覽與確認用同一份勾選計算（每日時間、排不下的問題）；改變勾選時重算（T16、T20） | 0013-P0 | `packages/core/src/trip-file-p0.test.ts`；`apps/web/lib/server/trip-file-core.test.ts`；E2E `apps/web/e2e/import-p0.spec.ts` | 已驗收 |
| 資料庫中已有的重複地點與清單：標為重複、預設勾選刪除、參照改指向保留的那一筆；未修改的匯出沒有差異（T05、T07） | 0013-P0 | `trip-file-p0.test.ts`；`trip-file-core.test.ts`；E2E | 已驗收 |
| 檔案屬於另一個行程時只報 OTHER_TRIP，列出兩個行程的名稱、id、日期與修訂號（T02、T03） | 0013-P0 | `trip-file-p0.test.ts`；`trip-file-core.test.ts`；E2E | 已驗收 |
| 航班預訂關聯機場：機場造訪接報到不加交通與緩衝；沒有機場造訪時以到機場的交通計算；沒有關聯時預設 45 分鐘（T09–T12）；checkDay 同一規則 | 0013-P0 | `trip-file-p0.test.ts`；`packages/core/src/bookings.test.ts`；E2E | 已驗收 |
| 同一地點的兩次造訪之間沒有交通資料時不加預設交通（T18） | 0013-P0 | `trip-file-p0.test.ts` | 已驗收 |
| schedule 的計算修訂號與交通來源；第 9 條數字欄位含 travel_minutes | 0013-P0 | `trip-file-p0.test.ts`；`trip-file-report.test.ts`；`apps/web/lib/trip-file-text.ts` | 已驗收 |

## 決策 0014 遠端 MCP（M1）

pgTAP 的列在 M1 實作時尚未在本機執行（開發容器沒有 Docker），執行 `supabase db reset` 與 `supabase test db` 通過後改為已驗收。

| 項目 | 負責 Task | 對應測試或項目 | 狀態 |
|---|---|---|---|
| MCP 路徑不解密 Vault 的 API key、不對外 fetch，也不使用 service role（唯一例外：經 `mcp_scrub_values` 讀取敏感欄位值以移除個資）：載入器只接受以 OAuth token 建立的 client（`mcp-loaders.ts`） | 0014-M1 | `apps/web/lib/server/mcp-tools/server.test.ts`（工具只經注入的載入器）；`tooling/booking-ai-boundary.test.ts`（AI 入口不讀取預訂） | 已驗收 |
| MCP 輸出移除成員全名、電話、電子郵件（S-07）：OAuth token 呼叫不了 `list_trip_sensitive_fields`，已知值改由 service_role 的 `mcp_scrub_values` 取得（含未分享的值，只用於移除、不回傳）；`get_trip`、`export_trip_file`、`check_day`、`list_proposals` 的文字都移除；取不到已知值時 fail closed，App 行為不變 | 0014-M1 | `apps/web/lib/server/trip-file-state.test.ts`；`apps/web/lib/server/scrub-core.test.ts`；`apps/web/lib/server/mcp-loaders.test.ts`；`apps/web/lib/server/mcp-tools/server.test.ts`；pgTAP `supabase/tests/35_mcp_scrub_values.test.sql` | 部分（pgTAP 未執行） |
| OAuth token 的 `aud` 必須含 `atps-mcp`；`authenticated`、端點網址與缺 `aud` 都回 401；一般登入的 token 不能呼叫 MCP | 0014-M1 | `apps/web/lib/server/mcp-auth.test.ts` | 已驗收 |
| Custom Access Token Hook 只對有 `client_id` 的 token 把 `aud` 改為 `atps-mcp`，其餘 claims 不變；函式只授權 `supabase_auth_admin` | 0014-M1 | pgTAP `supabase/tests/35_mcp_audience_hook.test.sql` | 部分 |
| OAuth token（JWT 有 `client_id`）讀不到、寫不進預訂、記帳資料、記憶與敏感欄位（`AS RESTRICTIVE` policy） | 0014-M1 | pgTAP `supabase/tests/35_mcp_oauth_restrictions.test.sql` | 部分 |
| OAuth token 呼叫 `save_sensitive_field`、`set_sensitive_sharing`、`list_trip_sensitive_fields`、`trip_memories`、`save_expense`、`create_post_trip_memory_proposals`、`decide_memory_proposal` 以 42501 拒絕；同一位使用者的一般 session 不受影響；行程、項目、清單與編輯函式對 OAuth token 仍開放 | 0014-M1 | pgTAP `supabase/tests/35_mcp_oauth_restrictions.test.sql` | 部分 |
| 讀取工具 `get_trip`、`export_trip_file`（只限 Owner、Companion）、`check_day`、`list_proposals` 只讀取、以本人 token 查詢；錯誤回短訊息；輸出不含備註、地址、預約碼、全名、電話、電子郵件 | 0014-M1 | `apps/web/lib/server/mcp-tools/server.test.ts` | 已驗收 |
| 設定頁「已連接的 agent」列出本人的授權並可撤銷（`danger`＋`window.confirm`）；撤銷前檢查登入、速率限制與 clientId 格式 | 0014-M1 | `apps/web/lib/server/agents-core.test.ts`；`tooling/ui-buttons.test.ts`；E2E `ux-logic.spec.ts`（更多頁連結） | 已驗收 |
