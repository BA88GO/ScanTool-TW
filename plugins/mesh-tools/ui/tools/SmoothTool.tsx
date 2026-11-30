// SPDX-License-Identifier: AGPL-3.0-only
// Smooth: the scan's noise taken out, over the whole part or a marked
// region, its edges kept or let soften.

import { useShallow } from 'zustand/react/shallow'
import { useMark } from '../../../../src/state/markStore'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { MarkTools } from '../../../../src/ui/MarkTools'
import { NumberField } from '../../../../src/ui/NumberField'
import { useMeshTools } from '../../state/meshStore'

export function SmoothTool({
  ready,
  busy,
  onSmooth,
  onClear,
}: {
  ready: boolean
  busy: boolean
  onSmooth: () => void
  onClear: () => void
}) {
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the cut preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      editing: s.editing,
      setSmoothEdges: s.setSmoothEdges,
      setSmoothLimit: s.setSmoothLimit,
      setSmoothScope: s.setSmoothScope,
      setSmoothSize: s.setSmoothSize,
      smoothEdges: s.smoothEdges,
      smoothLimit: s.smoothLimit,
      smoothScope: s.smoothScope,
      smoothSize: s.smoothSize,
    })),
  )
  const marked = useMark((s) => s.count)
  const regional = m.smoothScope === 'marked'

  return (
    <div className="group" data-test="smooth-tool">
      <div className="sec-head">
        表面平滑
        <InfoDot title="表面平滑處理">
          <p>
            消除掃描件表面的顆粒與橘皮雜訊，同時維持原始輪廓不收縮。可設定最大頂點偏移上限與<b>保留銳利邊緣</b>；按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>

      <div className="field">
        <span>平滑範圍</span>
        <div className="moderow" role="radiogroup" aria-label="平滑範圍">
          {(['all', 'marked'] as const).map((scope) => (
            <button
              key={scope}
              role="radio"
              aria-checked={m.smoothScope === scope}
              className={m.smoothScope === scope ? 'on' : undefined}
              data-test={`smooth-scope-${scope}`}
              disabled={busy}
              onClick={() => m.setSmoothScope(scope)}
              title={scope === 'all' ? '平滑整個零件表面' : '僅平滑手動標記的局部區域'}
            >
              {scope === 'all' ? '整個零件' : '標記區域'}
            </button>
          ))}
        </div>
      </div>
      {regional && (
        <MarkTools escapeNote="標記將保留至執行平滑或清除為止。" onClear={onClear} />
      )}

      <NumberField
        label="平滑凸點跨距"
        testId="smooth-size"
        value={m.smoothSize}
        step={0.1}
        min={0.001}
        kind="length"
        disabled={busy}
        onCommit={m.setSmoothSize}
        hint="跨距小於此值的表面顆粒與噪點會被平滑，大於此值的零件特徵則予以保留。"
      />
      <NumberField
        label="最大偏移上限"
        testId="smooth-limit"
        value={m.smoothLimit}
        step={0.01}
        min={0.0001}
        kind="length"
        disabled={busy}
        onCommit={m.setSmoothLimit}
        hint="單一頂點平滑時偏離原始掃描位置的最大上限，用來防止局部過度變形。"
      />
      <label className="checkrow">
        <input
          type="checkbox"
          data-test="smooth-edges"
          disabled={busy}
          checked={m.smoothEdges}
          onChange={(e) => m.setSmoothEdges(e.target.checked)}
        />
        <span>保留銳利邊緣</span>
      </label>

      <button
        className="primary block"
        data-test="smooth-scan"
        data-confirm={1}
        disabled={!ready || busy || (regional && marked === 0)}
        onClick={onSmooth}
      >
        {m.editing ? (
          <>
            <span className="spinner" />
            平滑運算中...
          </>
        ) : regional ? (
          '平滑標記區域'
        ) : (
          '執行平滑'
        )}
      </button>
      {regional && marked === 0 && (
        <p className="hint">請先使用上方框選、筆刷或套索標記要平滑的區域。</p>
      )}
    </div>
  )
}
