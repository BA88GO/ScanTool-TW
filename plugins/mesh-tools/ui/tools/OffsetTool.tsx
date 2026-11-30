// SPDX-License-Identifier: AGPL-3.0-only
// Offset: the surface moved along its normals, the whole part or a marked
// region, by a distance either way.

import { useShallow } from 'zustand/react/shallow'
import { useLength } from '../../../../src/app/useUnits'
import { useMark } from '../../../../src/state/markStore'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { MarkTools } from '../../../../src/ui/MarkTools'
import { NumberField } from '../../../../src/ui/NumberField'
import { useMeshTools } from '../../state/meshStore'
import { typedLen } from '../meshFormat'

export function OffsetTool({
  ready,
  busy,
  onOffset,
  onClear,
}: {
  ready: boolean
  busy: boolean
  onOffset: () => void
  onClear: () => void
}) {
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the cut preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      editing: s.editing,
      offsetDirection: s.offsetDirection,
      offsetDistance: s.offsetDistance,
      offsetScope: s.offsetScope,
      setOffsetDirection: s.setOffsetDirection,
      setOffsetDistance: s.setOffsetDistance,
      setOffsetScope: s.setOffsetScope,
    })),
  )
  const marked = useMark((s) => s.count)
  const regional = m.offsetScope === 'marked'
  const expand = m.offsetDirection === 'expand'
  const len = useLength()

  return (
    <div className="group" data-test="offset-tool">
      <div className="sec-head">
        法向偏移
        <InfoDot title="法向擴張／收縮">
          <p>
            將表面每一點沿法向量等距移動：<b>向外擴張</b>會使外形變大、內孔縮小；<b>向內收縮</b>則使外形縮小、內孔放大（與等比縮放不同）。適合補償顯像劑厚度、3D 列印裝配間隙或尺寸微調；按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>

      <div className="field">
        <span>套用範圍</span>
        <div className="moderow" role="radiogroup" aria-label="套用範圍">
          {(['all', 'marked'] as const).map((scope) => (
            <button
              key={scope}
              role="radio"
              aria-checked={m.offsetScope === scope}
              className={m.offsetScope === scope ? 'on' : undefined}
              data-test={`offset-scope-${scope}`}
              disabled={busy}
              onClick={() => m.setOffsetScope(scope)}
              title={scope === 'all' ? '偏移整個零件表面' : '僅偏移手動標記的局部區域'}
            >
              {scope === 'all' ? '整個零件' : '標記區域'}
            </button>
          ))}
        </div>
      </div>
      {regional && <MarkTools escapeNote="標記將保留至執行偏移或清除為止。" onClear={onClear} />}

      <div className="field">
        <span>方向</span>
        <div className="moderow" role="radiogroup" aria-label="偏移方向">
          {(['expand', 'shrink'] as const).map((direction) => (
            <button
              key={direction}
              role="radio"
              aria-checked={m.offsetDirection === direction}
              className={m.offsetDirection === direction ? 'on' : undefined}
              data-test={`offset-${direction}`}
              disabled={busy}
              onClick={() => m.setOffsetDirection(direction)}
              title={direction === 'expand' ? '沿法線向外擴張（外形變大、內孔變小）' : '沿法線向內收縮（外形變小、內孔變大）'}
            >
              {direction === 'expand' ? '向外擴張' : '向內收縮'}
            </button>
          ))}
        </div>
      </div>

      <NumberField
        label="偏移距離"
        testId="offset-distance"
        value={m.offsetDistance}
        step={0.01}
        min={0.0001}
        kind="length"
        disabled={busy}
        onCommit={m.setOffsetDistance}
        hint="表面沿法向量偏移的距離（適合相對零件特徵較小的微調）。"
      />

      <button
        className="primary block"
        data-test="offset-run"
        data-confirm={1}
        disabled={!ready || busy || (regional && marked === 0)}
        onClick={onOffset}
      >
        {m.editing ? (
          <>
            <span className="spinner" />
            {expand ? '擴張中...' : '收縮中...'}
          </>
        ) : (
          `${regional ? '標記區域' : ''}${expand ? '向外擴張' : '向內收縮'} ${typedLen(m.offsetDistance, len.units)}`
        )}
      </button>
      {regional && marked === 0 && (
        <p className="hint">請先使用上方框選、筆刷或套索標記要偏移的區域。</p>
      )}
    </div>
  )
}
