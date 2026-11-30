// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Stefan Hermann (CNC Kitchen) <stefan@cnckitchen.com>

// Imprint (Impressum) + privacy policy — German legal requirement
// (§ 5 DDG / Art. 13 DSGVO). Opened from the status strip.

import { plugins } from '../plugins/registry'
import { useStore } from '../state/store'
import { APP_VERSION } from '../version'
import {
  MAINTAINER_SUPPORT_URL,
  REPO_GITHUB_URL,
  UPSTREAM_GITHUB_URL,
  UPSTREAM_SUPPORT_URL,
} from './brandLinks'
import { useDismiss } from './useDismiss'

export function ImprintModal() {
  const open = useStore((s) => s.imprintOpen)
  const close = useStore((s) => s.openImprint)

  // Escape closes it. Captured, so the workspace's own Escape handling — which
  // would discard the draft behind the dialog — never sees the key.
  useDismiss(open, () => close(false))

  if (!open) return null
  // The plugins' notices on the third-party software they ship.
  const notices = plugins().flatMap((p) => (p.notices ? [{ id: p.id, Notices: p.notices }] : []))
  return (
    <div className="modalback" onClick={() => close(false)}>
      <div className="modal imprint" onClick={(e) => e.stopPropagation()}>
        <div className="modalhead">
          <h2>關於 ScanTool-TW 與授權聲明</h2>
          <button className="x" onClick={() => close(false)} aria-label="關閉">
            ×
          </button>
        </div>
        <p className="dim" data-test="imprint-version">
          ScanTool-TW v{APP_VERSION}
        </p>

        <h3>開源授權與本機運算聲明</h3>
        <p>
          本工具基於開源專案{' '}
          <a href={UPSTREAM_GITHUB_URL} target="_blank" rel="noopener noreferrer">
            CNCKitchen/ScanRuler
          </a>
          （GNU AGPL-3.0-only）改製，所有幾何處理與量測運算皆於瀏覽器本機完成，檔案不會上傳至外部伺服器。
        </p>
        <ul>
          <li>
            原版上游專案：{' '}
            <a href={UPSTREAM_GITHUB_URL} target="_blank" rel="noopener noreferrer">
              CNCKitchen/ScanRuler
            </a>
          </li>
          <li>
            本繁中改版原始碼：{' '}
            <a href={REPO_GITHUB_URL} target="_blank" rel="noopener noreferrer">
              ScanTool-TW（GitHub）
            </a>
          </li>
        </ul>
        <p className="dim">
          原始專案版權聲明：Copyright (C) 2026 Stefan Hermann (CNC Kitchen)，完整授權條款請參閱專案根目錄之{' '}
          <code>LICENSE</code> 檔案。
        </p>

        <h3>贊助與支持</h3>
        <p>
          本工具永久免費開源。若在逆向建模或掃描前處理上幫你省下了時間，歡迎隨喜請老爸喝杯咖啡，支持持續開發更多製造業實用小工具。
        </p>
        <div className="imprint-support-actions">
          <a
            className="imprint-support-btn"
            href={MAINTAINER_SUPPORT_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2.5 5.5h8.5v4.25a3.25 3.25 0 0 1-3.25 3.25h-2A3.25 3.25 0 0 1 2.5 9.75V5.5Z" />
              <path d="M11 6.5h1.5a1.75 1.75 0 0 1 0 3.5H11" />
              <path d="M4.5 2.5v1.2M7 2.5v1.2M9.5 2.5v1.2" />
            </svg>
            <span>贊助開發</span>
          </a>
          <a href={UPSTREAM_SUPPORT_URL} target="_blank" rel="noopener noreferrer">
            支持上游作者（CNC Kitchen）
          </a>
        </div>

        {notices.length > 0 && (
          <>
            <h3>第三方軟體授權</h3>
            {notices.map(({ id, Notices }) => (
              <Notices key={id} />
            ))}
          </>
        )}

        <h3>本機資料與隱私說明</h3>
        <ul>
          <li>
            您的 3D 掃描模型、參考模型、擬合元素與所有量測結果均完全於本機瀏覽器內處理，不會上傳至任何伺服器。為防止分頁關閉或當機導致未儲存進度遺失，系統會於瀏覽器之 IndexedDB 保留本機復原複本；您可隨時於瀏覽器清除網站資料以移除這些複本。
          </li>
          <li>
            若您手動啟用選用的 AI 代理連線功能並同意其提示，代理所讀取的資料將由該代理與對應模型供應商依其條款處理；ScanTool-TW 本身不會傳送任何資料。
          </li>
          <li>
            介面設定（例如佈景主題、色彩模式、單位、操作方式與提示開關）僅儲存於本機瀏覽器的 localStorage，不包含任何個人資料。
          </li>
          <li>本工具不使用 Cookie、流量分析或任何追蹤技術。</li>
        </ul>
      </div>
    </div>
  )
}
