# 行程編輯 App 的頁面流程與使用評論

| 項目 | 內容 |
|---|---|
| 目的 | 參考目前常用的行程編輯 App，為本 App 每一頁畫出流程圖、說明每個流程的好處，並以網路上的使用評論整理優化方向 |
| 參考對象 | Wanderlog、TripIt、Funliday、Tripsy |
| 日期 | 2026-12-01 |
| 對照版本 | main `f9b69f2`（PR #62 之後） |

圖例：實線框是本 App 已有的步驟；虛線框是參考 App 有、本 App 還沒有的步驟。

## 1. 參考 App 的核心做法

| App | 核心做法 | 主要頁面 |
|---|---|---|
| Wanderlog | 每日行程與地圖放在一起；地點可拖曳排序，顯示地點間的時間與距離；路線最佳化（付費版） | 行程分頁（每天一段）、地圖、預算、清單 |
| TripIt | 轉寄確認信或同步信箱，自動整理成一份總行程；手動時以「新增計畫」選類型再填資料 | 行程清單、時間軸、計畫詳情（Actions：修改、移動、複製、刪除） |
| Funliday | 搜尋景點插入行程，拖拉排序後自動計算交通時間；可選交通方式；共同編輯、記帳分帳、打包清單 | 行程表、景點搜尋、記帳、清單 |
| Tripsy | 時間軸與地圖；可拖曳排序；文件與花費（付費版）；匯出 CSV | 時間軸、地圖、文件、花費 |

## 2. 每一頁的流程

### 2.1 首頁與建立行程

```mermaid
flowchart TD
  A["開啟 App"] --> B{"有進行中的行程？"}
  B -- 有 --> C["最上方的行程卡顯示下一站"]
  C --> D["點進行程的「現在」"]
  B -- 沒有 --> E["行程清單"]
  E --> F["新行程：名稱、目的地"]
  F --> G["填寫旅行基線：日期、航班、住宿、固定活動"]
  G --> H["每天的日程出現"]
  F -.-> I["只填目的地與日期就產生空白日程"]
  I -.-> H
  classDef missing stroke-dasharray: 5 5
  class I missing
```

| 流程 | 好處 | 參考 |
|---|---|---|
| 進行中的行程放最上並顯示下一站 | 旅行當天打開就看到要去哪裡，不用先找行程 | 本 App 做法 |
| 建立時只要目的地與日期 | 第一分鐘就能開始加地點，降低放棄率 | Wanderlog、TripIt 都是先建立行程再補細節 |
| 旅行基線（本 App） | 先把航班、住宿、固定活動訂好，之後的排程與檢查才有依據 | 本 App 獨有 |

### 2.2 現在（旅行當天）

```mermaid
flowchart TD
  A["打開「現在」"] --> B["下一站：時間、最遲離開、交通"]
  B --> C{"接下來"}
  C -- 出發 --> D["開始導航（Google Maps）"]
  C -- 晚到、休館、下雨 --> E["出狀況"]
  E --> E1["選原因"] --> E2["最多三個替代方案"] --> E3["批准後更新行程"]
  C -- 看全天 --> F["今天時間軸"]
  A --> G["Morning Check 摘要"]
  A --> H["沒有網路時讀當日包"]
```

| 流程 | 好處 | 參考 |
|---|---|---|
| 一個畫面只看下一站 | 走路或搭車時單手一眼看完，不用捲動 | TripIt 的時間軸與提醒 |
| 出狀況三步 | 臨時變動時不用重排整天，只算到下一個固定活動 | 本 App 獨有（參考 App 只有通知，沒有替代方案） |
| 離線當日包 | 地鐵、國外漫遊沒有網路也能看行程 | Wanderlog、Funliday 都支援離線瀏覽 |

### 2.3 行程（每日清單）

```mermaid
flowchart TD
  A["行程分頁"] --> B["選日期"]
  B --> C["當天清單：時間、地點、地點間交通"]
  C --> D["點地點：詳情"]
  C --> E["編輯：進入編輯模式"]
  C --> F["新增地點"]
  C --> K["預訂、匯入"]
  C -.-> G["地圖：當天路線與距離"]
  G -.-> H["路線最佳化"]
  classDef missing stroke-dasharray: 5 5
  class G,H missing
```

| 流程 | 好處 | 參考 |
|---|---|---|
| 以日期切換、每項一行 | 一天的安排一眼看完，切換日期不用捲動 | Wanderlog 行程分頁每天一段 |
| 地點之間顯示交通 | 規劃時就知道一天排不排得下 | Wanderlog、Funliday 都顯示地點間的時間 |
| 地圖與路線（尚未有） | 看出路線有沒有繞路，同區域的地點排在一起 | Wanderlog 地圖可依日期篩選並連線；路線最佳化為付費功能 |

