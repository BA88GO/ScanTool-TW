// SPDX-License-Identifier: AGPL-3.0-only
// Trim to scan: a solid trimmed where the scan breaks off, the piece kept
// and handed on.

import { useShallow } from 'zustand/react/shallow'
import { useSolids } from '../../../../src/app/solids'
import { useLength } from '../../../../src/app/useUnits'
import { useMark } from '../../../../src/state/markStore'
import { useStore } from '../../../../src/state/store'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { MarkTools } from '../../../../src/ui/MarkTools'
import { NumberField } from '../../../../src/ui/NumberField'
import { ExportMeshButton } from '../../../../src/ui/ExportMeshButton'
import type { MeshFormat } from '../../../../src/core/exportMesh'
import { booleanSolids, elementSolidsKey } from '../../app/booleanSolids'
import { DEFAULT_BREAK_DEPTH } from '../../core/breakSurface'
import { trimStale, useMeshTools } from '../../state/meshStore'
import { count, typedLen } from '../meshFormat'
import { useState } from 'react'

export function TrimTool({
  ready,
  busy,
  onTrim,
  onExport,
  onClear,
}: {
  ready: boolean
  busy: boolean
  onTrim: () => void
  onExport: (format: MeshFormat) => void
  onClear: () => void
}) {
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the cut preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      findTrimBreakAgain: s.findTrimBreakAgain,
      setTrimDepth: s.setTrimDepth,
      setTrimFlip: s.setTrimFlip,
      setTrimOffset: s.setTrimOffset,
      setTrimSolid: s.setTrimSolid,
      trimBreak: s.trimBreak,
      trimBreakError: s.trimBreakError,
      trimDepth: s.trimDepth,
      trimFlip: s.trimFlip,
      trimMade: s.trimMade,
      trimMessage: s.trimMessage,
      trimOffset: s.trimOffset,
      trimSolid: s.trimSolid,
      trimStatus: s.trimStatus,
      trimView: s.trimView,
    })),
  )
  const stale = useMeshTools(trimStale)
  const marked = useMark((s) => s.count)
  const bySource = useSolids((s) => s.bySource)
  // Followed so the list is redrawn when a measured solid comes, goes or
  // changes; read whole below.
  useStore((s) => elementSolidsKey(s.elements))
  // Open from the start when the depth is not what it starts at.
  const [advanced, setAdvanced] = useState(m.trimDepth !== DEFAULT_BREAK_DEPTH)
  const solids = booleanSolids(bySource)
  const solid = solids.find((x) => x.key === m.trimSolid) ?? null
  const made = m.trimMade
  const onPiece = made !== null && m.trimView !== 'break'
  const found = m.trimBreak
  const running = m.trimStatus === 'running'
  const len = useLength()
  const inch = len.units === 'in'
  // What leaves room for glue, in the unit shown.
  const glue = inch ? '約 0.005 in' : '0.1～0.2 mm'
  const tooLong = inch ? '約 1/8 in' : '數毫米'

  return (
    <>
      <div className="group" data-test="trim-tool">
        <div className="sec-head">
          依掃描修剪
          <InfoDot title="依掃描斷裂面修剪修補件">
            <p>
              針對破損零件，先於「逆向工程」建立涵蓋缺損部位的修補實體（於斷口處多延伸 {tooLong} 伸入原件），再於此工具以掃描斷裂面修剪，即可取得精準貼合斷口的 3D 列印修補件。
            </p>
          </InfoDot>
        </div>

        {solids.length > 0 && (
          <div className="boolean-solids" role="radiogroup" aria-label="欲修剪的實體" data-test="trim-solids">
            {solids.map((x) => (
              <label key={x.key} className="checkrow" data-test="trim-solid" data-key={x.key}>
                <input type="radio" name="trim-solid" checked={m.trimSolid === x.key} disabled={busy} onChange={() => m.setTrimSolid(x.key)} />
                <span>
                  {x.name} <i>· {x.source}</i>
                </span>
              </label>
            ))}
          </div>
        )}
        {solids.length === 0 && (
          <p className="hint" data-test="trim-no-solid">
            請先在「逆向工程」工作區建立缺損部位的修補實體，並於斷口處多延伸 {tooLong} 伸入原零件。
          </p>
        )}
        {solids.length > 0 && !solid && (
          <p className="hint" data-test="trim-pick-hint">
            請點選要依斷裂面修剪的修補實體。
          </p>
        )}

        {solid && !onPiece && (
          <>
            {found === null && m.trimBreakError === null && (
              <p className="hint" data-test="trim-finding">
                <span className="spinner" /> 正在偵測斷裂面...
              </p>
            )}
            {found && (
              <p className="hint" data-test="trim-break">
                已以青綠色標示斷裂面（面積 {len.area(found.area, 1)}
                {found.pieces > 1 ? `，共 ${count(found.pieces)} 區` : ''}）。若誤選其他區域，可使用下方標記工具修正。
              </p>
            )}
            {m.trimBreakError && (
              <p className="warnnote" data-test="trim-break-error">
                {m.trimBreakError}
              </p>
            )}
            <MarkTools escapeNote="標記將保留至離開此工具為止。" onClear={onClear} />
            <button
              className="block"
              data-test="trim-find-again"
              disabled={busy}
              onClick={m.findTrimBreakAgain}
              title="重新自動偵測斷裂面（將清除手動標記修改）"
            >
              重新偵測斷裂面
            </button>
          </>
        )}

        <NumberField
          label="斷口退縮間隙"
          testId="trim-offset"
          value={m.trimOffset}
          step={0.05}
          min={0}
          kind="length"
          disabled={busy}
          onCommit={m.setTrimOffset}
          hint={`修補件貼合面自斷裂面退縮的距離：0 緊貼斷口，${glue} 可預留膠水黏合間隙。`}
        />

        <label className="checkrow" data-test="trim-flip">
          <input type="checkbox" checked={m.trimFlip} disabled={busy} onChange={(e) => m.setTrimFlip(e.target.checked)} />
          <span>保留另一側</span>
        </label>

        <button
          className="chip"
          data-test="trim-advanced"
          aria-expanded={advanced}
          onClick={() => setAdvanced((on) => !on)}
          title="調整斷裂面偵測深度門檻"
        >
          進階設定
        </button>
        {advanced && (
          <NumberField
            label="偵測深度"
            testId="trim-depth"
            value={m.trimDepth}
            step={0.05}
            min={0.001}
            kind="length"
            disabled={busy}
            onCommit={m.setTrimDepth}
            hint={`掃描件深入實體表面超過此深度時即判定為斷裂面（建議大於 ${len.fmt(0.2, 1)} 並小於實際斷口深度）。`}
          />
        )}

        <button
          className="primary block"
          data-test="trim-run"
          data-confirm={1}
          disabled={!ready || busy || !solid || marked === 0}
          onClick={onTrim}
        >
          {running ? (
            <>
              <span className="spinner" />
              修剪中...
            </>
          ) : solid ? (
            `依斷裂面修剪 ${solid.name}`
          ) : (
            '執行依掃描修剪'
          )}
        </button>
        {m.trimMessage && (
          <p className="alarmtext" data-test="trim-error">
            {m.trimMessage}
          </p>
        )}
      </div>

      {made && (
        <div className="group" data-test="trim-result">
          <div className="dro hero">
            <div className="dro-label">
              <span>{made.name}（已修剪）</span>
              <span>{made.report.offset > 0 ? `退縮 ${typedLen(made.report.offset, len.units)}` : '緊貼斷口'}</span>
            </div>
            <div className="dro-window" data-test="trim-volume">
              <b>{len.vol(made.report.volume, 1, { bare: true })}</b>
              <span>{len.word(3).toUpperCase()}</span>
            </div>
            <div className="dro-note">
              原實體體積 {len.vol(made.report.bodyVolume, 1)}{made.flip ? ' · 保留另一側' : ''}
            </div>
          </div>
          <div className="kv" data-test="trim-mating">
            <span className="name">貼合面面積</span>
            <b>{len.area(made.report.matingArea, 1)}</b>
          </div>
          {made.report.fit && (
            <div className="kv" data-test="trim-gap">
              <span className="name">
                貼合間隙
                <InfoDot title="實測貼合間隙">
                  <p>
                    貼合面與掃描斷裂面之間的中位數間隙與 90% 分佈範圍。
                  </p>
                  <p>
                    最小：{len.fmt(made.report.slab / 2 + made.report.fit.min, 3)}，最大：{' '}
                    {len.fmt(made.report.slab / 2 + made.report.fit.max, 3)}。
                  </p>
                </InfoDot>
              </span>
              <b>
                {len.fmt(made.report.slab / 2 + made.report.fit.median, 3)}
                <span className="dim">
                  {' '}
                  · 90% {len.fmt(made.report.slab / 2 + made.report.fit.p05, 3, { bare: true })}–{len.fmt(made.report.slab / 2 + made.report.fit.p95, 3, { bare: true })}
                </span>
              </b>
            </div>
          )}
          <div className="kv">
            <span className="name">斷裂面面積</span>
            <b>{len.area(made.report.break.area, 1)}</b>
          </div>
          {made.report.pieces > 1 && (
            <div className="kv">
              <span className="name">分塊數量</span>
              <b>{count(made.report.pieces)}</b>
            </div>
          )}
          {stale && (
            <p className="hint" data-test="trim-stale">
              參數已變更，請重新執行修剪以套用新設定。匯出將輸出目前畫面上的修補件。
            </p>
          )}
          <div className="divider" />
          <ExportMeshButton
            block
            testId="export-trimmed-mesh"
            disabled={busy}
            onExport={onExport}
            title="將修剪後的修補件匯出為 STL 或 3MF（保留目前對齊姿態）"
          />
        </div>
      )}
    </>
  )
}
