// SPDX-License-Identifier: AGPL-3.0-only
// Reduce mesh: a light copy of the scan to model over in CAD, held within a
// tolerance, its sharp edges kept — a preview until it is applied.

import { useShallow } from 'zustand/react/shallow'
import { usePulse } from '../../../../src/app/useHints'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { useLength } from '../../../../src/app/useUnits'
import { ExportMeshButton } from '../../../../src/ui/ExportMeshButton'
import type { MeshFormat } from '../../../../src/core/exportMesh'
import { reductionStale, useMeshTools } from '../../state/meshStore'
import { count, SHARE, typedLen } from '../meshFormat'

export function ReduceTool({
  ready,
  busy,
  onReduce,
  onApply,
  onDiscard,
  onExport,
}: {
  ready: boolean
  busy: boolean
  onReduce: () => void
  onApply: () => void
  onDiscard: () => void
  onExport: (format: MeshFormat) => void
}) {
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the cut preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      maxTriangles: s.maxTriangles,
      message: s.message,
      report: s.report,
      setMaxTriangles: s.setMaxTriangles,
      setTolerance: s.setTolerance,
      status: s.status,
      tolerance: s.tolerance,
    })),
  )
  const stale = useMeshTools(reductionStale)
  const pulse = usePulse('reduce-mesh')
  const r = m.report
  const len = useLength()
  const mm = (v: number) => len.fmt(v, 3)
  const tol = r ? typedLen(r.settings.tolerance, len.units) : ''

  return (
    <>
      <div className="group">
        <div className="sec-head">
          簡化網格
          <InfoDot title="簡化掃描網格供 CAD 建模">
            <p>
              原始掃描件常有數百萬三角面，直接匯入 CAD 容易卡頓。此工具可依設定公差建立輕量化網格，平坦處合併為大三角形、圓角與細節處保留高密度，且不更動原始掃描件。
            </p>
            <p>
              運算結果僅為預覽；點擊<b>套用</b>會將其設為編輯複本，再透過<b>套用至全工作區分析</b>同步至所有分頁。
            </p>
          </InfoDot>
        </div>

        <NumberField
          label="允許誤差"
          testId="reduce-tolerance"
          value={m.tolerance}
          step={0.01}
          min={0.0001}
          kind="length"
          disabled={busy}
          onCommit={m.setTolerance}
          hint={
            <>
              <p>簡化網格相對於原始掃描件的最大允許偏移距離。</p>
              <p>若公差小於掃描件本身的表面雜訊，將難以顯著減少面數。</p>
            </>
          }
        />

        <NumberField
          label="面數上限"
          testId="reduce-max-triangles"
          value={m.maxTriangles}
          step={1000}
          min={4}
          unit="△"
          disabled={busy}
          onCommit={m.setMaxTriangles}
          hint={
            <>
              <p>目標 CAD 軟體可負荷的三角面數上限（系統會優先滿足允許誤差，僅在超出此上限時才進一步降面）。</p>
            </>
          }
        />

        <button
          className={pulse ? 'primary block pulse' : 'primary block'}
          data-test="reduce-mesh"
          data-confirm={r && !stale ? undefined : 1}
          disabled={!ready || busy}
          onClick={onReduce}
        >
          {m.status === 'running' ? (
            <>
              <span className="spinner" />
              簡化運算中...
            </>
          ) : r ? (
            '重新簡化'
          ) : (
            '開始簡化'
          )}
        </button>
        <p className="hint">調整上方任一參數後，請重新執行簡化。</p>
        {m.message && <p className="alarmtext">{m.message}</p>}
      </div>

      {r && (
        <div className="group" data-test="reduce-result">
          <div className="dro hero">
            <div className="dro-label">
              <span>簡化結果</span>
              <span>{r.held ? `誤差在 ±${tol} 以內` : '超出設定公差'}</span>
            </div>
            <div className="dro-window" data-test="reduce-triangles">
              <b>{count(r.triangles)}</b>
              <span>三角面</span>
            </div>
            <div className="dro-note">
              原 {count(r.inputTriangles)} 面 · 保留{' '}
              {((r.triangles / r.inputTriangles) * 100).toFixed(r.triangles / r.inputTriangles < 0.01 ? 2 : 1)} %
              · {count(r.vertices)} 頂點
            </div>
          </div>

          <div className="kv" data-test="reduce-within">
            <span className="name">掃描點位於 ±{tol} 內比例</span>
            <b>{((r.within / r.measured) * 100).toFixed(2)} %</b>
          </div>
          <div className="kv" data-test="reduce-p999">
            <span className="name">{SHARE} 掃描點誤差小於</span>
            <b>{mm(r.p999)}</b>
          </div>
          <div className="kv">
            <span className="name">最大掃描點偏差</span>
            <b>{mm(r.max)}</b>
          </div>
          <div className="kv">
            <span className="name">
              簡化網格反向偏差（{SHARE}）
              <InfoDot title="雙向誤差量測">
                <p>量測簡化後網格頂點與面中心回溯至原掃描件的距離，用以檢核是否有局部凸出或失真。</p>
                <p>最大反向偏差：{mm(r.backMax)}。</p>
              </InfoDot>
            </span>
            <b>{mm(r.backP999)}</b>
          </div>
          <div className="kv">
            <span className="name">均方根誤差 (RMS)</span>
            <b>{mm(r.rms)}</b>
          </div>

          {r.capped && !r.held && (
            <p className="warnnote" data-test="reduce-capped">
              已受限於 {count(r.settings.maxTriangles)} 三角面上限，無法全數維持在 ±{tol} 以內（{SHARE} 掃描點誤差為 {mm(r.p999)}）。可調高面數上限或放寬公差。
            </p>
          )}
          {r.capped && r.held && (
            <p className="hint" data-test="reduce-capped">
              已降面至 {count(r.settings.maxTriangles)} 三角面上限，且仍維持在 ±{tol} 公差內。
            </p>
          )}
          {!r.capped && !r.held && (
            <p className="warnnote" data-test="reduce-not-held">
              無法全區維持 ±{tol}（{SHARE} 掃描點誤差為 {mm(r.p999)}），公差低於掃描雜訊時可簡化空間有限。
            </p>
          )}
          {stale && (
            <p className="hint" data-test="reduce-stale">
              參數已變更，請點擊「重新簡化」以套用新設定；直接套用或匯出將使用目前預覽結果。
            </p>
          )}

          <div className="divider" />
          <p className="hint" data-test="reduce-preview">
            目前為預覽狀態，尚未變更模型。若覺得過於粗糙，可縮小誤差值並重新簡化。
          </p>
          <div className="toolrow">
            <button data-test="reduce-discard" disabled={busy} onClick={onDiscard} title="放棄簡化預覽，保留原網格">
              放棄
            </button>
            <ExportMeshButton
              testId="export-reduced-mesh"
              disabled={busy}
              onExport={onExport}
              title="將簡化網格匯出為 STL 或 3MF（保留目前對齊姿態）"
            />
            <button
              className="primary"
              data-test="reduce-apply"
              disabled={busy}
              onClick={onApply}
              title="將簡化網格設為編輯複本（按 Ctrl+Z 可復原）"
            >
              套用
            </button>
          </div>
        </div>
      )}
    </>
  )
}