### 2.4 編輯模式

```mermaid
flowchart TD
  A["按「編輯」"] --> B["拖曳排序或上移下移"]
  A --> C["改開始與結束時間"]
  A --> D["兩列之間插入地點"]
  A --> E["刪除（確認）"]
  B --> F["後面自動順延"]
  C --> F
  D --> F
  F --> F1{"不要順延？"}
  F1 -- 勾選 --> G["只改這一項"]
  F1 -- 不勾 --> H["預覽順延結果"]
  G --> I{"和固定活動、預訂衝突？"}
  H --> I
  I -- 有 --> J["標示衝突，不阻擋"]
  I -- 沒有 --> K["完成：一次儲存"]
  J --> K
  K --> L{"角色"}
  L -- Owner --> M["直接生效，記入 Change Log 並通知成員"]
  L -- Companion --> N["成為待批准提案"]
```

| 流程 | 好處 | 參考 |
|---|---|---|
| 清單內直接拖曳與改時間 | 不用逐一點進地點，改順序是最常見的動作 | Wanderlog、Funliday、Tripsy 都以拖曳排序 |
| 自動順延，可選不順延 | 改一項時後面跟著調整；不想全部變動時可以關掉 | Funliday 自動計算時間；使用者曾要求能關閉自動換算 |
| 完成時一次儲存 | 一次改很多項只產生一筆紀錄與一則通知 | TripIt 以 Actions 集中修改 |
| Owner 直接生效、同行者變提案 | 自己的修改不受打擾，同行者的修改不會悄悄改掉行程 | 本 App 獨有；Funliday 早期被抱怨同行者只能看不能改 |

### 2.5 新增地點

```mermaid
flowchart TD
  A["新增地點"] --> B{"有 Google Maps key？"}
  B -- 有 --> C["搜尋名稱"]
  C --> D["選擇搜尋結果"]
  B -- 沒有 --> E["手動輸入名稱、類型"]
  C -- 找不到 --> E
  D --> F["選日期與開始時間，或留在候選清單"]
  E --> F
  F --> G{"行程已鎖定？"}
  G -- 否，或你是 Owner --> H["加入行程"]
  G -- 是，你是 Companion --> I["成為提案"]
```

| 流程 | 好處 | 參考 |
|---|---|---|
| 先搜尋再插入 | 名稱與位置正確，減少打字 | Funliday、Wanderlog 都以搜尋加入 |
| 找不到時手動輸入 | 小店或還沒上地圖的地點也能加入 | TripIt 手動新增計畫 |
| 可先放候選清單 | 還沒決定哪天去的地點不必先排時間 | Wanderlog 的地點清單 |

### 2.6 預訂與匯入

```mermaid
flowchart TD
  A["預訂"] --> B["新增：選類型（航班、住宿、餐廳、票券、交通）"]
  B --> C["時間、地點、預約碼"]
  C --> D["自動出現在當天行程，作為固定活動"]
  A --> E["點預訂：修改或刪除"]
  P["匯入：貼上確認信或行程文字"] --> Q["AI 整理成預覽"]
  Q --> R["逐項勾選、修改後確認"]
  R --> D
  S["轉寄確認信到專屬信箱"] -.-> Q
  T["同步信箱"] -.-> Q
  classDef missing stroke-dasharray: 5 5
  class S,T missing
```

| 流程 | 好處 | 參考 |
|---|---|---|
| 依類型新增 | 欄位只問該類型需要的資料 | TripIt「新增計畫」先選類型 |
| 預訂自動成為固定活動 | 排程與出狀況時不會把已付款的時段排掉 | 本 App 獨有 |
| 貼上後預覽再確認 | AI 認錯時在寫入前就能修正 | TripIt 評論常抱怨自動辨識抓錯資料 |
| 轉寄或同步信箱（尚未有） | 訂完票不用打開 App 就整理好，評論認為是最快的方式 | TripIt、Wanderlog |

### 2.7 提案與共同編輯

```mermaid
flowchart TD
  A["同行者修改"] --> B{"行程已鎖定？"}
  B -- 否 --> C["直接生效"]
  B -- 是 --> D["成為提案"]
  D --> E["提案分頁顯示數量"]
  E --> F["提案詳情：影響哪幾天"]
  F --> G{"Owner 或 Companion 決定"}
  G -- 批准 --> H["套用並記入 Change Log"]
  G -- 否決 --> I["行程不變"]
```

