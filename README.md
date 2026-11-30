<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# ScanTool-TW

專為 **3D 掃描逆向工程** 與 **Shapr3D** 工作流打造的免費瀏覽器前處理工具。所有網格運算、幾何處理與檔案匯出皆於本機瀏覽器內完成，**檔案不離機、不需安裝任何軟體**。

---
立即線上開啟 ScanTool-TW
https://scantool-tw.ba88go.com/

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
