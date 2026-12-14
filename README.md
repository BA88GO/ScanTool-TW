<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# ScanTool-TW

專為 **3D 掃描逆向工程** 與 **Shapr3D** 工作流打造的免費瀏覽器前處理工具。所有網格運算、幾何處理與檔案匯出皆於本機瀏覽器內完成，**檔案不離機、不需安裝任何軟體**。

> **English Summary**
> ScanTool-TW is a free, browser-based 3D scan preprocessing, measurement, and reverse engineering tool tailored for **Shapr3D** and CAD workflows. All mesh processing, geometric fitting, and exports run 100% locally in your browser — **no uploads, no installation required**.
>
> - Launch Online: https://scantool-tw.ba88go.com/
> - Support this project (Ko-fi): https://ko-fi.com/scantooltw

---

立即線上開啟 ScanTool-TW：
https://scantool-tw.ba88go.com/

---

## 更新紀錄 / Changelog

### v1.2.0（繁體中文）

- **全介面中英雙語切換（zh-TW / EN）**：頂部導覽列新增一鍵語系切換（`中 / EN`），涵蓋前處理精靈、精密量測、網格工具、逆向工程與關於視窗；依語系自動對應贊助連結（繁中連 Portaly、英文連 Ko-fi）。
- **逆向工程工作區 UX 全面升級**：新增底部快捷工具列與情境提示膠囊、草圖底部控制列與放射狀選單、雙向 3D 擠出／旋轉拖曳控點、互動式移動實體 3D 軸控點、草圖偏移工具，以及可讀性更高的中文化 CAD 錯誤提示。
- **互動式 3D 視角方塊（ViewCube）**：右上角新增仿 Shapr3D 風格 3D 視角方塊，支援 6 面／12 邊／8 角懸停高亮與點擊平滑轉向、按住拖曳旋轉視角、90° 順時針旋轉與雙語標示。
- **前處理精靈進階強化**：
  - **步驟 1 多邊形裁切**：於 3D 視口直接繪製 2D 多邊形套索切除雜訊區域，支援「刪除框內 / 僅保留框內」、「穿透選取 / 僅正面」、自動清除懸浮碎渣與切除後自動封口。
  - **左右拖曳分割線對比（Split-View Comparison）**：步驟 1 瘦身修補與步驟 3 局部貼合塊模式支援即時拖曳分割線，直覺比對「原始掃描」與「處理結果」。
  - **步驟 3 批次多高度切片與平滑樣條擬合**：支援一次產生多層剖面與平滑樣條曲線擬合，匯出更乾淨的 CAD 輪廓。
- **精密量測升級**：新增快速量測模式與懸浮尺寸膠囊、可自由拖曳排版的 3D 尺寸標註標籤，以及量測快照匯出。

### v1.2.0 (English)

- **Bilingual UI (zh-TW / EN)**: One-click language switcher in the top bar covering the Preprocessing Wizard, Precision Measure, Mesh Tools, Reverse Engineering, and About dialog, with localized support links (Ko-fi for EN, Portaly for zh-TW).
- **Reverse Engineering UX Overhaul**: Added a floating bottom dock and contextual hint pill, sketch bottom bar and radial menu, bidirectional 3D extrude/revolve drag grips, interactive Move Body 3D gizmo, sketch offset tool, and clearer localized CAD error messages.
- **Interactive 3D ViewCube**: Shapr3D-style 3D ViewCube in the top-right corner supporting hover/click transitions across 6 faces, 12 edges, and 8 corners, drag-to-orbit, 90-degree roll, and bilingual labels.
- **Preprocessing Wizard Upgrades**:
  - **Step 1 Polygon Crop**: Draw a 2D polygon lasso directly over the 3D viewport to remove or keep regions, with through-cut / front-facing modes, automatic floating debris removal, and auto-cap hole filling.
  - **Split-View Comparison**: Interactive left/right drag divider in Step 1 (mesh cleanup) and Step 3 (3D fitting patch) to compare the original scan against the processed result in real time.
  - **Step 3 Batch Slicing & Spline Fitting**: Generate multiple section slices in batch and apply smooth spline fitting for cleaner CAD profiles.
- **Precision Measure Improvements**: Added Quick Measure mode with a floating dimension capsule, draggable 3D callout labels, and measurement snapshot export.

---

## v1.1 核心功能亮點

- **四步引導式前處理精靈**：採用 Shapr3D 風格滿版 3D 畫布、懸浮圓角卡片與淺色／深色雙主題切換，引導新手快速完成 3D 掃描前處理。
- **步驟 1 — 網格輕量化與智慧修補**：支援情境式一鍵降面、智慧自動啃邊補洞、筆刷抹除重鋪，以及 Taubin 防縮水局部平滑筆刷。
- **步驟 2 — 快速擺正與座標對齊**：提供點面一鍵放平底面（貼平 `Z = 0`）、原點三選一（底面中心／包圍盒中心／最小角歸零），以及互動式 3D 旋轉微調圓環。
- **步驟 3 — 三軸剖面擷取與 3D 貼合曲面**：支援 X / Y / Z 三軸剖面擷取、2D 細修畫布與智慧端點磁吸補線（多圖層 DXF / 3D IGES 匯出），以及魔棒連續面選取與 **3D NURBS 曲面（IGES Entity 128）匯出**，可直接匯入 Shapr3D 執行布林分割主體（Split Body）。
- **進階後處理工作區**：可於頂部導覽列隨時切換至原版完整模式，完整保留 3D 幾何測量、表面偏差熱力圖、壁厚分析、2D 測量、網格工具與逆向工程等進階功能。

---

## 本機開發指令

需要 Node.js 22 或以上版本：

```bash
# 安裝相依套件
npm install

# 啟動本機開發伺服器
npm run dev

# TypeScript 型別檢查與正式打包（輸出至 dist/）
npm run build
```

---

## 開源授權聲明

本專案基於 [CNCKitchen/ScanRuler](https://github.com/CNCKitchen/ScanRuler) 改製，依循 **GNU AGPL-3.0-only** 授權條款公開原始碼。詳細授權內容請參閱專案根目錄之 [LICENSE](LICENSE) 檔案。

---

## 贊助與支持 / Support

本工具永久免費開源。若在逆向建模或掃描前處理上幫你省下了時間，歡迎隨喜請老爸喝杯咖啡，支持持續開發更多製造業實用小工具。

- 繁體中文贊助支持（Portaly）：https://portaly.cc/GOBABA/support
- International Support (Ko-fi)：https://ko-fi.com/scantooltw