| 流程 | 好處 | 參考 |
|---|---|---|
| 鎖定前大家直接改 | 規劃期的協作和 Wanderlog 的即時共同編輯一樣順 | Wanderlog、Funliday 共同編輯 |
| 鎖定後變提案 | 旅行中不會有人改掉已訂好的安排而其他人不知道 | 本 App 獨有 |
| 詳情顯示影響範圍 | 批准前知道會動到哪幾天 | 本 App 獨有 |

### 2.8 記帳與分帳

```mermaid
flowchart TD
  A["記帳總覽：總額、預算剩餘、每人餘額"] --> B["新增花費"]
  B --> C["金額、幣別、付款人"]
  C --> D["分攤：平均或自訂金額"]
  D --> A
  A --> E["結算：誰付給誰（最少筆數）"]
  E --> F["標記已付款"]
  A -.-> G["匯出 CSV"]
  classDef missing stroke-dasharray: 5 5
  class G missing
```

| 流程 | 好處 | 參考 |
|---|---|---|
| 總覽先看預算剩餘與每人餘額 | 旅行中隨時知道還能花多少、誰欠誰 | Wanderlog 預算、Funliday 記帳 |
| 最少筆數結算 | 回國後轉帳次數最少 | Wanderlog 分帳；Funliday 待收付款 |
| 匯出（尚未有） | 公司報帳或自己整理 | Tripsy 可匯出 CSV |

### 2.9 清單

```mermaid
flowchart LR
  A["清單"] --> B["新增清單：打包或待辦"]
  B --> C["新增項目，可指定成員"]
  C --> D["勾選完成"]
  D --> E["離線可讀"]
  B -.-> F["依目的地與季節建議項目"]
  classDef missing stroke-dasharray: 5 5
  class F missing
```

| 流程 | 好處 | 參考 |
|---|---|---|
| 指定成員 | 共用物品不會重複帶或都沒帶 | Wanderlog 清單 |
| 離線可讀 | 出發前在機場也能核對 | Funliday 離線瀏覽 |
| 建議項目（尚未有） | 不用從零開始列 | Funliday 依地區與季節的打包清單 |

### 2.10 更多：設定與分享

```mermaid
flowchart TD
  A["更多"] --> B["行程設定：名稱、目的地、日期、加減天"]
  A --> C["成員：邀請連結、角色"]
  A --> D["唯讀連結：不用登入即可看"]
  A --> E["基線、候選、記憶、Actual Timeline"]
  A -.-> F["匯出 PDF 或列印"]
  A -.-> G["複製整個行程"]
  classDef missing stroke-dasharray: 5 5
  class F,G missing
```

| 流程 | 好處 | 參考 |
|---|---|---|
| 行程設定集中一處 | 改日期時一起處理加減天與基線 | TripIt「Edit Trip Info」 |
| 唯讀連結 | 家人不用註冊也能看行程 | TripIt 評論抱怨分享只能用電子郵件 |
| 匯出 PDF、複製行程（尚未有） | 列印帶在身上；同一個目的地再去時不用重做 | Tripsy 使用者抱怨不能匯出 PDF；Tripsy 可複製行程 |

## 3. 使用評論

| App | 好評 | 負評 | 來源可信度 |
|---|---|---|---|
| Wanderlog | 規劃直覺、航班住宿與行程在同一處；地圖可依日期篩選 | 彈出建議太多讓畫面雜亂；手機版功能少於電腦版、同步錯誤；付費功能多 | Product Hunt 與 Trustpilot 的個別評論；部分整理文章為 AI 產生，只作參考 |
| TripIt | 轉寄確認信或同步信箱最快整理行程；即時航班提醒 | 介面老舊；2025 年有重複預訂與行程混亂的錯誤；分享弱，常要用電子郵件；亞洲支援較差 | G2、TrustRadius、Going 評測；2025 年樣本少 |
| Funliday | 搜尋加入、拖拉排序、自動算交通；免費；台灣使用者多 | 網頁版加入後手機同步出現重複景點、刪除鍵不好找；早期同行者只能看不能改；改順序時所有時間都被改，希望能關閉 | App Store 評論與 Mobile01、PTT（多為 2016 至 2018 年） |
| Tripsy | 時間軸與地圖整合；可拖曳排序；可匯出 CSV | 地圖搜尋有時找不到店；介面部分元素不直覺；不能匯出 PDF；文件與花費要付費 | TapSmart 評測與 App Store 評論 |
| 多人旅行研究 | 資訊分散在多個 App、成員偏好難整合、付款麻煩、通常一人包辦 | | 大學課程與 UX 個案研究，訪談 8 至 11 人，樣本小 |

## 4. 優化總結

### 4.1 評論中的問題，本 App 已處理的

