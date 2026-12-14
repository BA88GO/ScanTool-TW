# ScanTool-TW 開發規格與定位紀錄（DEV_SPEC）

> 本專案基於開源專案 [CNCKitchen/ScanRuler](https://github.com/CNCKitchen/ScanRuler) 改製，採 **GNU AGPL-3.0-only** 授權（詳見根目錄 `LICENSE`）。

## 紅線與維護原則
- **嚴禁讀取、搜尋或修改 `src/core/` 以及任何 Worker 相關檔案**，保持底層幾何運算與 MCP 核心不變。
- 介面翻譯採內嵌語言包 `public/zh-tw.js` 於執行時期替換（`Alt+Shift+L` 切換中英文），避免直接大規模重寫上游字串。

---

## 階段一異動檔案清單

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `public/zh-tw.js` | 新增 | 由根目錄 `scanruler-zh-tw-v3.user.js` 複製並移除 `// ==UserScript==` 至 `// ==/UserScript==` 標頭，保留完整詞表與 DOM 替換邏輯（原檔已刪除）。 |
| `index.html` | 修改 | 網頁 `<title>` 與 `<meta name="description">` 替換為 `ScanTool-TW`；加入 `<script src="/zh-tw.js" defer></script>` 自動套用繁體中文。 |
| `src/ui/TopBar.tsx` | 修改 | 頂部導覽列品牌名稱、網頁動態標題（`APP_TITLE` / `document.title`）替換為 `ScanTool-TW`（簡約無襯線字體、無 Emoji），移除原 ScanRuler SVG Logo 與 CNC Kitchen 字樣。 |
| `src/ui/StatusStrip.tsx` | 修改 | 頁尾狀態列改為顯示「關於 · 基於 CNCKitchen/ScanRuler 改製 (GNU AGPL-3.0-only)」，移除 CNC Kitchen 官網連結並改指向上游開源儲存庫。 |
| `src/ui/Imprint.tsx` | 修改 | 關於／授權視窗改為 `ScanTool-TW` 資訊，清楚註明「基於開源專案 CNCKitchen/ScanRuler 改製，採 GNU AGPL-3.0-only 授權」，並保留原版權聲明與第三方軟體授權區塊。 |
| `DEV_SPEC.md` | 新增 | 本專案紀錄文件，供後續階段快速定位 UI 元件與分頁設定。 |

---

## 階段二異動檔案清單

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/plugins/api.ts` | 修改 | 更新 `WorkspaceTab.order` 規範：負值排在核心分頁之前，非負值排在核心分頁之後（保持外掛邊界，不硬編碼外掛名稱）。 |
| `plugins/mesh-tools/plugin.ts` | 修改 | 將 `mesh` 工作區的 `order` 由 `20` 調整為 `-10`，使「網格工具（Mesh Tools）」位於頂部工作區分頁最左側第一個位置。 |
| `src/state/prefsStore.ts` | 修改 | 新增 `noviceMode` 狀態與 `setNoviceMode` 動作（預設 `true` 為新手模式），持久化存入 `localStorage` 鍵 `scantool.novicemode`。 |
| `src/ui/TopBar.tsx` | 修改 | 調整 `workspaceTabs(noviceMode)` 排序邏輯（負值外掛分頁 → 核心分頁 → 非負值外掛分頁），於新手模式隱藏 `thickness` 分頁；右側新增「新手模式 / 完整模式」切換按鈕（`data-test="ui-mode-toggle"`），切換回新手模式時若停留在壁厚分析則自動退回 `elements` 分頁（保留原有壁厚狀態）。 |
| `src/ui/Panel.tsx` | 修改 | 讀取 `usePrefs().noviceMode`，於新手模式隱藏 `<ToleranceSection />`（GD&T 公差區塊），不刪除原始程式碼與狀態。 |
| `src/styles.css` | 修改 | 新增 `.top button.mode-toggle` 與 `.mode-dot` 樣式（延續 Werkbank 工業風與亮／暗色主題變數，無 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊階段二異動紀錄，並記錄下一階段精靈面板串接「降面、自動對齊、剖面、匯出」之指令與前端入口位置。 |

---

## 階段三異動檔案清單

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/ui/NoviceWizard.tsx` | 新增 | 新手模式左側可收合「四步引導精靈」面板（展開／收合狀態存於 `scantool.wizardopen`），簡約工業風、無 Emoji；透過 `runCommand` 與現有 Store／Handler 串接步驟 1（面數監測、>30 萬面高亮提示與一鍵降面至約 25 萬面並套用至全工作區）、步驟 2（一鍵 `align.auto` 與點選底面種子平面重新對齊）、步驟 3（陰影外輪廓含預留間隙輸入框、可調高度水平剖面含高度輸入／鎖定按鈕、一鍵呼叫 `reverse.feature.add` Fit all chains 淨化線條）與步驟 4（匯出擺正後 STL、匯出 1:1 輪廓 DXF）。 |
| `src/App.tsx` | 修改 | 於新手模式且非點對點分割拾取狀態下，在 `.mid` 最左側掛載 `<NoviceWizard />`；新增 `wizardPickBase` 底面點選模式，攔截 3D 視口單次點擊後呼叫現有 `client.fit('plane', ...)` 擬合種子平面並透過 `runCommand('align.datum', { primary: { plane }, primaryAxis: 'z-' })` 重新對齊，同時顯示視口提示條。 |
| `src/styles.css` | 修改 | 新增 `.wizard`、`.wizard-rail`、`.wstep`、`.wizard-alert`、`.wizard-pickbox`、`.wizard-slicebox` 等精靈面板工業風樣式，完整相容亮／暗色主題變數。 |
| `DEV_SPEC.md` | 修改 | 補齊階段三異動檔案清單。 |

---

## 階段四異動檔案清單（介面清理、品牌獨立化與漏字補齊）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/ui/brandLinks.ts` | 新增 | 集中管理本改版 GitHub 倉庫網址（`REPO_GITHUB_URL`）、上游原版倉庫網址（`UPSTREAM_GITHUB_URL`）與「支持上游作者／支持本繁中版維護」預留常數（`UPSTREAM_SUPPORT_URL`、`MAINTAINER_SUPPORT_URL`），方便日後一處修改。 |
| `src/ui/SupportCard.tsx` | 修改 | 停用原版左下角自動顯示的打賞卡片（`SupportCard`）與匯出後自動跳出的打賞彈窗（`SupportAsk`），避免遮擋左下角操作區。 |
| `src/ui/Imprint.tsx` | 修改 | 頁尾「關於」視窗補齊本機運算聲明、上游與本改版原始碼連結，並新增低調的「贊助與支持」區塊（引用 `brandLinks.ts` 常數，無 Emoji）。 |
| `src/ui/TopBar.tsx` | 修改 | 右上角 GitHub 圖示改連結至 `REPO_GITHUB_URL`；移除頂部導覽列上的「新手模式／完整模式」顯眼按鈕，預設維持精靈介面。 |
| `src/ui/SettingsModal.tsx` | 修改 | 移除原版 `Support` 卡片開關區塊，並於設定彈窗最下方新增「介面模式 → 切換至原版進階檢測介面」開關（`data-test="ui-mode-toggle"`）。 |
| `public/zh-tw.js` | 修改 | 補齊 v0.11.3 畫面中央漏翻英文說明句之繁體中文翻譯。 |
| `DEV_SPEC.md` | 修改 | 補齊階段四異動檔案清單與外部連結常數定位。 |

---

## 階段五異動檔案清單（步驟 3 與步驟 4 核心升級：多剖面堆疊、2D 剖面細修畫布與多圖層 DXF 匯出）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/wizard/sectionGeometry.ts` | 新增 | 純前端 2D 幾何模型與演算法模組（不修改 `src/core/` 或 Worker）：從現有 `Section` 萃取世界 XY 對齊 2D 線段、開放端點空間聚類偵測、自動橋接小缺口、孤立短碎線清理、Douglas-Peucker 折線簡化＋代數圓／圓弧歸整、並查集共角點角度正交吸附（< 2°）、以及標準 DXF 圖層命名（`Z_5_0mm`、`Z_22_0mm`、`SHADOW_OUTLINE`）。 |
| `src/wizard/wizardSectionStore.ts` | 新增 | 獨立前端 Zustand Store（`useWizardSections`），保存每個剖面於 2D 畫布細修後的 2D 幾何結果（以 `sourceCutKey` 檢核底層切面是否變動）、多圖層 DXF 匯出勾選狀態與目前開啟編輯之剖面 ID。 |
| `src/wizard/dxfWriter.ts` | 新增 | 純前端標準 ASCII DXF (R12 / `AC1009`) 多圖層產生器：輸出 `$INSUNITS = 4`（mm）、`$MEASUREMENT = 1`、`$EXTMIN` / `$EXTMAX`、`LAYER` 圖層表（自動去重並配對高對比 ACI 色彩）與 `POLYLINE`（閉合帶 `70=1`）／`LINE`／`ARC`／`CIRCLE` 圖元，座標系統一對齊世界 XY 平面（`Z=0`），可直接匯入 Shapr3D、Fusion 360、SolidWorks 與 LightBurn。 |
| `src/wizard/SectionEditorModal.tsx` | 新增 | 獨立全畫面 85% 大小深色工業風 2D Canvas 剖面細修編輯器（無 Emoji），支援高 DPI 渲染、游標中心滾輪縮放、右鍵／中鍵／空白鍵拖曳平移、4 大新手工具（框選／點選／雙擊整鏈刪除＋清除孤立碎線、開放端點高亮手動補線＋自動橋接小缺口、Douglas-Peucker 簡化與圓弧歸整滑桿、角度正交吸附），以及 `Ctrl+Z` 多步復原與「套用修改」。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 步驟 3 升級為「多剖面管理清單」：保留 Shadow section（含預留間隙），新增對應模型 Z 軸上下界的 Z 高度滑桿與數值輸入框（即時 3D 預覽切面）、`＋ 新增此高度剖面` 連續堆疊建立、已建立剖面清單（勾選、名稱、線段數、DXF 圖層名、已細修標記、顯示／隱藏、細修、刪除），並透過 Portal 掛載 `SectionEditorModal`；步驟 4 新增「匯出多圖層 1:1 DXF（合併所有已勾選剖面）」主按鈕，呼叫 `buildMultiLayerDxf` 與 `saveBuilt` 輸出。 |
| `src/App.tsx` | 修改 | 計算目前載入掃描網格之世界 Z 軸上下界 `scanZBounds`（隨模型載入、降面、縮放與擺正自動更新），並傳入 `<NoviceWizard>`（含 `onDeleteSection`）。 |
| `src/styles.css` | 修改 | 新增步驟 3 Z 軸滑桿、多剖面管理清單與 `SectionEditorModal` 深色簡約工業風樣式（無 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊階段五異動檔案清單與多剖面 2D 細修／多圖層 DXF 資料流說明。 |

### 階段五資料流說明
1. **3D 預覽與多層剖面建立**：`App.tsx` 讀取 `sceneRef.current.scanGeometry().boundingBox` 算出 `scanZBounds` 傳給 `NoviceWizard`；拖曳 Z 滑桿或輸入高度時透過既有 `useStore` 的 `startSection / setSectionDraftRef('z') / setSectionDraftOffset(z)` 觸發既有 Worker 即時顯示 3D 切面預覽；點擊「＋ 新增此高度剖面」或「抓最大外輪廓」時直接確認草稿或呼叫既有 `runCommand('section.cut', ...)` 寫入 `useStore.sections`。
2. **2D 細修畫布資料流**：點擊清單「細修」→ `resolveSection2D(sec, editedById)` 讀取既有細修結果或即時透過 `extractSection2D(sec)` 將水平剖面／陰影輪廓轉為世界 XY 座標 2D 圖元（`LineEntity2D | ArcEntity2D | CircleEntity2D`）→ 於 `SectionEditorModal` 執行刪除／補線／簡化／正交並維護本地 Undo 堆疊 → 點擊「套用修改」存回 `useWizardSections.editedById[sec.id]`。
3. **單一多圖層 DXF 匯出資料流**：步驟 4 篩選清單中所有已勾選剖面 → 逐層以 `resolveSection2D` 取得最新（含細修）2D 幾何並以 `buildDxfLayerName` 產生圖層名（`Z_5_0mm`、`Z_22_0mm`、`SHADOW_OUTLINE`）→ 交由 `buildMultiLayerDxf` 組裝單一標準 ASCII DXF → 呼叫既有 `saveBuilt` 觸發瀏覽器下載。

---

## 階段六異動檔案清單（模組 2 智慧歸整完整化 ＋ 雙階段「進階後處理」模式整合）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/wizard/smartSnap.ts` | 新增 | 獨立純前端 2D 智慧歸整與誤差分析演算法（不讀取或修改 `src/core/` 或 Worker）：<br>1. 掃描封閉類圓形迴路與既有圓，以均勻弧長取樣＋Kåsa／Gauss-Newton 幾何最小平方法擬合圓心與直徑；內建 M3～M12 過孔與標準銷孔表（3.0–13.5 mm），±0.25 mm 內建議歸整並轉為精準 `CircleEntity2D`（DXF 輸出為 `CIRCLE`）。<br>2. 計算孔心距並偵測 `0.5 / 1.0 mm` 整數倍（±0.15 mm）提供質心不漂移之阻尼微調對齊；以同徑三點共圓共識偵測 3 孔以上圓周陣列 BCD（半徑誤差 < 0.25 mm）。<br>3. 建立原始未簡化剖面 2D 空間網格，雙向計算每段實體之最近 2D 距離，分類為綠（< 0.05 mm）／黃（0.05–0.15 mm）／紅（> 0.15 mm）。 |
| `src/wizard/SectionEditorModal.tsx` | 修改 | 升級為三欄式深色工業風介面（左側 4 修線工具｜中央 2D 畫布｜右側「智慧歸整」面板）：<br>- 頂部新增「顯示擬合誤差」（預設開啟）與「孔距 / BCD 標註」開關；畫布右下角顯示紅黃綠擬合誤差圖例與比例統計。<br>- 畫布即時繪製孔位編號十字、整數化孔距虛線尺寸標籤與 BCD 虛線分度圓（`BCD Øxx.x mm × N 孔`）。<br>- 右側面板列出公制標準孔偵測清單（單孔勾選＋「一鍵歸整所有標準孔」）、整數化孔距對齊清單（單組微調＋「一鍵微調對齊所有孔距」）與 BCD 陣列清單，游標停駐清單項目時同步高亮畫布對應特徵。 |
| `src/ui/TopBar.tsx` | 修改 | 於頂部導覽列品牌右側新增雙態分節切換鈕（`.stage-switch`，`data-test="stage-mode-switch"`）：**「前處理精靈」**（預設，`noviceMode: true`）與**「進階後處理」**（`noviceMode: false`）。處於「前處理精靈」時隱藏 6 個原版工作區分頁與原版側邊欄；切換至「進階後處理」時恢復全部 6 個分頁（網格工具、3D 測量、表面偏差、壁厚分析、2D 測量、逆向工程）與原版側邊欄，並完整保留當前載入與擺正之掃描模型狀態。 |
| `src/ui/SettingsModal.tsx` | 修改 | 移除先前藏於設定彈窗最下方的「介面模式 → 切換至原版進階檢測介面」開關，統一改由頂部導覽列雙態開關切換。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 於步驟 4「打包匯出」最下方新增精簡區塊「需要進階後處理？」，提供 3 顆快捷按鈕直接切換至「進階後處理」並開啟對應分頁：`網格修復工具`（`mesh`）、`3D 幾何量測`（`elements`）、`表面偏差比對`（`deviation`），全程遵守外掛邊界。 |
| `src/styles.css` | 修改 | 新增頂部雙態模式開關（`.stage-switch`）、步驟 4 進階後處理快捷區塊（`.wizard-postproc*`）、畫布擬合誤差圖例（`.sec-ed-dev-legend*`）與右側智慧歸整面板（`.sec-ed-smart*`）深色工業風樣式（零 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊階段六異動檔案清單與雙階段模式切換說明。 |

### 雙階段模式切換狀態對照
- **持久化狀態**：沿用 `usePrefs` 的 `noviceMode`（`localStorage` 鍵 `scantool.novicemode`，預設 `true`）。
  - `noviceMode === true`（**前處理精靈**）：僅顯示左側 `NoviceWizard` 與 3D 視口，隱藏頂部 6 個工作區分頁與原版側邊欄；切回此模式時自動將 `useShell.workspace` 切回 `'elements'` 確保 3D 畫布正常顯示。
  - `noviceMode === false`（**進階後處理**）：隱藏左側精靈欄，顯示全部 6 個原版工作區分頁與對應側邊欄；因 3D 視口與 `useStore`／`SceneSync` 全程保持掛載，切換過程 100% 保留已載入、降面、擺正與剖面狀態。

---

## 階段七異動檔案清單（多層 DXF 真實 3D Z 高度修正 ＋ IGES 3D 空間剖面匯出器）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/wizard/dxfWriter.ts` | 修改 | `DxfLayerInput` 新增 `z?: number`（世界座標 Z 高度，單位毫米）；寫入幾何實體時保留真實 3D 高度：`LINE` 寫入群組碼 `30` / `31`、`CIRCLE` 與 `ARC` 寫入群組碼 `30`、連續折線改輸出 `LWPOLYLINE` 並寫入高程群組碼 `38`，同時更新 `$EXTMIN` / `$EXTMAX` 之 Z 範圍。 |
| `src/wizard/igesWriter.ts` | 新增 | 純前端標準 ASCII IGES 5.3（`.igs`）3D 線框匯出器（嚴格 80 字元定寬行、單位 `MM` / Units Flag `2`），解決 Shapr3D 強制將 DXF 壓平至 Z=0 的問題；直線輸出 Entity `110`（Line）含真實 3D 起訖點 `(x1, y1, z, x2, y2, z)`，圓與圓弧輸出 Entity `100`（Circular Arc，固定逆時針 CCW）並將真實 Z 高度填入 `ZT` 參數。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 步驟 4 多圖層 DXF 匯出補傳各剖面真實 Z 高度（`sectionZHeight(sec) ?? 0`）；新增 `handleExportMultiLayerIges` 與「匯出 3D 空間剖面（IGES / 適用 Shapr3D）」按鈕。 |
| `DEV_SPEC.md` | 修改 | 補齊階段七異動檔案清單。 |

---

## 階段八異動檔案清單（步驟 2 姿態翻轉與角度微調 ＋ 步驟 3 三軸多向剖面 ＋ IGES/DXF 三軸匯出）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/App.tsx` | 修改 | 將 `scanZBounds` 擴充為三軸包圍盒 `scanBounds`（`{ x, y, z }`），並將原版手動旋轉入口 `handleApplyManual` 傳入 `<NoviceWizard>`。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 1. 步驟 2 新增可收合「姿態翻轉與角度微調」區塊：快速翻正（`X +90°`、`Y +90°`、`Z +90°`）與精細微調（`Rx`/`Ry`/`Rz` 切換、`-5°/-1°/-0.5°/+0.5°/+1°/+5°` 快捷步進、自訂 `0.1°` 輸入與「套用旋轉」），統一透過 `manualRigid([0,0,0], [rx,ry,rz])` 呼叫原版 `onApplyManual`（`session.alignment.applyManual`），完整同步 3D 視口、Worker 與 `Ctrl+Z` Undo。<br>2. 步驟 3 頂部新增三態切片軸向選擇器（`Z 軸（水平切）`、`X 軸（左右切）`、`Y 軸（前後切）`），切換時自動更新包圍盒滑桿上下限、3D 預覽切面與 Shadow section 法向量，建立之剖面名稱依軸向顯示（如 `Z = 12.5 mm`、`X = 0.0 mm`、`Y = -18.0 mm`）。 |
| `src/wizard/sectionGeometry.ts` | 修改 | 新增 `SectionAxis`（`'X' | 'Y' | 'Z'`）與 `sectionAxisInfo(sec)`；`Section2DData` 記錄 `axis` 與 `offset`；`extractSection2D` 依軸向映射局部 2D `(u, v)`：`Z -> (x, y)`、`X -> (y, z)`、`Y -> (x, z)`；`buildDxfLayerName` 輸出含軸向與位置之圖層名（如 `X_0_0mm`、`Y_-18_0mm`、`Z_12_5mm`、`SHADOW_X_OUTLINE`）。 |
| `src/wizard/SectionEditorModal.tsx` | 修改 | 標題改為顯示軸向與所屬平面（如 `細修剖面：X = 0.0 mm (YZ 平面)`），套用細修時保留 `axis` 與 `offset`。 |
| `src/wizard/igesWriter.ts` | 修改 | 支援三軸 3D 映射（`Z: (u,v,offset)`、`X: (offset,u,v)`、`Y: (u,offset,v)`）；Entity 110 直接寫入 3D 起訖點；非 Z 軸若含圓／圓弧（Entity 100），自動產生對應右手系 **IGES Entity 124（Transformation Matrix）**（`X`：`R=[[0,0,1],[1,0,0],[0,1,0]], T=[offset,0,0]`；`Y`：`R=[[1,0,0],[0,0,-1],[0,1,0]], T=[0,offset,0]`）並於 DE 第 7 欄指向該矩陣，確保匯入 Shapr3D 時圓弧正確位於 YZ / XZ 平面。 |
| `src/wizard/dxfWriter.ts` | 修改 | `DxfLayerInput` 新增 `axis` 與 `offset` 欄位，支援三軸圖層命名與 2D 輪廓輸出。 |
| `src/styles.css` | 修改 | 新增步驟 2 角度微調區塊與步驟 3 三軸切換器之深色簡約工業風樣式（零 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊階段八異動紀錄、旋轉指令串接與三軸剖面座標映射規則。 |

---

## 階段九異動檔案清單（專屬雙主題視覺重塑：預設明調工業風 Light ＋ 一鍵切換精工暗色 Dark）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/state/prefsStore.ts` | 修改 | 沿用原生 `scanruler.uitheme` 鍵值與 `html[data-theme]` 機制，將未設定過主題時的初次開啟預設值由 `system` 改為 `light`（明調工業風）；手動切換後持久化保存並與設定視窗同步。 |
| `public/theme.js` | 修改 | 同步調整首次繪製前防閃爍腳本：僅於 `scanruler.uitheme === 'dark'` 或明確選擇 `'system'` 且系統為深色時套用 `data-theme="dark"`，預設以淺色主題啟動。 |
| `index.html` | 修改 | 更新首次繪製前底色為 `#F4F5F7`（淺色）與 `#1A1C20`（深色）。 |
| `src/ui/TopBar.tsx` | 修改 | 於頂部導覽列右側（設定按鈕旁）新增一鍵主題切換按鈕（`data-test="theme-toggle"`，`淺色` / `深色`，極簡線條圖示、無 Emoji）。 |
| `src/viewer/viewThemes.ts` | 修改 | 同步 3D 視口底色常數：`STAGE_LIGHT = 0xdce0e6`（配合淺色冷灰漸層背景）、`STAGE_DARK = 0x141619`。 |
| `src/styles.css` | 修改 | **統一工業風雙主題色票變數檔**（`:root` 與 `:root[data-theme='dark']`）：定義 `--brand-accent: #EA580C`（一鍵換色入口）、淺色明調工業風（`#F4F5F7` / `#FFFFFF` / `#E2E8F0` / `#18181B` / `#64748B`、3D 視口漸層 `linear-gradient(180deg, #E8EBEF 0%, #CFD5DC 100%)`）與深色精工雙層暗色（`#1A1C20` / `#23262C` / `#32363E` / `#E4E4E7` / `#9CA3AF` / `#141619`），並涵蓋精靈面板按鈕與 `SectionEditorModal` 動態雙主題樣式。 |
| `src/wizard/SectionEditorModal.tsx` | 修改 | 讀取 `usePrefs((s) => s.dark)` 即時切換 2D 畫布與誤差色標：淺色模式採 `#FAFAFA` 底色、`#E5E7EB` 格線、`#CBD5E1` 座標軸與深墨水誤差色標（`#059669` / `#D97706` / `#DC2626` / 開放端點 `#EA580C`）；深色模式採 `#12151A` 底色、`#272B33` 格線與高亮誤差色標（`#10B981` / `#F59E0B` / `#EF4444` / 開放端點 `#FB923C`）。 |
| `DEV_SPEC.md` | 修改 | 補齊階段九雙主題異動紀錄與主題變數檔位置（`src/styles.css` `:root` / `:root[data-theme='dark']`）。 |

---

## 階段十異動檔案清單（Shapr3D 風格雙主題視覺與滿版 3D 畫布＋懸浮圓角卡片架構）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/styles.css` | 修改 | 1. **Shapr3D 雙主題色票變數**（`:root` 淺色預設與 `:root[data-theme='dark']` 深色）：<br>   - 淺色：`--topbar-bg: #FFFFFF`、`--topbar-border: #E5E7EB`、`--floating-bg: rgba(255, 255, 255, 0.92)`、`--floating-border: rgba(0, 0, 0, 0.06)`、`--floating-shadow: 0 4px 16px rgba(0, 0, 0, 0.08)`、`--stage: #F2F3F5`、`--stage-grid: #E2E4E8`、`--ink: #18181B`、`--dim: #6B7280`、`--shapr-blue: #1E6BFF`、`--shapr-cta: #6366F1`（白字）。<br>   - 深色：`--topbar-bg: #232427`、`--topbar-border: #323438`、`--floating-bg: rgba(42, 43, 46, 0.92)`、`--floating-border: rgba(255, 255, 255, 0.08)`、`--floating-shadow: 0 6px 20px rgba(0, 0, 0, 0.45)`、`--stage: #1B1C1E`、`--stage-grid: #2A2C30`、`--ink: #F3F4F6`、`--dim: #9CA3AF`、`--shapr-blue: #2E7BFF`、`--shapr-cta: #B4B7FF`（深炭黑字 `#18181B`）。<br>2. **滿版 3D 畫布＋懸浮圓角卡片佈局**：`.mid` 設為 `position: relative`，`.wizard` 改為 `position: absolute; top: 12px; left: 12px; bottom: 12px; width: 288px; border-radius: 12px; backdrop-filter: blur(12px);`；收合膠囊列 `.wizard-rail` 為寬 `44px` 圓角懸浮條，並透過 `.mid:has(.wizard) .stagecorner` 自動避讓左下角 ViewBar。<br>3. **極簡 42px 頂部導覽列**（`.top`、`height: 42px`、`.top-center`、`.stage-switch`、`.shapr-cta-btn`）與 **14px 圓角懸浮卡片風 `SectionEditorModal`**（`.sec-ed-modal`）。 |
| `src/ui/TopBar.tsx` | 修改 | 重塑為 42px 極簡三區頂部列：左側放置工具名稱、專案檔名與復原／重做；中間放置「前處理精靈 / 進階後處理」分節切換（進階模式下緊鄰 6 個工作區分頁）；右側放置專案按鈕、「淺色 / 深色」切換鈕、設定按鈕與採用 `--shapr-cta` 紫藍重點色之「匯出／關於」CTA 按鈕（無 Emoji）。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 收合狀態改為左上角寬 `44px` 垂直懸浮圓角圖示膠囊列（列出 1～4 步驟按鈕，無 Emoji），點擊任一步驟自動展開懸浮卡片並平滑捲動至對應步驟；並監聽 `scantool:wizard-jump` 事件以回應頂部「匯出」CTA 按鈕跳轉至步驟 4。 |
| `src/viewer/viewThemes.ts` | 修改 | 同步更新 3D 清屏底色與網格線色常數：`STAGE_LIGHT = 0xf2f3f5`、`STAGE_GRID_LIGHT = 0xe2e4e8`、`STAGE_DARK = 0x1b1c1e`、`STAGE_GRID_DARK = 0x2a2c30`，並於 `ViewTheme` 補上 `stageGrid` 欄位供渲染層同步切換。 |
| `src/viewer/FlatScene.ts` | 修改 | 同步 2D/圖紙網格線色跟隨 `theme.stageGrid`（淺色 `#E2E4E8`、深色 `#2A2C30`）。 |
| `index.html` | 修改 | 更新首次繪製前防閃爍底色為 `#F2F3F5`（淺色）與 `#1B1C1E`（深色）。 |
| `src/wizard/SectionEditorModal.tsx` | 修改 | 同步更新 `CANVAS_PALETTE` 為 Shapr3D 雙主題畫布色票：淺色（底 `#F7F8FA`、格線 `#E5E7EB`、線條 `#1E6BFF`、深墨水誤差色標 `#059669` / `#D97706` / `#DC2626` / 開放端點 `#EA580C`）；深色（底 `#18191B`、格線 `#2A2C30`、線條 `#2E7BFF`、高對比亮調誤差色標 `#10B981` / `#F59E0B` / `#EF4444` / 開放端點 `#FB923C`）。 |
| `DEV_SPEC.md` | 修改 | 補齊階段十 Shapr3D 風格雙主題變數與懸浮面板檔案位置紀錄。 |

### Shapr3D 風格主題變數與懸浮面板定位速查
- **主題變數定義檔**：`src/styles.css`（`:root` 淺色預設與 `:root[data-theme='dark']` 深色，關鍵變數：`--topbar-bg`、`--topbar-border`、`--floating-bg`、`--floating-border`、`--floating-shadow`、`--stage`、`--stage-grid`、`--shapr-blue`、`--shapr-cta`、`--shapr-cta-fg`、`--ed-canvas`）
- **3D 渲染底色與網格線常數**：`src/viewer/viewThemes.ts`（`STAGE_LIGHT` / `STAGE_DARK` / `STAGE_GRID_LIGHT` / `STAGE_GRID_DARK`）
- **主題狀態與持久化**：`src/state/prefsStore.ts`（`scanruler.uitheme`，初次預設 `'light'`）與 `public/theme.js`
- **懸浮前處理精靈面板與 44px 收合膠囊列**：`src/ui/NoviceWizard.tsx` ＋ `src/styles.css`（`.wizard` / `.wizard-rail` / `.wizard-rail-step`）
- **42px 極簡頂部導覽列**：`src/ui/TopBar.tsx` ＋ `src/styles.css`（`.top` / `.top-center` / `.stage-switch` / `.shapr-cta-btn`）
- **2D 剖面細修畫布（14px 圓角懸浮彈窗）**：`src/wizard/SectionEditorModal.tsx`（`CANVAS_PALETTE`）＋ `src/styles.css`（`.sec-ed-modal`）

---

## 階段十一異動檔案清單（批次 C：局部貼合曲面擷取器 — 模組 3）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/wizard/patchExtractor.ts` | 新增 | 純前端獨立水密實體生成與 Binary STL 匯出模組（零依賴 `src/core/`、Worker 與 DOM）：<br>1. 唯讀擷取已選取三角形子網格並套用模型 4×4 World Matrix，確保座標與步驟 2 擺正座標系 1:1 一致。<br>2. 執行空間頂點焊接（1e-4 mm）、退化／重複面過濾、邊連通分量篩選（保留大於 5 面之區域或最大連通區）、BFS 統一法線繞序與單點捏合頂點（pinch vertex）清理。<br>3. 執行 0～5 次 Taubin 體積保持拉普拉斯平滑（消除掃描顆粒且不收縮曲率）與裝配間隙法向外擴（預設 0.2 mm）。<br>4. 依生成方向建立底面頂點（「沿曲面平均法向」平底厚塊，保證最薄處 ≥ 加厚厚度且不穿透底面；或「沿各點法向」等厚曲面殼），複製所有三角形並反轉頂點順序作為背面，再針對每條開放邊界邊 `(a -> b)` 自動縫合兩個側壁三角形 `(b, a, a_bot)` 與 `(b, a_bot, b_bot)`，最後透過半邊成對檢核驗證 100% 封閉水密（Watertight Solid），並由 `buildBinaryStl` 輸出標準 Little-Endian Binary STL（單位 mm）。 |
| `src/wizard/patchStore.ts` | 新增 | 獨立前端 Zustand Store（`useWizardPatch`），管理步驟 3 模式切換（`slice` / `patch`）、筆刷工具（`off` / `paint` / `erase`）、筆刷半徑（預設 10 mm）、平滑強度（預設 2 次）、裝配間隙（預設 0.2 mm）、實體厚度（預設 6.0 mm）、生成方向、選區面數與 3D 實體預覽摘要，並提供圖層控制器橋接（`registerPatchController` / `getPatchController`）。 |
| `src/wizard/patchBrushLayer.ts` | 新增 | 實作 `SceneLayer`（`PatchBrushLayer`）之獨立 3D 筆刷與覆蓋層：透過 `host.pickScan` 與唯讀 BVH `shapecast`（含無 BVH 退回方案）於左鍵拖曳時即時增刪半徑內同向三角形，於 `partGroup` 上繪製 Shapr3D 幾何藍半透明高亮覆蓋網格與 3D 表面筆刷游標環，並於世界座標 `scene` 掛載半透明橘色水密實體預覽網格與邊線，全程零改動原始掃描檔。 |
| `src/wizard/PatchBrushSync.tsx` | 新增 | 掛載於 `App.tsx` 3D 視口旁，負責向 `SceneManager` 註冊／釋放 `PatchBrushLayer`，同步精靈模式與筆刷設定，並支援 `Esc` 鍵快速結束筆刷模式。 |
| `src/viewer/orthoNav.ts`、`src/viewer/sceneLayers.ts`、`src/viewer/SceneManager.ts` | 修改 | 為 `OrthoNavigator.setPaintMode` 與 `SceneLayerHost.claimDrag` 擴充向後相容之 `leftOnly` 旗標：開啟模組 3 筆刷時僅佔用滑鼠左鍵拖曳，完整保留滑鼠右鍵、中鍵、Shift+拖曳與滾輪之正常旋轉／平移／縮放操作。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 步驟 3 頂部新增「`2D 剖面切片` ｜ `3D 局部貼合塊`」分節模式切換；切換至 `3D 局部貼合塊` 時顯示筆刷開關（開啟塗抹選取／橡皮擦）、筆刷半徑滑桿、已選面數與清除選區、平滑強度滑桿（0～5）、裝配間隙與實體加厚厚度輸入、雙生成方向單選卡片，以及「預覽貼合實體」與「匯出貼合塊 STL（同座標系）」主按鈕（預設檔名 `[原檔名]_patch.stl`）。 |
| `src/App.tsx` | 修改 | 於 `<SceneSync />` 旁掛載 `<PatchBrushSync sceneRef={sceneRef} />`。 |
| `src/styles.css` | 修改 | 新增步驟 3 雙模式切換器（`.wizard-seg2`）與 3D 局部貼合塊控制卡片（`.wizard-patch*`）之 Shapr3D 懸浮卡片淺／深雙主題樣式（無 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊階段十一（批次 C）`patchExtractor.ts` 演算法與介面入口紀錄。 |

### 模組 3（局部貼合曲面擷取器）介面與演算法入口速查
- **水密實體幾何與 Binary STL 核心**：`src/wizard/patchExtractor.ts`（`extractWatertightPatch`、`buildBinaryStl`）
- **3D 筆刷互動與獨立覆蓋層**：`src/wizard/patchBrushLayer.ts`（`PatchBrushLayer`，透過 `src/wizard/PatchBrushSync.tsx` 掛載至 `SceneManager.addLayer`）
- **精靈面板入口與狀態**：`src/ui/NoviceWizard.tsx`（步驟 3 模式切換 `data-test="wizard-step3-mode"` 與 `data-test="wizard-patch-panel"`）＋ `src/wizard/patchStore.ts`（`useWizardPatch`）

---

## 階段十二異動檔案清單（步驟 2 升級：仿 Shapr3D 互動式 3D 旋轉控制器）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/wizard/rotateGizmoStore.ts` | 新增 | 獨立前端 Zustand Store（`useWizardRotate`），管理互動旋轉模式開關、吸附步進（`90° / 15° / 5° / 1° / 自由`，預設 `15°`）、懸停／選中軸向、當前角度、Shift 自由微調狀態、懸浮角度標籤 2D 投影座標與圖層控制器橋接（`registerRotateController` / `getRotateController`）。 |
| `src/wizard/RotateGizmoOverlay.tsx` | 新增 | 獨立 3D 旋轉控制圖層（`RotateGizmoLayer`，實作 `SceneLayer`、`order = 10`）與 Shapr3D 風格淺／深雙主題懸浮 UI（零 Emoji、不修改 `src/core/` 或 Worker）：<br>1. 掛載於世界座標 `host.scene`，錨定於進入模式時的掃描模型中心 `pivot = host.modelCenter()`，繪製紅 X（YZ 平面）／綠 Y（XZ 平面）／藍 Z（XY 平面）三軸 3D 圓環與切線雙向箭頭。<br>2. 左鍵拖曳時僅佔用左鍵（`claimDrag(true, true)`，保留右鍵旋轉視角與滾輪縮放），於鎖定旋轉平面繪製 Shapr3D 風格虛線圓形量角器、15°/90° 刻度、起訖參考線與半透明角度扇形，並依吸附步進或 `Shift` 自由微調（精準至 `0.01°`）即時更新 3D 預覽。<br>3. 畫布上方顯示吸附步進膠囊列與軸向提示；旋轉環旁投影跟隨高對比角度膠囊標籤（點擊原位切換輸入框，按 `Enter` 立即更新 3D 預覽）；畫布下方提供 `取消 (Esc)` 與 `已完成 (Enter)` 按鈕列。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 步驟 2 精簡為明確的「互動旋轉微調（3D 圓環）」切換按鈕，並保留極簡單列 `X 90°` / `Y 90°` / `Z 90°` 快捷翻面鈕；進入或切換至其他步驟工具（底面點選、自動擺正、切片、3D 貼合筆刷、進階後處理）時自動安全取消未套用的旋轉預覽。 |
| `src/App.tsx` | 修改 | 於 `.viewslot` 內 `<PatchBrushSync />` 旁掛載 `<RotateGizmoOverlay sceneRef={sceneRef} onApplyManual={handleApplyManual} />`。 |
| `src/styles.css` | 修改 | 新增步驟 2 旋轉模式按鈕（`.wizard-rot-trigger`）與 `RotateGizmoOverlay` 懸浮膠囊列、3D 投影角度標籤與原位輸入框之 Shapr3D 淺／深雙主題樣式（無 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊階段十二異動檔案清單，以及旋轉基準點對齊與預覽／寫入 100% 一致性邏輯紀錄。 |

### 步驟 2 互動式 3D 旋轉控制器：基準點對齊與寫入邏輯
1. **旋轉基準點與軸向定義**：
   - 原版 `manualRigid([tx, ty, tz], [rx, ry, rz])` 係以世界原點 `(0, 0, 0)` 為中心依右手定則旋轉（X → Y → Z）後再平移 `[tx, ty, tz]`。
   - 互動式 3D 旋轉控制器進入模式時鎖定模型世界中心 `pivot = host.modelCenter()` 作為圓環基準點，使零件於原地直覺旋轉而不飛離畫面；各軸平面採嚴格右手正交基底（`X: u=+Y, v=+Z`；`Y: u=+Z, v=+X`；`Z: u=+X, v=+Y`，皆滿足 `u × v = +axis`），確保滑鼠旋轉方向與角度正負號和 `manualRigid` 完全一致。
2. **多軸序列累積與 100% 預覽／寫入一致性**：
   - 單軸繞 `pivot` 旋轉 `deg` 度直接透過原版函式構造為單一 `Rigid`：`T(+pivot) ∘ manualRigid([0,0,0], [rx,ry,rz]) ∘ T(-pivot)`（以 `rigidCompose` 組合，零歐拉角萬向鎖風險）。
   - 同一次旋轉模式內切換至另一軸時，自動將前軸旋轉折疊進 `committedRigid`；目前預覽總變換為 `totalRigid = rigidCompose(activeStepRigid, committedRigid)`。
   - **即時 60fps 預覽**直接呼叫 `scene.setAlignPreview(rigidToColumnMajor(totalRigid))`（僅寫入 `partGroup` 矩陣，不呼叫 Worker）。
   - 按 **`取消 (Esc)`**：立即呼叫 `scene.setAlignPreview(null)` 還原預覽，不改動底層狀態。
   - 按 **`已完成 (Enter)`**：先呼叫 `scene.setAlignPreview(null)` 還原視覺預覽偏移，再將完全相同的 `totalRigid` 一次傳入原版 `onApplyManual(totalRigid)`（`session.alignment.applyManual`），同步寫入 Worker、網格頂點、BVH、量測元素與 `Ctrl+Z` Undo 歷史，確保視覺預覽與最終姿態 100% 吻合、不跳動且不反向。

---

## 階段十三異動檔案清單（批次 C 擴充：Shapr3D 專用 NURBS 貼合曲面匯出 — IGES Entity 128）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/wizard/patchExtractor.ts` | 修改 | 新增 `extractNurbsGridPatch`（2.5D 規則網格高度場重採樣）：擷取已套用世界矩陣的筆刷選區三角形與面積加權平均法向量 `avgN`，建立右手正交局部座標系 `(U, V, N)`，計算 UV 包圍盒並向外延伸 `2.0 mm`，於 `M × N`（預設 `24 × 24`，可選 `16 / 24 / 36`）均勻網格上沿 `N` 軸投影求取最高高度 `h`；空白外緣以最近鄰有效點向外填補並平滑過渡，再執行指定次數之 2D 拉普拉斯平滑與裝配間隙外擴（Clearance），最後依 IGES Entity 128 控制點順序（U 索引變化最快）轉回 3D 世界座標。 |
| `src/wizard/igesSurfaceWriter.ts` | 新增 | 標準 ASCII IGES 5.3（`.igs`）NURBS 曲面匯出器（**Entity 128: Rational B-Spline Surface**，單位 `MM` / Units Flag `2`，嚴格 80 字元定寬行與 CRLF 換行）：設定雙三次次數（`M1 = 3`, `M2 = 3`）、多項式曲面（`PROP3 = 1`，權重全為 `1.0`）、標準 Clamped Uniform Knot Vectors（頭尾各重複 `degree + 1 = 4` 次）與 `[0.0, 1.0] × [0.0, 1.0]` 參數域，供匯入 Shapr3D 直接執行「分割主體（Split Body）」。 |
| `src/wizard/patchStore.ts` | 修改 | 新增 `PatchSurfaceResolution`（`16 | 24 | 36`，預設 `24`）、`surfaceResolution` / `setSurfaceResolution` 狀態，並於 `PatchLayerController` 擴充 `exportNurbsIges(stem)` 介面。 |
| `src/wizard/patchBrushLayer.ts` | 修改 | 實作 `exportNurbsIges(stem)`：唯讀取得目前掃描網格與 `partGroup.matrixWorld`，串接 `extractNurbsGridPatch` 與 `buildNurbsSurfaceIges`，輸出預設檔名 `[原檔名]_surface.igs`。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 步驟 3「3D 局部貼合塊」新增「NURBS 曲面細緻度」三態選擇器（`粗糙 16` / `標準 24` / `精細 36`）、新增主按鈕「**匯出 NURBS 曲面 IGES（適用 Shapr3D 分割主體）**」，並保留「匯出貼合塊 STL（適用切片軟體負零件 / Blender）」（延續 Shapr3D 懸浮卡片風格，零 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊階段十三（NURBS 貼合曲面 IGES Entity 128）異動紀錄。 |

---

## 階段十四異動檔案清單（步驟 1 新增：智慧網格修補模組 — 自動啃邊補洞 ＋ 筆刷抹除重鋪）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/wizard/meshHoleRepair.ts` | 新增 | 獨立純前端網格修補幾何引擎（零讀取或修改 `src/core/` 與任何 Worker）：<br>1. **空間頂點焊接（Vertex Welding）**：使用零字串分配之空間雜湊格網，將距離 `< 0.001 mm` 的重複頂點焊接共用索引，並過濾退化／重複面與建立邊—三角形鄰接表。<br>2. **開放邊界追蹤與防誤封保護**：收集所有僅被 1 個三角形共用的開放邊界半邊並串接為封閉迴路（`HoleLoopInfo`），計算包圍盒對角線直徑與質心；超過「最大補洞尺寸（預設 60 mm）」的底部大開口標記為受保護區，啃邊時絕不誤傷。<br>3. **自動啃邊（Auto-Erode）與流形清理**：重複 `N` 圈（`0～4`，預設 `2`）刪除與目標破洞邊界頂點相連的捲曲毛邊三角形，接著自動執行非流形懸掛面、孤立小碎塊連通分量與蝴蝶結頂點（Pinch Vertex）清理，確保留下乾淨無自交之單一開放迴路；模式 B 則刪除筆刷選取面片並自動清理 1 圈非流形懸掛邊與蝴蝶結頂點。<br>4. **強健鋪面補洞與曲面過渡**：反轉邊界迴路順序以確保外法線與周圍原網格一致，投影至局部最佳擬合平面執行最小面積／最大最小角優先之 Advancing Front Ear-Clipping；開啟「曲面平滑過渡」且邊界點數 `> 8` 時，對新增補洞網格執行 1～2 次共形內部邊細分（嚴格不切分原邊界邊）與 Delaunay 內部邊翻轉，再僅對新增內部頂點執行 7 次傘狀拉普拉斯平滑（Umbrella Fairing，阻尼 `0.55`），平滑銜接曲率且不膨脹。 |
| `src/wizard/holeRepairStore.ts` | 新增 | 獨立前端 Zustand Store（`useWizardHoleRepair`）與控制器橋接，管理折疊狀態、模式切換（`auto` / `brush`）、啃邊圈數、最大補洞尺寸、曲面平滑開關、破洞掃描摘要、筆刷工具／半徑／面數，並於前端模組記憶體保存「修補前原始 Binary STL 快照」與「最新修補後 Binary STL」，同時提供內部模型替換旗標以區分外部匯入新檔。 |
| `src/wizard/holeRepairLayer.ts` | 新增 | 獨立 3D 覆蓋層（`HoleRepairLayer`，實作 `SceneLayer`、`order = 11`）：掛載於 `partGroup` 繪製醒目橘紅色（`#FF3D00`）破洞邊界線框覆蓋層；複用批次 C 之 3D 球形筆刷互動（左鍵拖曳標記抹除面片、法線夾角過濾 `< 75°`、右鍵與滾輪維持視角旋轉縮放）；執行修補時將結果轉為世界座標記憶體內 Binary STL `File` 並同步擷取修補前快照；離開模式或卸載時徹底移除所有覆蓋層並釋放滑鼠事件。 |
| `src/wizard/HoleRepairSync.tsx` | 新增 | 掛載於 `App.tsx` 3D 視口旁，負責向 `SceneManager` 註冊／釋放 `HoleRepairLayer`，同步精靈模式、折疊狀態與筆刷設定，並於切至「進階後處理」或按 `Esc` 時立即關閉筆刷與卸載覆蓋層。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 步驟 1 降面控制項下方新增可展開「智慧破洞修補」折疊區塊（模型 `> 300,000` 面時於頂部顯示黃色降面建議提示）：模式 A 提供「掃描破洞」、啃邊圈數滑桿（`0～4` 圈）、最大補洞尺寸輸入、曲面平滑過渡開關與「一鍵啃邊並補洞」；模式 B 提供「塗抹 / 橡皮擦」、筆刷半徑滑桿、「清除選區」與「抹除並平滑重鋪」；底部提供「還原修補前模型」與「匯出修補後 STL」。修補完成後直接呼叫 `onReplaceScan` 走原生掃描載入流程更新全工作區 3D 場景。 |
| `src/App.tsx` | 修改 | 傳遞 `onReplaceScan={(f) => openScan(f, 'mm')}` 至 `<NoviceWizard />`（略過單位彈窗直接以毫米替換 3D 場景網格），並於 `<PatchBrushSync />` 旁掛載 `<HoleRepairSync sceneRef={sceneRef} />`。 |
| `src/styles.css` | 修改 | 新增步驟 1 智慧破洞修補折疊區塊（`.wizard-repair*`）之 Shapr3D 懸浮卡片淺／深雙主題樣式（零 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊階段十四 `meshHoleRepair.ts` 演算法流程與 UI 入口紀錄。 |

### 步驟 1「智慧破洞修補」演算法與 UI 入口速查
- **核心幾何演算法**：`src/wizard/meshHoleRepair.ts`（`scanOpenHoles`、`runAutoErodeAndFill`、`runBrushEraseAndRefill`、`transformMeshToWorld`）
- **3D 破洞線框與抹除筆刷圖層**：`src/wizard/holeRepairLayer.ts`（`HoleRepairLayer`，由 `src/wizard/HoleRepairSync.tsx` 掛載至 `SceneManager.addLayer`）
- **狀態與快照管理**：`src/wizard/holeRepairStore.ts`（`useWizardHoleRepair`、`getBeforeRepairSnapshot`、`getLastRepairedStl`）
- **精靈面板 UI 入口**：`src/ui/NoviceWizard.tsx` 步驟 1 折疊區塊（`data-test="wizard-hole-repair"`、`wizard-repair-auto-panel`、`wizard-repair-brush-panel`、`wizard-repair-restore`、`wizard-repair-export-stl`）

---

## v1.1 新階段一異動檔案清單（步驟 1 情境降面檔位 ＋ 步驟 2 點面放平底面 Z=0 與原點三選一）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/wizard/flattenBottomStore.ts` | 新增 | 獨立前端 Zustand Store（`useWizardFlattenBottom`），管理步驟 2「點面放平底面（貼平 Z=0）」選面模式開關、寫入中狀態與執行結果回饋訊息。 |
| `src/wizard/FlattenBottomOverlay.tsx` | 新增 | 獨立 3D 選面圖層（`FlattenBottomLayer`，實作 `SceneLayer`、`order = 11`）與 3D 畫布上方精簡提示條（`請在模型上點擊要當作底部的平面（按 Esc 取消）`，零 Emoji、不讀取或修改 `src/core/` 與 Worker）：<br>1. 滑鼠移動至模型表面時，於游標處繪製 Shapr3D 幾何藍法線預覽圓盤與外法向箭頭（即時以局部平均法向量對齊方向）。<br>2. 左鍵點擊表面後，透過唯讀 BVH `shapecast`（含無 BVH 退回方案）收集點擊點半徑 4 mm（小型件等比例縮放）且面法線夾角 `< 25°` 之鄰近三角面面積加權平均法向量 `avgN`。<br>3. 計算將 `avgN` 轉向世界正下方 `(0, 0, -1)` 的最短旋轉，並掃描旋轉後全體頂點求精準最小 `Z`，保持 X/Y 中心不動、將最低點精準貼齊 `Z = 0`，透過原版 `manualRigid` + `rigidCompose` 組合單一 `Rigid` 後呼叫 `onApplyManual` 寫入底層。<br>4. 完成後自動退出選面模式；按 `Esc`、切換至「進階後處理」或元件卸載時徹底移除圖層、覆蓋物與事件監聽。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 1. **步驟 1 情境降面檔位**：於降面目標滑桿上方新增 3 顆極簡膠囊預設鈕——`極速輕量（5 萬面）`、`CAD 逆向推薦（15 萬面，預設高亮）`、`外觀細節保留（40 萬面）`，附情境 tooltip；點擊同步更新目標滑桿，若模型目前面數已低於該檔位目標則呈現淡化停用狀態；下方「執行降面」統一呼叫 `mesh.reduce` → `mesh.apply_reduced` → `mesh.use_edited`。<br>2. **步驟 2 點面放平底面與原點快速歸位**：新增「點面放平底面（貼平 Z = 0）」模式切換鈕，並於下方新增 3 顆原點快速歸位按鈕——`底面中心`（預設推薦：X/Y 置中、最低點 `Z = 0`）、`包圍盒中心`（X/Y/Z 中心對齊 `(0,0,0)`）、`最小角歸零`（最小角對齊 `(0,0,0)`，全模型落於第一象限正座標），統一透過 `onApplyManual(manualRigid([tx, ty, tz], [0, 0, 0]))` 寫入底層。 |
| `src/App.tsx` | 修改 | 於 `.viewslot` 內 `<RotateGizmoOverlay />` 旁掛載 `<FlattenBottomOverlay sceneRef={sceneRef} onApplyManual={handleApplyManual} />`（僅於新手模式且非點拾取狀態掛載）。 |
| `src/styles.css` | 修改 | 新增步驟 1 情境降面膠囊列（`.wizard-reduce-box` / `.wizard-preset-pill`）、步驟 2 放平與原點歸位區塊（`.wizard-flatten-box` / `.wizard-origin-*`）與 3D 畫布上方提示條（`.flatten-bottom-overlay` / `.flatten-bottom-banner`）之 Shapr3D 淺／深雙主題樣式（無 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊 v1.1 新階段一異動紀錄、步驟 1 降面檔位與步驟 2 貼平地板／原點歸位底層寫入方式。 |

### v1.1 步驟 1 降面檔位與步驟 2 貼平地板／原點歸位寫入方式速查
- **步驟 1 情境降面檔位**：`src/ui/NoviceWizard.tsx`（`REDUCE_PRESETS`：`50,000` / `150,000` / `400,000` 面，搭配滑桿 `data-test="wizard-reduce-slider"`），透過原版 `runCommand('mesh.reduce', { maxTriangles })` → `mesh.apply_reduced` → `mesh.use_edited` 同步套用至全工作區。
- **步驟 2 點面放平底面（貼平 `Z = 0`）**：`src/wizard/FlattenBottomOverlay.tsx` 以 `THREE.Quaternion.setFromUnitVectors(avgN, (0, 0, -1))` 求最短旋轉，轉為 `ZYX` 尤拉角並透過 `rigidCompose(rz, rigidCompose(ry, rx))` 建構純旋轉 `Rigid`，再計算旋轉後全頂點最小 `Z` 並以 `rigidCompose(manualRigid([cx - c'.x, cy - c'.y, -minZ], [0,0,0]), rotRigid)` 組合為單一剛體變換，比照 `RotateGizmoOverlay` 一次呼叫 `onApplyManual(finalRigid)`（即 `session.alignment.applyManual`），確保 3D 旋轉圓環、多軸切片、匯出座標與 `Ctrl+Z` Undo 100% 同步無位移跳動。
- **步驟 2 原點快速歸位（三選一）**：`src/ui/NoviceWizard.tsx`（`handleAlignOrigin`）依目前 `scanBounds` 計算純平移向量（`底面中心`：`[-cx, -cy, -z.min]`；`包圍盒中心`：`[-cx, -cy, -cz]`；`最小角歸零`：`[-x.min, -y.min, -z.min]`），同樣呼叫 `onApplyManual(manualRigid([tx, ty, tz], [0, 0, 0]))` 寫入底層與復原紀錄。

---

## v1.1 新階段二異動檔案清單（3D 筆刷大進化 — 魔棒連續面選取 ＋ 局部平滑筆刷 Taubin 防縮水抹平）

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/wizard/meshSelectionUtils.ts` | 新增 | 獨立純前端網格拓樸索引與魔棒（Magic Wand）演算法（零依賴 `src/core/`、Worker 與 DOM）：<br>1. `weldVerticesSpatial`（容差 `0.001 mm`）建立空間頂點焊接索引；`getOrBuildMeshAdjacency` 延遲建立並透過 `WeakMap` 跨模組快取 CSR 格式之共邊三角形鄰接表與各面單位法線（由 `partMoved` / `scanReplaced` 透過 `invalidateMeshAdjacencyCache` 自動失效）。<br>2. `magicWandSelect` 執行 BFS 區域擴散：相鄰面法線夾角須小於使用者設定之夾角容差（`5° ～ 60°`，預設 `20°`），同時限制擴散面與種子點初始法線夾角不超過 `80°`（防繞背安全上限），遇銳角稜線自動停止且不繞至圓柱背面。 |
| `src/wizard/meshSmoothBrush.ts` | 新增 | 獨立純前端局部平滑筆刷引擎（`SmoothBrushSession`，零依賴 `src/core/`、Worker 與 DOM）：<br>1. 以 `0.001 mm` 焊接頂點建立共用索引、1-ring 頂點鄰接表與頂點關聯三角形表，並自動鎖定所有開放邊界（邊計數 `= 1`）與非流形邊（邊計數 `> 2`）頂點不移動，防止刷出破洞。<br>2. `applyDab` 對筆刷半徑內之未鎖定同向頂點依距離餘弦衰減權重（`0.5 * (1 + cos(π * d / r))`）執行 **Taubin 防縮水拉普拉斯平滑**（正向平滑 `λ = 0.5`、反向微量膨脹 `μ = -0.53`，依平滑強度 `10% ～ 100%` 縮放），並僅局部重算受影響頂點及其 1-ring 鄰居法線，維持 60fps 流暢互動。<br>3. 內建稀疏筆劃復原堆疊（`beginStroke` / `endStroke` / `undo`，最多 40 筆）與 `exportWorldMesh` 世界座標匯出介面。 |
| `src/wizard/patchStore.ts`、`src/wizard/patchBrushLayer.ts`、`src/wizard/PatchBrushSync.tsx` | 修改 | 步驟 3「3D 局部貼合塊」擴充 `PatchBrushTool = 'off' | 'paint' | 'wand' | 'erase'` 與 `wandAngleDeg`（`5° ～ 60°`，預設 `20°`）；魔棒模式下左鍵點擊連續面加入選區、`Alt + 左鍵` 減去該連續面，並與球形筆刷、橡皮擦共用同一選區集合。 |
| `src/wizard/holeRepairStore.ts`、`src/wizard/holeRepairLayer.ts`、`src/wizard/HoleRepairSync.tsx` | 修改 | 1. 步驟 1 模式 B（筆刷抹除重鋪）同步整合魔棒連續面選取（`paint` / `wand` / `erase` 與 `wandAngleDeg`）。<br>2. 步驟 1 新增模式 C（`smooth` — **局部平滑筆刷**）：進入時於 `partGroup` 建立已焊接頂點之即時預覽網格（含獨立 BVH 加速射線拾取與局部 `shapecast`，並透過 `navTargets` 保持右鍵旋轉對焦）同時暫時隱藏原網格（`setScanVisible(false)`）；支援 `undoSmoothStroke`、`applySmoothResult`（輸出記憶體內 Binary STL 並保存「平滑前快照」）與 `cancelSmoothSession`；離開模式、折疊區塊、按 `Esc`、切換至進階後處理或元件卸載時徹底卸載預覽網格、還原原網格可見度並移除所有事件監聽。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 1. 步驟 1「智慧破洞修補」頁籤升級為三態切換（`自動啃邊補洞` ｜ `筆刷抹除重鋪` ｜ `局部平滑筆刷`）；模式 B 與步驟 3「3D 局部貼合塊」並列 `球形筆刷` / `魔棒選面` / `橡皮擦` 與夾角容差滑桿（`5° ～ 60°`）。<br>2. 模式 C 提供筆刷半徑（`2 ～ 30 mm`，預設 `8 mm`）、平滑強度（`10% ～ 100%`，預設 `40%`）、防縮水模式（Taubin 平滑，預設開啟）、`復原上一筆`、`取消放棄` 與 `套用平滑結果`，並依快照來源動態顯示「還原平滑前模型」或「還原修補前模型」；模型超過 `300,000` 面時提示建議先降面再修補或平滑。 |
| `src/styles.css` | 修改 | 新增三欄筆刷工具列（`.wizard-patch-tools-3`）、魔棒紫色高亮態（`.wizard-patch-toolbtn.active.wand`）與局部平滑動作按鈕列（`.wizard-smooth-actions`），維持 Shapr3D 懸浮卡片淺／深雙主題樣式（零 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊 v1.1 新階段二魔棒選取與局部平滑筆刷之模組結構與演算法參數紀錄。 |

### v1.1 新階段二模組結構與演算法參數速查
- **魔棒連續面選取**：`src/wizard/meshSelectionUtils.ts`
  - 空間頂點焊接容差：`WELD_TOLERANCE_MM = 0.001 mm`
  - 相鄰面夾角容差滑桿：`5° ～ 60°`（預設 `20°`）
  - 防繞背安全上限：`MAGIC_WAND_MAX_SEED_ANGLE_DEG = 80°`（擴散面與種子面初始法線夾角上限）
  - 互動快捷：左鍵加入連續面、`Alt + 左鍵` 減去連續面、右鍵旋轉、滾輪縮放、`Esc` 結束
- **局部平滑筆刷（Taubin 防縮水）**：`src/wizard/meshSmoothBrush.ts` ＋ `src/wizard/holeRepairLayer.ts`
  - 筆刷半徑：`2 ～ 30 mm`（預設 `8 mm`），餘弦衰減權重 `w(d) = 0.5 * (1 + cos(π * d / r))`
  - 平滑強度：`10% ～ 100%`（預設 `40%`）
  - Taubin 防縮水係數：正向平滑 `λ = 0.5`、反向膨脹 `μ = -0.53`（預設開啟），所有開放邊界與非流形邊頂點自動鎖定不移動
  - 事件與預覽隔離：離開平滑模式、折疊面板、按 `Esc` 或切換至「進階後處理」時自動呼叫 `teardownSmoothSession()` 釋放預覽幾何／BVH、還原 `scene.setScanVisible(true)` 並解除左鍵拖曳佔用與所有 `document` 指標監聽。

---

## 後續階段關鍵檔案定位

### 1. UI 頂部導覽列（Header）與頁尾／關於元件
- **頂部導覽列**：`src/ui/TopBar.tsx`
  - 品牌區塊：`<header className="top">` 內 `.brand`
  - 工作區分頁切換列：`.modeswitch`（透過 `workspaceTabs(noviceMode)` 渲染）
  - 專案名稱輸入框：`ProjectName` 元件（同步更新 `document.title`）
  - 雙階段作業模式切換：`.stage-switch`（`data-test="stage-mode-switch"`，`前處理精靈` / `進階後處理`，對應 `usePrefs` 的 `noviceMode` / `scantool.novicemode`）
- **頁尾狀態列**：`src/ui/StatusStrip.tsx`（`<footer className="strip">`）
- **關於／授權視窗**：`src/ui/Imprint.tsx`（`ImprintModal` 元件）
- **全域樣式表**：`src/styles.css`（`.top`、`.brand`、`.mode-toggle`、`.strip` 等樣式定義）

### 2. 工作區分頁設定（Workspace Tabs）與模式切換
- **核心分頁清單與排序邏輯**：`src/ui/TopBar.tsx` 內的 `CORE_TABS` 與 `workspaceTabs(noviceMode)`
  - 目前呈現順序（由左至右）：
    1. `mesh`（網格工具，`plugins/mesh-tools/plugin.ts`，`order: -10`）
    2. `elements`（3D 測量）
    3. `deviation`（表面偏差）
    4. `thickness`（壁厚分析 — **新手模式隱藏，完整模式顯示**）
    5. `flat`（2D 測量）
    6. `reverse`（逆向工程，`plugins/reverse/plugin.ts`，`order: 10`）
- **分頁狀態管理 Store**：`src/state/shellStore.ts`
  - `CoreWorkspace` 型別、`CORE_WORKSPACES` 常數、`useShell` Zustand store（控制目前作用中的 `workspace`）
- **介面模式與個人偏好 Store**：`src/state/prefsStore.ts`
  - `noviceMode`（預設 `true`，鍵名 `scantool.novicemode`）控制是否隱藏壁厚分析分頁與 `src/ui/Panel.tsx` 內的 `<ToleranceSection />`（GD&T 公差面板）
- **外掛擴充分頁註冊**：`src/plugins/registry.ts`（`plugins()` 提供的外掛 `workspace` 由 `workspaceTabs()` 依 `order` 排列於核心分頁之前或之後）
- **主畫面分頁路由與切換渲染**：`src/App.tsx`（`Workbench` 元件依 `useShell` 的 `workspace` 切換對應面板與視口）

---

## 階段三精靈面板串接入口對照（降面、自動對齊、剖面、匯出）

> **外掛邊界提醒（`scripts/check-plugin-boundary.mjs`）**：位於 `src/` 底下的元件（例如未來精靈面板）**不可直接 `import` `plugins/` 內檔案**。呼叫外掛功能（如網格降面）時，建議統一透過 **`src/commands/registry.ts` 匯出的 `runCommand(name, input)`** 呼叫已註冊指令，既可共用 Undo 歷史與參數驗證，又能 100% 通過外掛邊界檢查。
>
> 指令總表定義檔：`mcp/src/commands.json`（由 `src/commands/core/*` 與各外掛 `registerCommands()` 註冊之指令產生）。

### 1. 統一指令派發器（跨核心與外掛通用）
- **入口函式**：`runCommand(name, input, onProgress?, job?, deferred?)` — 定義於 `src/commands/registry.ts`
- **查詢可用指令**：`listCommands()` — 定義於 `src/commands/registry.ts`

### 2. 四大流程對應入口清單

| 功能流程 | 指令名稱（供 `runCommand` / `mcp/src/commands.json`） | 指令實作檔 | 前端直呼函式／UI 觸發入口 | 常用參數與備註 |
| :--- | :--- | :--- | :--- | :--- |
| **降面（Mesh Reduce）** | `mesh.reduce`（產生降面預覽）<br>`mesh.apply_reduced`（套用為編輯複本）<br>`mesh.use_edited`（取代主掃描供全工作區使用） | `plugins/mesh-tools/app/meshCommands.ts` | 外掛內部 Session：`plugins/mesh-tools/app/meshToolsSession.ts`<br>- `reduce(units)` / `runReduce(units)`<br>- `applyReduction(run)`<br>- `adoptEditedCopy(run)`<br>狀態 Store：`plugins/mesh-tools/state/meshStore.ts`（`useMeshTools`） | `mesh.reduce` 參數：`{ tolerance?: number, maxTriangles?: number }`（單位 mm；未傳則沿用面板預設）。<br>因 `mesh-tools` 屬外掛，`src/` 內元件請一律透過 `runCommand('mesh.reduce', ...)` 呼叫。 |
| **自動對齊（Auto-align）** | `align.auto`（自動對齊並套用）<br>`align.symmetry`（對稱面對齊）<br>`align.datum`（3-2-1 基準對齊）<br>`align.clear`（重置對齊） | `src/commands/core/align.ts` | Session 方法：`src/app/partAlignment.ts`（掛載於 `session.alignment`）<br>- `proposeAutoAlign({ level })`（預覽自動對齊）<br>- `applyAlignment(m)`（確認套用）<br>- `proposeSymmetry()`（預覽對稱面對齊）<br>- `resetAlignment()`（重置回原始座標）<br>UI 綁定：`src/App.tsx` 傳入 `Panel` 的 `onAutoAlign` / `onApplyAlignment` / `onResetAlignment` | `align.auto` 會自動計算並套用對齊（支援 `{ level?: 'settled' \| 'largest' }`）；若精靈面板希望使用者先看預覽再按確認，可改呼 `session.alignment.proposeAutoAlign()`。 |
| **剖面（Section Cut）** | `section.cut`（建立平面剖面或投影剖面並載入至 2D 工作區）<br>`section.get` / `section.render` | `src/commands/core/section.ts` | Store 與 App 處理函式：<br>- `src/App.tsx`：`handleStartSection()`、`handleConfirmSection()`、`handleEditSection(id)`、`handleDeleteSection(id)`<br>- `src/state/store.ts`：`startSection`、`setSectionDraftRef`、`setSectionDraftOffset`、`commitSection`<br>- 2D 切換：`useFlat.getState().setSubject({ kind: 'section', id })` | `section.cut` 參數：`{ across: 'XY' \| 'YZ' \| 'XZ' \| elementRef \| { axis, angleDeg }, offset?: number, kind?: 'cut' \| 'shadow', name?: string }`。<br>建立後會自動設為 2D Measure 的檢視對象。 |
| **匯出（Export）** | `export.stl`（掃描件 STL / 3MF）<br>`export.step`（量測元素與剖面 STEP）<br>`export.cloud`（點雲 PLY / XYZ）<br>`export.dxf` / `export.svg` / `export.csv`（2D 剖面圖紙與報表）<br>`mesh.export`（降面或編輯後網格 STL / 3MF） | 核心：`src/commands/core/files.ts`<br>網格外掛：`plugins/mesh-tools/app/meshCommands.ts` | 前端直接觸發下載函式：<br>- `src/app/exports.ts`：`exportElementsStep()`、`exportScanMesh(sceneRef, format)`、`exportScanPointCloud(sceneRef, format)`、`saveBuilt(file)`<br>- `src/App.tsx`：`handleExportStep`、`handleExportMesh`、`handleExportCloud`、`handleFlatExportDxf`、`handleFlatExportSvg`、`handleFlatExportCsv`<br>- 外掛內部：`plugins/mesh-tools/app/exportReduced.ts`（`exportReducedMesh`）、`exportEdited.ts`（`exportEditedMesh`） | 透過 `runCommand` 呼叫匯出指令時會回傳 `{ file: { name, mimeType, bytes }, status }`，前端可再交由 `saveBuilt`（`src/app/exports.ts`）觸發瀏覽器下載；核心匯出亦可直接呼叫 `src/app/exports.ts` 的 `export*` 函式。 |


---

## 互動式視角旋轉方塊（ViewCube）異動檔案清單

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/ui/ViewCube.tsx` | 新增 | 仿 Shapr3D 右上角互動式 3D ViewCube 元件（獨立透明 2D Canvas `112 × 112 px`，不佔用額外 WebGL Context，亦不干擾「儲存快照 PNG」輸出；零 Emoji）：<br>1. 嚴格對應 Z-up 座標系，六面以繁體中文 3D 投影標示：`頂`（+Z）、`底`（-Z）、`前`（-Y）、`後`（+Y）、`左`（-X）、`右`（+X），帶微倒角質感與方向光影，左下角附帶實心 `X`（紅）、`Y`（綠）、`Z`（藍）三軸與字母標示，並支援深色／淺色雙主題配色。<br>2. 訂閱 `SceneManager.onCameraUpdate` 達成主視口旋轉零延遲同步；於 ViewCube 上按住左鍵拖曳時即時呼叫 `SceneManager.orbitByDelta` 連動旋轉主視口。<br>3. 支援 **6 個面**、**12 條邊** 與 **8 個角** 滑鼠懸停高亮（Hover highlight），點擊時呼叫 `SceneManager.animateViewTo(..., 250)` 以 250ms 平滑補間轉至對應視角並保持原 target 與視距。<br>4. 對齊任一正視圖時，點擊目前朝向的面或右上角 90° 順時針旋轉小箭頭按鈕即可順時針旋轉 90°。 |
| `src/viewer/SceneManager.ts` | 修改 | 隱藏原本右下角重複的靜態 XYZ 座標軸（將 `--gizmo-size` 設為 `0px` 並停用舊座標軸點擊），於 `drawGizmo` 改為觸發 `onCameraUpdate(this.camera.quaternion)`；新增 `animateViewTo`、`orbitByDelta` 與 `getCameraOrientation` 供 ViewCube 雙向聯動。 |
| `src/ui/Viewer.tsx` | 修改 | 於 `.viewport` 內掛載 `<ViewCube scene={sceneInstance} />`（前處理精靈與精密量測共用），保留原右下角「透視／正交」與「置中縮放」按鈕。 |
| `src/styles.css` | 修改 | 新增 `.viewcube-wrap`、`.viewcube-canvas`、`.viewcube-roll-btn` 雙主題樣式（無 Emoji），並將 `.viewport > .viewfit` 的 `bottom` 調整為 `14px` 緊貼右下角。 |
| `DEV_SPEC.md` | 修改 | 補齊互動式視角旋轉方塊（ViewCube）異動檔案清單。 |

---

## 步驟 1「多邊形裁切」異動檔案清單

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/wizard/meshPolygonCrop.ts` | 新增 | 純前端多邊形裁切幾何演算法（零依賴 `src/core/`、Worker 與 DOM）：<br>1. `selectFacesInScreenPolygon`：以 Three.js 相機矩陣（`projectionMatrix * matrixWorldInverse`）與 `partGroup.matrixWorld` 將各三角形重心投影至螢幕 2D 座標，透過射線法（`pointInPolygon2D`）判定是否落於 2D 多邊形內；支援「刪除框內 / 僅保留框內」與「穿透選取 / 僅正面法線朝向相機」過濾。<br>2. `runPolygonCrop`：刪除目標三角形後沿用 `meshHoleRepair.ts` 頂點焊接與非流形清理，開啟「自動清除懸浮碎渣」時以邊連通分量移除獨立且面數 `< max(50, 主體 1%)` 之孤立碎塊；點擊「切除並自動封口」時僅針對本次裁切新產生的開放邊界迴路呼叫既有補洞與平滑過渡函式自動封閉切口。 |
| `src/wizard/meshHoleRepair.ts` | 修改 | 匯出內部焊接、清理、邊界追蹤、補洞平滑與打包工具函式（`weldSourceMesh`、`cleanMeshAfterDeletion`、`traceBoundaryLoops`、`triangulateHoleAndFair`、`packRepairedMesh`）供 `meshPolygonCrop.ts` 共用。 |
| `src/wizard/PolygonCropOverlay.tsx` | 新增 | 3D 畫布上方透明 2D SVG 多邊形繪製覆蓋層（`pointer-events: none`，零衝突滑鼠設計）：左鍵依序放點繪製亮青實線與白色虛線游標預覽、靠近起點 `< 12 px` 高亮起點圓圈點擊閉合、雙擊或 `Enter` 封閉、`Backspace` 退回一點、`Esc` 清除；`Shift + 左鍵拖曳`、右鍵平移與滾輪縮放透傳底層 3D 相機（繪圖中途調整視角自動清空未完成 2D 草稿線）。 |
| `src/wizard/holeRepairStore.ts`、`src/wizard/holeRepairLayer.ts`、`src/wizard/HoleRepairSync.tsx` | 修改 | 擴充 `HoleRepairMode` 加入 `'crop'`，新增裁切方向、穿透選取、自動清孤島與預覽面數狀態；於 `HoleRepairLayer` 建立獨立紅色半透明高亮覆蓋網格（`cropSelectionMesh`）即時標示即將切除的三角形，並於切換分頁、折疊面板或切至精密量測時完整卸載覆蓋層、鍵盤監聽與高亮網格。 |
| `src/wizard/WizardStepBar.tsx` | 修改 | 新增多邊形裁切頂部鍵帽提示列（`Shift` / `Enter` / `Backspace` / `Esc` 高對比鍵帽）。 |
| `src/ui/NoviceWizard.tsx`、`src/styles.css` | 修改 | 步驟 1「智慧破洞修補」分頁列擴充為 `2×2` 網格 4 頁（`自動補洞`｜`多邊形裁切`｜`抹除重鋪`｜`局部平滑`），新增「多邊形裁切」控制面板（裁切方向、穿透選取、自動清除懸浮碎渣、預計切除面數、`切除並自動封口`、`僅切除（不補洞）`、`重畫選區`）並沿用「還原修補前模型」快照機制。 |
| `DEV_SPEC.md` | 修改 | 補齊步驟 1「多邊形裁切」演算法與 UI 異動紀錄。 |

---

## 前處理精靈「左右拖曳分割線對比（Split-View Comparison）」異動檔案清單

| 檔案路徑 | 異動類型 | 說明 |
| :--- | :--- | :--- |
| `src/viewer/orthoNav.ts` | 修改 | 新增 `setLocked(locked: boolean)` 介面，拖曳分割握把時暫停 3D 畫布之旋轉、平移、滾輪縮放與觸控手勢並清除進行中手勢，放開後立即恢復。 |
| `src/viewer/orthoViewport.ts` | 修改 | 於 `OrthoViewportOptions` 擴充選用 `onRender` 自訂渲染回呼（涵蓋 `frame()`、`renderNow()` 與 `capture()`），供 `SceneManager` 接管雙視口 Scissor Split 渲染。 |
| `src/viewer/SceneManager.ts` | 修改 | 1. 新增唯讀輕量幾何快照 `originalSnapshotMesh`（預設 `visible = false`、覆寫 `raycast = () => {}` 不參與點選、克隆 `position / normal / index / wireSlot` 並跟隨主題材質、透明度、線框、背面著色與剖切面）：載入外部新掃描時自動擷取，步驟 1 內部替換（降面、補洞、裁切、平滑、還原）透過 `setPreserveOriginalSnapshotNextCommit(true)` 保留原圖快照，步驟 2 透過 `applyTransform(m)` 同步左乘剛體矩陣確保 100% 重疊對齊。<br>2. 新增 `setSplitCompare(enabled, ratio)`、`setSplitCompareDragging(dragging)` 與 `renderSplitCompare`：同一幀共用相機透過 `renderer.setScissorTest(true)` / `renderer.setScissor(...)` 繪製左側 `originalSnapshotMesh` 與右側處理結果網格（含局部平滑即時預覽與步驟 3 3D 局部貼合實體），結束時於 `finally` 完整復原可見度與 Scissor 狀態。 |
| `src/wizard/patchBrushLayer.ts` | 修改 | 標記步驟 3 世界座標 3D 貼合實體預覽群組 `previewGroup.userData.splitCompareRightOnly = true`，於分割對比模式僅在右側「處理結果」顯示。 |
| `src/wizard/splitCompareStore.ts` | 新增 | 獨立前端 Zustand Store（`useWizardSplitCompare`），管理分割對比開關、分隔線比例（預設 `50%`，限制 `5% ～ 95%`）、拖曳狀態與目前精靈步驟同步。 |
| `src/wizard/SplitCompareOverlay.tsx` | 新增 | 3D 視口互動分割線覆蓋層（深／淺雙主題、零 Emoji）：繪製垂直細分隔線與中央圓形左右雙箭頭拖曳握把（`pointer capture` 拖曳防衝突、鍵盤左右鍵微調、雙擊回復 `50%`），並於左上角顯示半透明「原始掃描」（自動避開左側精靈卡片）與右上角顯示「處理結果」（自動避開右上角 ViewCube），離開精靈或切離步驟 1 / 步驟 3 局部貼合塊時自動關閉。 |
| `src/ui/ViewBar.tsx` | 修改 | 於前處理精靈步驟 1（瘦身修補）與步驟 3（3D 局部貼合塊）時，在 3D 視口底部工具列新增「`分割對比`」切換按鈕（使用既有 `splitView` 線條圖示，零 Emoji）。 |
| `src/ui/NoviceWizard.tsx` | 修改 | 同步 `activeStep` 至 `useWizardSplitCompare`，並於切換步驟或離開精靈時自動重設並關閉分割對比模式。 |
| `src/App.tsx` | 修改 | 於 `.viewslot` 掛載 `<SplitCompareOverlay sceneRef={sceneRef} />`，並於 `onReplaceScan` 包裹 `scene.setPreserveOriginalSnapshotNextCommit(true)` 保護原始掃描快照。 |
| `src/styles.css` | 修改 | 新增分割對比按鈕高亮態、垂直細分隔線、圓形雙箭頭握把與左上／右上半透明標籤之深／淺雙主題工業風樣式（零 Emoji）。 |
| `DEV_SPEC.md` | 修改 | 補齊左右拖曳分割線對比（Split-View Comparison）異動檔案清單。 |
