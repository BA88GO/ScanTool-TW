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
import { useT } from '../i18n'

/** What the levelled direction becomes, said the way a person holds a part:
 *  which side of it the picked face is. The face's outward direction maps onto
 *  the signed axis — a bottom face faces down, so it lands on the floor plane.
 *  Ordered by how often each is what the user means. */
const FACE_CHOICES: { axis: AxisDir; labelKey: string }[] = [
  { axis: 'z-', labelKey: 'coord.align.faceZMinus' },
  { axis: 'z+', labelKey: 'coord.align.faceZPlus' },
  { axis: 'y-', labelKey: 'coord.align.faceYMinus' },
  { axis: 'y+', labelKey: 'coord.align.faceYPlus' },
  { axis: 'x+', labelKey: 'coord.align.faceXPlus' },
  { axis: 'x-', labelKey: 'coord.align.faceXMinus' },
]

/** Which way the step-2 edge runs, in the same on-screen words. The stage's
 *  origin arrows show the same directions in the viewport. */
const EDGE_CHOICES: { axis: AxisDir; labelKey: string }[] = [
  { axis: 'x+', labelKey: 'coord.align.edgeXPlus' },
  { axis: 'x-', labelKey: 'coord.align.edgeXMinus' },
  { axis: 'y+', labelKey: 'coord.align.edgeYPlus' },
  { axis: 'y-', labelKey: 'coord.align.edgeYMinus' },
  { axis: 'z+', labelKey: 'coord.align.edgeZPlus' },
  { axis: 'z-', labelKey: 'coord.align.edgeZMinus' },
]

/** Numbered heading of one alignment step. */
function StepHead({ n, text, optional }: { n: number; text: string; optional?: boolean }) {
  const { t } = useT()
  return (
    <div className="stephead">
      <span className="stepno">{n}</span>
      {text}
      {optional && <span className="step-opt">{t('coord.align.optional')}</span>}
    </div>
  )
}

/** The six inputs of the manual move / rotate box, in the order the values
 *  are stored. A move is a length, typed in the units shown. */
