// SPDX-License-Identifier: AGPL-3.0-only
// Cut: the scan cut by a plane, one side taken off and the cut capped flat
// where the part was closed.

import { useShallow } from 'zustand/react/shallow'
import { isWorldAxis, SECTION_REF_KINDS, type SectionRef } from '../../../../src/core/section/frame'
import { useStore } from '../../../../src/state/store'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { providersFor } from '../../../../src/ui/RefSelect'
import { PlaneRefOptions } from '../../../../src/ui/SectionEditor'
import { cutPlaneOf } from '../../core/cutPlane'
import { type CutOutcome, useMeshTools } from '../../state/meshStore'
import { count } from '../meshFormat'

export function CutTool({ ready, busy, onCut }: { ready: boolean; busy: boolean; onCut: () => void }) {
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the cut preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      cutCap: s.cutCap,
      cutKeep: s.cutKeep,
      cutOffset: s.cutOffset,
      cutOffsetAuto: s.cutOffsetAuto,
      cutPreview: s.cutPreview,
      cutRef: s.cutRef,
      editing: s.editing,
      setCutCap: s.setCutCap,
      setCutKeep: s.setCutKeep,
      setCutOffset: s.setCutOffset,
      setCutRef: s.setCutRef,
    })),
  )
  const elements = useStore((s) => s.elements)
  const modelCenter = useStore((s) => s.modelCenter)
  const modelSize = useStore((s) => s.modelSize)
  const options = providersFor(['plane', 'axis'], elements, undefined, SECTION_REF_KINDS)
  const plane = cutPlaneOf(m.cutRef, m.cutOffset, m.cutOffsetAuto, m.cutKeep, elements, modelCenter, undefined, 2 * modelSize)
  const axisName = isWorldAxis(m.cutRef) ? m.cutRef.toUpperCase() : null
  const parseRef = (v: string): SectionRef => (isWorldAxis(v) ? v : Number(v))

  return (
    <div className="group" data-test="cut-tool">
      <div className="sec-head">
        平面切割
        <InfoDot title="平面切割掃描件">
          <p>
            以基準平面或元素切斷掃描件並移除一側（如切除轉盤底座或建立平坦列印底面）。勾選<b>切口補平封口</b>會自動封閉封閉截面；按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>

      <label className="field">
        <span>切割基準</span>
        <select
          data-test="cut-ref"
          value={String(m.cutRef)}
          disabled={busy}
          onChange={(e) => m.setCutRef(parseRef(e.target.value))}
        >
          <PlaneRefOptions options={options} />
          {!axisName && !options.some((el) => el.id === m.cutRef) && (
            <option value={String(m.cutRef)}>（原元素已刪除）</option>
          )}
        </select>
      </label>

      <NumberField
        label={axisName ?? '偏移距離'}
        testId="cut-offset"
        value={plane?.offset ?? m.cutOffset}
        step={0.1}
        min={-1e6}
        kind="length"
        disabled={busy || !plane}
        onCommit={m.setCutOffset}
        hint={
          axisName
            ? `切割平面所在的 ${axisName} 軸座標位置，預設通過零件中央。`
            : '切割平面沿參照元素方向自其中心移動的距離，預設通過零件中央。'
        }
      />

      <div className="field">
        <span>保留側</span>
        <div className="moderow" role="radiogroup" aria-label="保留側">
          {(['plus', 'minus'] as const).map((k) => (
            <button
              key={k}
              role="radio"
              aria-checked={m.cutKeep === k}
              className={m.cutKeep === k ? 'on' : undefined}
              data-test={`cut-keep-${k}`}
              disabled={busy}
              onClick={() => m.setCutKeep(k)}
              title={
                k === 'plus'
                  ? '保留正方向側'
                  : '保留負方向側'
              }
            >
              {`${k === 'plus' ? '+' : '−'}${axisName ?? ''} 側`}
            </button>
          ))}
        </div>
      </div>

      <label className="checkrow">
        <input
          type="checkbox"
          data-test="cut-cap"
          disabled={busy}
          checked={m.cutCap}
          onChange={(e) => m.setCutCap(e.target.checked)}
        />
        <span>切口補平封口</span>
        <InfoDot title="切口補平封口">
          <p>
            當切面完整穿過封閉區域時自動以平面封口；取消勾選則保留開放切口。
          </p>
        </InfoDot>
      </label>

      <button
        className="primary block"
        data-test="cut-scan"
        data-confirm={1}
        disabled={!ready || busy || !plane || m.cutPreview?.cuts === false}
        onClick={onCut}
      >
        {m.editing ? (
          <>
            <span className="spinner" />
            切割中...
          </>
        ) : (
          '執行切割'
        )}
      </button>
      {!plane && <p className="hint">請先選擇切割基準。</p>}
      {plane && ready && <CutOutcomeLine outcome={m.cutPreview} cap={m.cutCap} />}
    </div>
  )
}

/** What the cut shown on the part will do, said under the button. */
function CutOutcomeLine({ outcome, cap }: { outcome: CutOutcome | null; cap: boolean }) {
  if (!outcome) {
    return (
      <p className="hint">
        <span className="spinner" /> 正在計算切割預覽...
      </p>
    )
  }
  if (!outcome.cuts) {
    return (
      <p className="hint" data-test="cut-misses">
        切面未與零件相交或涵蓋整個零件 — 請調整切面位置。
      </p>
    )
  }
  if (!cap) return <p className="hint">預覽顯示切割後結果（切口保持開放）。</p>
  const bridged =
    outcome.bridged > 0 ? `，並自動橋接切口處 ${count(outcome.bridged)} 個破洞` : ''
  if (outcome.open === 0) {
    return (
      <p className="hint" data-test="cut-closes">
        預覽顯示切割後結果：切口已補平封口{bridged}。
      </p>
    )
  }
  return (
    <p className="hint" data-test="cut-open">
      掃描件於切面處為開放曲面，因此有 {count(outcome.open)} 段切口維持開放（以灰色標示）
      {outcome.capped > 0 ? `；其餘區域已補平封口${bridged}` : ''}。
    </p>
  )
}
