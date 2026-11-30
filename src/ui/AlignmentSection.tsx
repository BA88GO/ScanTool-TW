// SPDX-License-Identifier: AGPL-3.0-only
// The alignment group: the 3-2-1 datum editor, the manual move / rotate box,
// the Scale part box (ScaleBox), and the buttons that open them.

import { useMemo, useState } from 'react'
import {
  ALIGN_PICK_COUNT,
  axisIndex,
  manualRigid,
  type AxisDir,
} from '../core/alignment'
import type { Rigid } from '../core/deviation/rigid'
import { noTrueSize, type ScaleReference } from '../core/scanScale'
import type { RefRole } from '../core/elements/refs'
import {
  alignCenterOf,
  alignmentPreview,
  alignSlotPicks,
  useStore,
  type Element,
} from '../state/store'
import { InfoDot } from './InfoDot'
import { providersFor } from './RefSelect'
import { useLength } from '../app/useUnits'
import { ScaleBox } from './ScaleBox'

/** What the levelled direction becomes, said the way a person holds a part:
 *  which side of it the picked face is. The face's outward direction maps onto
 *  the signed axis — a bottom face faces down, so it lands on the floor plane.
 *  Ordered by how often each is what the user means. */
const FACE_CHOICES: { axis: AxisDir; label: string }[] = [
  { axis: 'z-', label: '底面 — 朝下 (−Z)' },
  { axis: 'z+', label: '頂面 — 朝上 (+Z)' },
  { axis: 'y-', label: '前面 — 朝向您 (−Y)' },
  { axis: 'y+', label: '後面 — 背向您 (+Y)' },
  { axis: 'x+', label: '右面 — 朝右 (+X)' },
  { axis: 'x-', label: '左面 — 朝左 (−X)' },
]

/** Which way the step-2 edge runs, in the same on-screen words. The stage's
 *  origin arrows show the same directions in the viewport. */
const EDGE_CHOICES: { axis: AxisDir; label: string }[] = [
  { axis: 'x+', label: '+X — 向右' },
  { axis: 'x-', label: '−X — 向左' },
  { axis: 'y+', label: '+Y — 向後' },
  { axis: 'y-', label: '−Y — 向前' },
  { axis: 'z+', label: '+Z — 向上' },
  { axis: 'z-', label: '−Z — 向下' },
]

/** Numbered heading of one alignment step. */
function StepHead({ n, text, optional }: { n: number; text: string; optional?: boolean }) {
  return (
    <div className="stephead">
      <span className="stepno">{n}</span>
      {text}
      {optional && <span className="step-opt">選填</span>}
    </div>
  )
}

/** The six inputs of the manual move / rotate box, in the order the values
 *  are stored. A move is a length, typed in the units shown. */
const MANUAL_FIELDS = [
  { key: 'mx', label: '平移 X', unit: 'length' },
  { key: 'my', label: '平移 Y', unit: 'length' },
  { key: 'mz', label: '平移 Z', unit: 'length' },
  { key: 'rx', label: '繞 X 軸旋轉', unit: '°' },
  { key: 'ry', label: '繞 Y 軸旋轉', unit: '°' },
  { key: 'rz', label: '繞 Z 軸旋轉', unit: '°' },
] as const

/** One alignment slot: an existing element, or the option to fill the slot by
 *  clicking points straight on the scan. */
function AlignSelect({
  label,
  roles,
  value,
  picks,
  need,
  picking,
  elements,
  testId,
  onChange,
  onPick,
}: {
  label: string
  roles: readonly RefRole[]
  value: number | null
  /** Points already picked for this slot. */
  picks: number
  /** Points a pick-fill needs. */
  need: number
  picking: boolean
  elements: Element[]
  testId: string
  onChange: (id: number | null) => void
  onPick: () => void
}) {
  const options = providersFor(roles, elements)
  const selectValue = picking
    ? '__pick__'
    : value !== null
      ? String(value)
      : picks >= need
        ? '__picked__'
        : ''
  return (
    <label className="field">
      <span>{label}</span>
      <select
        data-test={testId}
        value={selectValue}
        onChange={(e) => {
          if (e.target.value === '__pick__') onPick()
          else if (e.target.value !== '__picked__')
            onChange(e.target.value === '' ? null : Number(e.target.value))
        }}
      >
        <option value="">請選擇...</option>
        {picks >= need && !picking && (
          <option value="__picked__">
            {need === 1 ? '已選取 1 點 ✓' : `已選取 ${need} 點 ✓`}
          </option>
        )}
        {options.map((el) => (
          <option key={el.id} value={el.id}>
            {el.name}
          </option>
        ))}
        <option value="__pick__">
          {picking
            ? `選取中 — 已選取 ${picks} / ${need} 點...`
            : `+ 在掃描件上選取 ${need} 點...`}
        </option>
      </select>
    </label>
  )
}