const MANUAL_FIELDS = [
  { key: 'mx', labelKey: 'coord.align.moveX', unit: 'length' },
  { key: 'my', labelKey: 'coord.align.moveY', unit: 'length' },
  { key: 'mz', labelKey: 'coord.align.moveZ', unit: 'length' },
  { key: 'rx', labelKey: 'coord.align.rotX', unit: '°' },
  { key: 'ry', labelKey: 'coord.align.rotY', unit: '°' },
  { key: 'rz', labelKey: 'coord.align.rotZ', unit: '°' },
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
  const { t } = useT()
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
        <option value="">{t('coord.common.selectPlaceholder')}</option>
        {picks >= need && !picking && (
          <option value="__picked__">
            {need === 1 ? t('coord.align.pickedOne') : t('coord.align.pickedMany', { need })}
          </option>
        )}
        {options.map((el) => (
          <option key={el.id} value={el.id}>
            {el.name}
          </option>
        ))}
        <option value="__pick__">
          {picking
            ? t('coord.align.pickingProgress', { picks, need })
            : t('coord.align.pickOnScan', { need })}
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
  const { t } = useT()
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
  const [collapsed, setCollapsed] = useState(true)
  const isOpen = !collapsed || alignDraft !== null || scaleDraft !== null || manual !== null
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
      <div className={isOpen ? 'sec-head sec-head-collapsible open' : 'sec-head sec-head-collapsible'}>
        <button
          type="button"
          className={isOpen ? 'sec-head-toggle open' : 'sec-head-toggle'}
          data-test="alignment-toggle"
          aria-expanded={isOpen}
          onClick={() => setCollapsed((v) => !v)}
        >
          <span>{t('coord.align.header')}</span>
          <span className="sec-head-caret" aria-hidden="true">
            {isOpen ? t('coord.common.collapse') : t('coord.common.expand')}
          </span>
        </button>
        <InfoDot title={t('coord.align.infoTitle')}>
          <p>{t('coord.align.infoP1')}</p>
          <p>
            <b>{t('coord.align.autoAlign')}</b>
            {t('coord.align.infoP2')}
          </p>
          <p>
            <b>{t('coord.align.datumAlign')}</b>
            {t('coord.align.infoP3')}
          </p>
          <p>
            <b>{t('coord.align.applySymmetry')}</b>
            {t('coord.align.infoP4')}
          </p>
          <p>
            <b>{t('coord.align.manualMove')}</b>
            {t('coord.align.infoAnd')}
            <b>{t('coord.align.scalePart')}</b>
            {t('coord.align.infoP5')}
          </p>
        </InfoDot>
      </div>
      {isOpen && (alignDraft === null && scaleDraft !== null ? (
        <ScaleBox refusal={refusal} onApply={onApplyScale} />
      ) : alignDraft === null && manual !== null ? (
        <div className="draftbox">
          <div className="sec-head">
            {t('coord.align.manualMove')}
            <InfoDot title={t('coord.align.manualMove')}>
              <p>{t('coord.align.manualInfoP1', { unit: len.word() })}</p>
              <p>{t('coord.align.manualInfoP2')}</p>
            </InfoDot>
          </div>
          {MANUAL_FIELDS.map((f, i) => (
            <label className="field" key={f.key}>
              <span>
                {t(f.labelKey)} ({f.unit === 'length' ? len.word() : f.unit})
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
            {t('coord.align.applyMove')}
          </button>
          <div className="toolrow">
            <button data-test="cancel-manual" onClick={() => setManual(null)}>
              {t('coord.common.cancel')}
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
            {t('coord.align.autoAlign')}
          </button>
          <button
            className="block"
            data-test="start-alignment"
            disabled={!fileName || busy}
            onClick={onStartAlignment}
          >
            {t('coord.align.datumAlign')}
          </button>
          <button
            className="block"
            data-test="start-manual"
            disabled={!fileName || busy}
            onClick={() => setManual([NaN, NaN, NaN, NaN, NaN, NaN])}
          >
            {t('coord.align.manualMove')}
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
            {t('coord.align.scalePart')}
          </button>
          {noSize && (
            <p className="hint" data-test="scale-size-note">
              {noSize.why === 'meshroom'
                ? t('coord.align.scaleMeshroom')
                : t('coord.align.scaleSpanWarn', {
                    span: len.fmt(2 * modelSize, 3),
                    sizeWord: noSize.why === 'small' ? t('coord.align.sizeSmall') : t('coord.align.sizeLarge'),
                  })}
              {t('coord.align.scaleCalibrateHint')}
            </p>
          )}
          {scanScale && (
            <p className="hint" data-test="scale-record">
              {t('coord.align.scaledRecord', {
                factor: +scanScale.factor.toPrecision(6),
                refs:
                  scanScale.references.length > 0
                    ? t('coord.align.scaledRefs', {
                        list: scanScale.references.map((r) => r.label).join(t('coord.common.listSep')),
                      })
                    : '',
              })}
            </p>
          )}
          {appliedAlignment !== null && (
            <button
              className="block"
              data-test="reset-alignment"
              disabled={busy}
              onClick={onResetAlignment}
            >
              {t('coord.align.resetAlign')}
            </button>
          )}
        </>
      ) : (
        <div className="draftbox">
          <div className="sec-head">
            {t('coord.align.datumAlign')}
            <InfoDot title={t('coord.align.datumAlign')}>
              <p>
                {t('coord.align.datumInfoP1A')}
                <b>{t('coord.align.confirmAlign')}</b>
                {t('coord.align.datumInfoP1B')}
              </p>
              <p>
                <b>{t('coord.align.datumInfoS1Title')}</b>
                {t('coord.align.datumInfoS1Body')}
              </p>
              <p>
                <b>{t('coord.align.datumInfoS2Title')}</b>
                {t('coord.align.datumInfoS2Body')}
              </p>
              <p>
                <b>{t('coord.align.datumInfoS3Title')}</b>
                {t('coord.align.datumInfoS3Body')}
              </p>
            </InfoDot>
          </div>
          {alignDraft.proposal && (
            <p className="hint" data-test="align-proposal">
              {alignDraft.proposal}
            </p>
          )}
          <StepHead n={1} text={t('coord.align.step1')} />
          <AlignSelect
            label={t('coord.align.primaryLabel')}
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
            <span>{t('coord.align.primaryAxisLabel')}</span>
            <select
              data-test="align-primary-axis"
              value={alignDraft.primaryAxis}
              onChange={(e) => setAlignmentAxis('primary', e.target.value as AxisDir)}
            >
              {FACE_CHOICES.map((c) => (
                <option key={c.axis} value={c.axis}>
                  {t(c.labelKey)}
                </option>
              ))}
            </select>
          </label>
          <StepHead n={2} text={t('coord.align.step2')} optional />
          <AlignSelect
            label={t('coord.align.secondaryLabel')}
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
              <span>{t('coord.align.secondaryAxisLabel')}</span>
              <select
                data-test="align-secondary-axis"
                value={alignDraft.secondaryAxis}
                onChange={(e) => setAlignmentAxis('secondary', e.target.value as AxisDir)}
              >
                {EDGE_CHOICES.filter(
                  (c) => axisIndex(c.axis) !== axisIndex(alignDraft.primaryAxis),
                ).map((c) => (
                  <option key={c.axis} value={c.axis}>
                    {t(c.labelKey)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <StepHead n={3} text={t('coord.align.step3')} optional />
          <AlignSelect
            label={t('coord.align.originLabel')}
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
            title={t('coord.align.symmetryTitle')}
            onClick={onAlignSymmetry}
          >
            {t('coord.align.applySymmetry')}
          </button>
          <button
            className="primary block"
            data-test="apply-alignment"
            data-confirm={1}
            disabled={!alignReady || busy}
            onClick={() => alignReady && onApplyAlignment(alignReady.rigid)}
          >
            {t('coord.align.confirmAlign')}
          </button>
          <div className="toolrow">
            {alignDraft.pickSlot !== null && (
              <button
                data-test="align-undo-pick"
                disabled={alignSlotPicks(alignDraft, alignDraft.pickSlot).length === 0}
                onClick={undoAlignmentPick}
              >
                {t('coord.align.undoPick')}
              </button>
            )}
            <button data-test="cancel-alignment" onClick={cancelAlignment}>
              {t('coord.common.cancel')}
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