| 評論中的問題 | 本 App 的做法 |
|---|---|
| 改順序時所有時間都被改（Funliday） | 編輯模式有「不要順延」，順延前先預覽 |
| 畫面雜亂、說明與建議太多（Wanderlog） | 每個畫面一件事、不用捲動；畫面不放說明文字 |
| 同行者只能看不能改（Funliday 早期） | Companion 可修改；鎖定後成為提案，由 Owner 批准 |
| 分享要用電子郵件（TripIt） | 唯讀連結，不用登入 |
| 自動辨識抓錯資料（TripIt） | 匯入先預覽，逐項確認後才寫入 |
| 手機與電腦功能不一致（Wanderlog） | 同一套頁面，手機底部分頁、電腦左側欄 |
| 付款與分帳麻煩（多人旅行研究） | 記帳、分攤與最少筆數結算 |

### 4.2 建議優化

| 優先 | 項目 | 原因 | 參考 |
|---|---|---|---|
| 1 | 行程分頁加地圖：當天地點與路線、地點間距離 | 四個參考 App 中三個有行程地圖；本 App 只有文字的交通時間，看不出繞路。Google Maps 內容只即時顯示（D28） | Wanderlog、Funliday、Tripsy |
| 2 | 防止重複項目：同一天同名地點或同一預約碼重複時提示 | Funliday 與 TripIt 都被抱怨同步或匯入後出現重複項目 | Funliday App Store 評論、TripIt G2 評論 |
| 3 | 匯出 PDF 或列印版行程 | Tripsy 使用者明確抱怨缺少；紙本在沒電或沒網路時可用 | Tripsy App Store 評論 |
| 4 | 建立行程時只要目的地與日期，基線可稍後補 | 參考 App 都能立即開始加地點；本 App 要先填基線才有每日日程 | Wanderlog、TripIt |
| 5 | 地點詳情的操作集中成一組：修改、移到別天、複製、刪除 | 刪除與移動的位置要好找（Funliday 評論） | TripIt Actions 選單 |
| 6 | 轉寄確認信自動匯入 | 評論認為是整理行程最快的方式；需要收信服務與防濫用設計，工作量大 | TripIt、Wanderlog |
| 7 | 打包清單依目的地與季節建議項目、記帳匯出 CSV | 減少從零開始的輸入 | Funliday、Tripsy |

第 1 項（地圖）在決策 0010 時列為「本次不做」，要做需要先由使用者決定。

## 來源

- [Wanderlog App Store](https://apps.apple.com/us/app/wanderlog/id1476732439)
- [iMore：Wanderlog 使用教學](https://www.imore.com/apps/travel-apps/wanderlog-iphone-travel-app-trip-planning)
- [Wanderlog Product Hunt 評論](https://www.producthunt.com/products/wanderlog/reviews)
- [Wanderlog Trustpilot 評論](https://www.trustpilot.com/review/wanderlog.com)
- [Wanderlog vs TripIt（Wanderlog 官方部落格）](https://wanderlog.com/blog/2024/11/26/wanderlog-vs-tripit)
- [TripIt：在網站新增計畫](https://help.tripit.com/en/support/solutions/articles/103000063431-add-a-new-trip-on-the-tripit-website)
- [TripIt：在網站修改行程](https://help.tripit.com/en/support/solutions/articles/103000063279-edit-trip-itinerary-on-our-website)
- [TripIt G2 評論](https://www.g2.com/products/tripit/reviews)
- [Going：TripIt 評測](https://www.going.com/guides/tripit-review)
- [Pilot：TripIt 評測](https://www.pilotplans.com/blog/review-of-tripit)
- [Funliday 常見問題](https://www.funliday.com/faq)
- [Funliday iOS 教學](https://www.funliday.com/posts/?p=23600)
- [Funliday App Store](https://apps.apple.com/hk/app/funliday-%E6%97%85%E9%81%8A%E8%A6%8F%E5%8A%83/id905768387)
- [Mobile01：Funliday 討論串](https://www.mobile01.com/topicdetail.php?f=627&t=4074279&p=26)
- [PTT：Funliday 旅遊規劃與共同編輯](https://www.ptt.cc/bbs/iOS/M.1493389095.A.BA6.html)
- [數位時代：自助旅行 App 比較](https://www.bnext.com.tw/article/42874/top-9-travler-app)
- [Tripsy App Store](https://apps.apple.com/app/id1429967544)
- [TapSmart：Tripsy 評測](https://www.tapsmart.com/apps/review-tripsy/?amp=1)
- [Hasko：Group Trip Planning Hub 碩士論文](https://projekter.aau.dk/projekter/files/794038349/Master_Thesis_Janos_Dominik_Hasko.pdf)
- [Stanford CS147：Instagator HMW 整理](https://hci.stanford.edu/courses/cs147/2015/au/projects/behavior/instagator/documents/HMWPOVWriteup.pdf)