export function AlignmentSection({
  onAutoAlign,
  onAlignSymmetry,
  onStartAlignment,
  onApplyAlignment,
  onApplyManual,
  onResetAlignment,
  scaleRefusal,
  onApplyScale,
}: {
  /** Ask the scan for a proposal and open the editor on it. */
  onAutoAlign: () => void
  /** Settle the pose being set up on the scan's own symmetry plane. */
  onAlignSymmetry: () => void
  onStartAlignment: () => void
  /** Bake the computed datum alignment into the part. */
  onApplyAlignment: (m: Rigid) => void
  /** Bake a typed-in move / rotate into the part. */
  onApplyManual: (m: Rigid) => void
  onResetAlignment: () => void
  /** Why the scan cannot be scaled now, or null. */
  scaleRefusal: () => string | null
  /** Scale the scan to its true size. */
  onApplyScale: (factor: number, references: ScaleReference[]) => void
}) {
  const fileName = useStore((s) => s.fileName)
  const busy = useStore((s) => s.busy)
  const elements = useStore((s) => s.elements)
  const modelSize = useStore((s) => s.modelSize)
  const alignDraft = useStore((s) => s.alignDraft)
  const appliedAlignment = useStore((s) => s.appliedAlignment)
  const cancelAlignment = useStore((s) => s.cancelAlignment)
  const setAlignmentRef = useStore((s) => s.setAlignmentRef)
  const setAlignmentAxis = useStore((s) => s.setAlignmentAxis)
  const beginAlignmentPick = useStore((s) => s.beginAlignmentPick)
  const undoAlignmentPick = useStore((s) => s.undoAlignmentPick)
  const scaleDraft = useStore((s) => s.scaleDraft)
  const scanScale = useStore((s) => s.scanScale)
  const startScale = useStore((s) => s.startScale)
  // Read on every draw: what refuses a scale lives in several stores.
  const refusal = scaleDraft ? scaleRefusal() : null
  const noSize = fileName ? noTrueSize(fileName, 2 * modelSize, scanScale !== null) : null

  // The manual move / rotate box: six typed-in numbers, NaN while a field is
  // empty. Purely local — it needs no viewport interaction.
  // Held as typed — the moves in the units shown — and turned into
  // millimetres when applied.
  const [manual, setManual] = useState<number[] | null>(null)
  const len = useLength()
  const manualNums = manual?.map((v) => (Number.isFinite(v) ? v : 0)) ?? null
  const manualIdentity = manualNums === null || manualNums.every((v) => v === 0)

  // The transform the alignment being set up would apply, or why it cannot be
  // computed yet — the same reading the viewport is previewing the part with.
  // Memoised for the same reason as the dimensions: it is a whole datum
  // alignment, recomputed only when one of its inputs actually moves.
  const centerOf = useStore(alignCenterOf)
  const { preview: alignReady, error: alignError } = useMemo(
    () =>
      alignDraft
        ? alignmentPreview(alignDraft, elements, modelSize, centerOf)
        : { preview: null, error: null },
    [alignDraft, elements, modelSize, centerOf],
  )

  return (
    <div className="group">
      <div className="sec-head">
        座標對齊
        <InfoDot title="座標對齊">
          <p>
            設定零件的 X、Y、Z 座標軸與原點位置。未對齊前，掃描件會停留在掃描儀匯出的任意姿態，高度與軸向偏移將無從對應。
          </p>
          <p>
            <b>自動對齊</b>會分析掃描件主要平面、圓柱軸向與擺放底面，自動預填 3-2-1 基準並即時預覽。
          </p>
          <p>
            <b>3-2-1 基準對齊</b>可依序指定基準面、方向軸與原點，支援選用已擬合元素或直接在掃描件上點選。
          </p>
          <p>
            <b>套用對稱面</b>會將零件的對稱平面對齊至最接近的座標基準面並歸零原點。
          </p>
          <p>
            <b>數值平移／旋轉</b>與<b>縮放零件比例</b>可用於精確輸入座標變換或校正攝影測量模型的真實尺寸。
          </p>
        </InfoDot>
      </div>
      {alignDraft === null && scaleDraft !== null ? (
        <ScaleBox refusal={refusal} onApply={onApplyScale} />
      ) : alignDraft === null && manual !== null ? (
        <div className="draftbox">
          <div className="sec-head">
            數值平移／旋轉
            <InfoDot title="數值平移／旋轉">
              <p>
                沿全域座標軸輸入平移距離 ({len.word()}) 與旋轉角度 (°)。
              </p>
              <p>
                系統會先繞原點依序旋轉 X、Y、Z，再執行平移。
              </p>
            </InfoDot>
          </div>
          {MANUAL_FIELDS.map((f, i) => (
            <label className="field" key={f.key}>
              <span>
                {f.label} ({f.unit === 'length' ? len.word() : f.unit})
              </span>
              <input
                type="number"
                step="any"
                data-test={`manual-${f.key}`}
                value={Number.isFinite(manual[i]) ? manual[i] : ''}
                onChange={(e) =>
                  setManual(
                    manual.map((v, j) =>
                      j === i ? (e.target.value === '' ? NaN : Number(e.target.value)) : v,
                    ),
                  )
                }
              />
            </label>
          ))}
          <button
            className="primary block"
            data-test="apply-manual"
            disabled={manualIdentity || busy}
            onClick={() => {
              if (!manualNums) return
              onApplyManual(
                manualRigid(
                  [len.fromDisplay(manualNums[0]), len.fromDisplay(manualNums[1]), len.fromDisplay(manualNums[2])],
                  [manualNums[3], manualNums[4], manualNums[5]],
                ),
              )
              setManual(null)
            }}
          >
            套用移動
          </button>
          <div className="toolrow">
            <button data-test="cancel-manual" onClick={() => setManual(null)}>
              取消
            </button>
          </div>
        </div>
      ) : alignDraft === null ? (
        <>
          <button
            className="block"
            data-test="auto-align"
            disabled={!fileName || busy}
            onClick={onAutoAlign}
          >
            自動對齊
          </button>
          <button
            className="block"
            data-test="start-alignment"
            disabled={!fileName || busy}
            onClick={onStartAlignment}
          >
            3-2-1 基準對齊
          </button>
          <button
            className="block"
            data-test="start-manual"
            disabled={!fileName || busy}
            onClick={() => setManual([NaN, NaN, NaN, NaN, NaN, NaN])}
          >
            數值平移／旋轉
          </button>
          <button
            className="block"
            data-test="start-scale"
            disabled={!fileName || busy}
            onClick={() => {
              setManual(null)
              startScale()
            }}
          >
            縮放零件比例
          </button>
          {noSize && (
            <p className="hint" data-test="scale-size-note">
              {noSize.why === 'meshroom'
                ? '此檔案疑似來自攝影測量（Meshroom），可能不含真實物理尺寸。'
                : `此掃描件跨距為 ${len.fmt(2 * modelSize, 3)}，尺寸偏${noSize.why === 'small' ? '小' : '大'}，單位可能不正確。`}
              請使用實測長度進行比例校正。
            </p>
          )}
          {scanScale && (
            <p className="hint" data-test="scale-record">
              已縮放 ×{+scanScale.factor.toPrecision(6)}
              {scanScale.references.length > 0 && `（依據：${scanScale.references.map((r) => r.label).join('、')}）`}。
            </p>
          )}
          {appliedAlignment !== null && (
            <button
              className="block"
              data-test="reset-alignment"
              disabled={busy}
              onClick={onResetAlignment}
            >
              重置對齊
            </button>
          )}
        </>
      ) : (
        <div className="draftbox">
          <div className="sec-head">
            3-2-1 基準對齊
            <InfoDot title="3-2-1 基準對齊">
              <p>
                共三個步驟，僅第一步為必填。調整過程會在 3D 視窗即時預覽，按下<b>確認對齊</b>後才會套用。
              </p>
              <p>
                <b>1 · 基準平面</b> — 選用已量測的平面或圓柱，或在零件表面點選 3 點，並指定該面朝向。
              </p>
              <p>
                <b>2 · 基準方向</b> — 選用平面、圓柱或在邊緣點選 2 點，固定零件在平面上的旋轉角度。
              </p>
              <p>
                <b>3 · 移動原點</b> — 指定設為 X0 Y0 Z0 的角點或特徵。
              </p>
            </InfoDot>
          </div>
          {alignDraft.proposal && (
            <p className="hint" data-test="align-proposal">
              {alignDraft.proposal}
            </p>
          )}
          <StepHead n={1} text="設定基準平面" />
          <AlignSelect
            label="基準面"
            roles={['plane', 'axis']}
            value={alignDraft.primary}
            picks={alignDraft.primaryPicks.length}
            need={ALIGN_PICK_COUNT.primary}
            picking={alignDraft.pickSlot === 'primary'}
            elements={elements}
            testId="align-primary"
            onChange={(id) => setAlignmentRef('primary', id)}
            onPick={() => beginAlignmentPick('primary')}
          />
          <label className="field">
            <span>該面為零件的</span>
            <select
              data-test="align-primary-axis"
              value={alignDraft.primaryAxis}
              onChange={(e) => setAlignmentAxis('primary', e.target.value as AxisDir)}
            >
              {FACE_CHOICES.map((c) => (
                <option key={c.axis} value={c.axis}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <StepHead n={2} text="對齊方向軸" optional />
          <AlignSelect
            label="方向基準"
            roles={['plane', 'axis']}
            value={alignDraft.secondary}
            picks={alignDraft.secondaryPicks.length}
            need={ALIGN_PICK_COUNT.secondary}
            picking={alignDraft.pickSlot === 'secondary'}
            elements={elements.filter((e) => e.id !== alignDraft.primary)}
            testId="align-secondary"
            onChange={(id) => setAlignmentRef('secondary', id)}
            onPick={() => beginAlignmentPick('secondary')}
          />
          {(alignDraft.secondary !== null || alignDraft.secondaryPicks.length > 0) && (
            <label className="field">
              <span>指向方向</span>
              <select
                data-test="align-secondary-axis"
                value={alignDraft.secondaryAxis}
                onChange={(e) => setAlignmentAxis('secondary', e.target.value as AxisDir)}
              >
                {EDGE_CHOICES.filter(
                  (c) => axisIndex(c.axis) !== axisIndex(alignDraft.primaryAxis),
                ).map((c) => (
                  <option key={c.axis} value={c.axis}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <StepHead n={3} text="移動至原點" optional />
          <AlignSelect
            label="原點位置"
            roles={['point']}
            value={alignDraft.origin}
            picks={alignDraft.originPicks.length}
            need={ALIGN_PICK_COUNT.origin}
            picking={alignDraft.pickSlot === 'origin'}
            elements={elements}
            testId="align-origin"
            onChange={(id) => setAlignmentRef('origin', id)}
            onPick={() => beginAlignmentPick('origin')}
          />

          {/* The pose itself is previewed on the part, against the coordinate
              planes — the panel only has to speak up when the chosen datums
              cannot make an alignment at all. */}
          {alignError && (
            <p className="alarmtext" data-test="align-error">
              {alignError}
            </p>
          )}

          <button
            className="block"
            data-test="align-symmetry"
            disabled={busy || alignDraft.pickSlot !== null}
            title="搜尋掃描件的對稱平面並將其對齊至最接近的座標平面與原點"
            onClick={onAlignSymmetry}
          >
            套用對稱面
          </button>
          <button
            className="primary block"
            data-test="apply-alignment"
            data-confirm={1}
            disabled={!alignReady || busy}
            onClick={() => alignReady && onApplyAlignment(alignReady.rigid)}
          >
            確認對齊
          </button>
          <div className="toolrow">
            {alignDraft.pickSlot !== null && (
              <button
                data-test="align-undo-pick"
                disabled={alignSlotPicks(alignDraft, alignDraft.pickSlot).length === 0}
                onClick={undoAlignmentPick}
              >
                復原上一點
              </button>
            )}
            <button data-test="cancel-alignment" onClick={cancelAlignment}>
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
