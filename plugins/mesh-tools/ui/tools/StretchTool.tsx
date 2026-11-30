// SPDX-License-Identifier: AGPL-3.0-only
// Stretch: the part cut across a direction at one place, the side past the
// cut moved out and the cut's cross-section put in across the gap — or,
// negative, a slab taken out — the whole part, or the piece clicked.

import { useShallow } from 'zustand/react/shallow'
import { isWorldAxis, SECTION_REF_KINDS, WORLD_AXES, type SectionRef } from '../../../../src/core/section/frame'
import { useStore } from '../../../../src/state/store'
import { useLength } from '../../../../src/app/useUnits'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { providersFor } from '../../../../src/ui/RefSelect'
import { featuresCut, pickingPiece, stretchSetupOf } from '../../app/stretchSetup'
import { useMeshTools } from '../../state/meshStore'

export function StretchTool({ ready, busy, onStretch }: { ready: boolean; busy: boolean; onStretch: () => void }) {
  // Only what the panel reads: the whole store would render it again on
  // every write to it.
  const m = useMeshTools(
    useShallow((s) => ({
      editing: s.editing,
      stretchRef: s.stretchRef,
      stretchAt: s.stretchAt,
      stretchAtAuto: s.stretchAtAuto,
      stretchAmount: s.stretchAmount,
      stretchScope: s.stretchScope,
      stretchPiece: s.stretchPiece,
      stretchPreview: s.stretchPreview,
      stretchError: s.stretchError,
      setStretchRef: s.setStretchRef,
      setStretchAt: s.setStretchAt,
      setStretchAmount: s.setStretchAmount,
      setStretchScope: s.setStretchScope,
    })),
  )
  const elements = useStore((s) => s.elements)
  const len = useLength()
  const options = providersFor(['plane', 'axis'], elements, undefined, SECTION_REF_KINDS)
  const setup = stretchSetupOf(m, elements)
  const axisName = setup?.axisName ?? null
  const parseRef = (v: string): SectionRef => (isWorldAxis(v) ? v : Number(v))
  const report = m.stretchPreview
  // The cut as it stands — following an arrow as it is dragged — or, while
  // it is left to go through the middle of the part, the preview's, which
  // has the middle worked out.
  const at = m.stretchAtAuto ? (report?.at ?? m.stretchAt) : m.stretchAt
  // Offered only where the part past the cut falls into more than one
  // piece — the legs of a U cut across — where picking one makes a
  // difference.
  const pieces = (report?.pieces ?? 0) > 1
  const piece = pieces && pickingPiece(m)
  const waiting = piece && !m.stretchPiece
  const outOfRound = setup && report ? featuresCut(elements, setup.settings.origin, setup.settings.dir, at, m.stretchAmount < 0 ? at - m.stretchAmount : at) : []
  const reachBefore = report ? report.extent.max - report.extent.min : null
  const reachAfter = report ? report.newExtent.max - report.newExtent.min : null

  return (
    <div className="group" data-test="stretch-tool">
      <div className="sec-head">
        局部拉伸
        <InfoDot title="局部拉伸">
          <p>
            沿指定方向於切面位置切開零件並向外推移，自動以截面拉伸填補間隙（例如拉長墊塊或拉開兩孔距而不改變孔徑）；輸入負值則切除對應厚度的區段並縮短零件。
          </p>
          <p>
            點擊零件或拖曳切面箭頭可調整切割位置，再於<b>延伸量</b>輸入拉長或縮短的距離。請避開圓孔等不應變形的特徵。
          </p>
        </InfoDot>
      </div>

      <label className="field">
        <span>拉伸方向</span>
        <select data-test="stretch-ref" value={String(m.stretchRef)} disabled={busy} onChange={(e) => m.setStretchRef(parseRef(e.target.value))}>
          <optgroup label="座標軸">
            {WORLD_AXES.map((a) => (
              <option key={a} value={a}>
                {a.toUpperCase()}
              </option>
            ))}
          </optgroup>
          {options.length > 0 && (
            <optgroup label="量測元素">
              {options.map((el) => (
                <option key={el.id} value={el.id}>
                  {el.name}
                </option>
              ))}
            </optgroup>
          )}
          {!isWorldAxis(m.stretchRef) && !options.some((el) => el.id === m.stretchRef) && (
            <option value={String(m.stretchRef)}>（原元素已刪除）</option>
          )}
        </select>
      </label>

      <NumberField
        label="延伸量"
        testId="stretch-amount"
        value={m.stretchAmount}
        step={0.1}
        min={-1e6}
        kind="length"
        disabled={busy}
        onCommit={m.setStretchAmount}
        hint="切割面以外區域向外推移的距離（輸入負值則切除對應厚度並縮短零件）。"
      />

      {pieces && (
        <label className="checkrow" data-test="stretch-piece">
          <input type="checkbox" checked={piece} disabled={busy} onChange={(e) => m.setStretchScope(e.target.checked ? 'piece' : 'all')} />
          <span>僅拉伸點選的分枝區段</span>
        </label>
      )}
      {waiting && (
        <p className="hint" data-test="stretch-pick-hint">
          請在零件上點擊要拉伸的分枝區段位置。
        </p>
      )}

      {report && axisName && (
        <div className="kv" data-test="stretch-cut">
          <span className="name">切面位置（{axisName}）</span>
          <b>{len.fmt(at, 2)}</b>
        </div>
      )}
      {report && axisName && reachBefore !== null && reachAfter !== null && (
        <div className="kv" data-test="stretch-reach">
          <span className="name">沿 {axisName} 總長</span>
          <b>
            {len.fmt(reachBefore, 2)} → {len.fmt(reachAfter, 2)}
          </b>
        </div>
      )}
      {outOfRound.length > 0 && (
        <p className="warnnote" data-test="stretch-features">
          {m.stretchAmount < 0 ? '切除區段經過' : '切面穿過'} {outOfRound.join('、')}：會導致特徵失圓變形，建議避開以維持原始尺寸。
        </p>
      )}
      {m.stretchError && (
        <p className="warnnote" data-test="stretch-error">
          {m.stretchError}
        </p>
      )}

      <button
        className="primary block"
        data-test="stretch-scan"
        data-confirm={1}
        disabled={!ready || busy || !report || m.stretchAmount === 0 || waiting}
        onClick={onStretch}
      >
        {m.editing ? (
          <>
            <span className="spinner" />
            拉伸中...
          </>
        ) : (
          '套用局部拉伸'
        )}
      </button>
      {ready && report && m.stretchAmount === 0 && !waiting && (
        <p className="hint" data-test="stretch-hint">
          切面已標示於零件上。點擊零件或拖曳切面箭頭調整位置，再輸入延伸量。
        </p>
      )}
    </div>
  )
}
