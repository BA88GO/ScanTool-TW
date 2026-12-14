// SPDX-License-Identifier: AGPL-3.0-only
// The fields the Reverse engineer panel's boxes are built from: a number
// that takes an expression, a point as three numbers, the profiles picked,
// the body operation, the preview's line and the live map's row, and the
// key that brings a STEP file in.

import { useLength } from '../../../src/app/useUnits'
import type { Vec3 } from '../../../src/core/types'
import { useT } from '../../../src/i18n'
import { useStore } from '../../../src/state/store'
import { InfoDot } from '../../../src/ui/InfoDot'
import { NumberField } from '../../../src/ui/NumberField'
import { relationWords } from '../core/autoConstrain'
import type { FeatureResult } from '../core/buildTypes'
import type { ParameterKind } from '../core/expression'
import type { SketchFeature, StepFileRef } from '../core/features'
import { LIVE_MAP_MIN_RANGE_MM } from '../core/liveMap'
import { type NominalKind, nominalOf, nominalText } from '../core/nominal'
import { MOVE_AXIS_COLORS } from '../core/preview'
import { findRegions } from '../core/regions'
import { HAIR_MM } from '../core/stepsBetween'
import { stepLines } from '../core/stepWords'
import { useRePrefs } from '../state/rePrefs'
import { type PreviewInfo, useReverse } from '../state/reStore'
import { ExprInput } from './ExprInput'
import { formatCadErrorZh } from './formatCadErrorZh'
import { lenBare, lenShort } from './reLength'
import { type ReactNode, useMemo, useRef } from 'react'

/** The key beside a picker's count that lets every pick go, to pick
 *  again from nothing — a click on a picked face or edge lets that one go. */
/** A key that opens a STEP file: read as text — a STEP file is one —
 *  kept in the store once, and handed on as the reference an Import holds
 *  it by. A file that does not begin as a STEP file is refused by name. */
export function StepFileKey({ testId, title, disabled, onFile, children }: { testId: string; title: string; disabled?: boolean; onFile: (file: StepFileRef) => void; children: ReactNode }) {
  const input = useRef<HTMLInputElement | null>(null)
  const take = async (file: File | undefined) => {
    if (!file) return
    const text = await file.text()
    if (!/^\s*ISO-10303-21\s*;/.test(text.slice(0, 256))) {
      useStore.getState().setError(`${file.name} is not a STEP file — it does not begin as one (ISO-10303-21).`)
      return
    }
    onFile(useReverse.getState().addStepFile(file.name, text))
  }
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".step,.stp"
        hidden
        data-test={`${testId}-file`}
        onChange={(e) => {
          void take(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      <button data-test={testId} disabled={disabled} title={title} onClick={() => input.current?.click()}>
        {children}
      </button>
    </>
  )
}

/** Three numbers along X, Y and Z in one row — a Move's distances or its
 *  angles — each an expression over the parameters kept under its own slot
 *  (`translate.x`), its field edged in its axis's colour as the gizmo's
 *  arrow and ring are. */
export function XyzField({ label, unit, kind, slot, value, testId, hint, onCommit }: { label: string; unit?: string; kind: ParameterKind; slot: string; value: Vec3; testId: string; hint: string; onCommit: (axis: number, v: number) => void }) {
  const exprs = useReverse((s) => s.featureDraft?.exprs)
  const len = useLength()
  // A length's label carries the display unit's word; its fields take it.
  const word = kind === 'length' ? len.word() : (unit ?? '')
  return (
    <div className="field">
      <span>
        {label}, {word}
        <InfoDot title={label}>
          <p>{hint}</p>
        </InfoDot>
      </span>
      <span className="re-xyz re-axes">
        {[0, 1, 2].map((i) => {
          const path = `${slot}.${'xyz'[i]}`
          return (
            <span key={i} className="re-axis" style={{ borderColor: MOVE_AXIS_COLORS[i] }} title={'XYZ'[i]}>
              <ExprInput
                value={value[i]}
                expr={exprs?.[path]}
                kind={kind}
                unit=""
                places={kind === 'angle' ? 2 : 3}
                testId={`${testId}-${'xyz'[i]}`}
                onCommit={(v, e) => {
                  onCommit(i, v)
                  useReverse.getState().setDraftExpr(path, e)
                }}
              />
            </span>
          )
        })}
      </span>
    </div>
  )
}

export function ClearPicks({ kind }: { kind: string }) {
  const { t } = useT()
  return (
    <button className="clearpicks" data-test={`${kind}-clear-picks`} title={t('rev.fields.clearPicksTitle')} onClick={() => useReverse.getState().clearDraftPicks()}>
      {t('rev.fields.clear')}
    </button>
  )
}

/** The regions of a sketch, found once per sketch object. */
export function useRegionCount(sketch: SketchFeature | undefined): number {
  return useMemo(() => (sketch ? findRegions(sketch.sketch).length : 0), [sketch])
}

/** The profiles row of an extrude or a revolve: how many of the sketch's
 *  regions are picked, the key that takes them all, and the reminder that
 *  the pick is made in the viewport. */
export function ProfilesField({ picked, found, testPrefix }: { picked: number; found: number; testPrefix: string }) {
  const { t } = useT()
  const re = useReverse
  const all = found > 0 && picked === found
  return (
    <>
      <div className="field">
        <span>
          {t('rev.fields.profiles')}
          <InfoDot title={t('rev.fields.profiles')}>
            <p>
              {t('rev.fields.profilesInfo')}
            </p>
          </InfoDot>
        </span>
        <span className="unitfield">
          <b data-test={`${testPrefix}-profiles`} style={{ fontSize: 12 }}>
            {t('rev.fields.pickedOf', { picked, found })}
          </b>
          <button data-test={`${testPrefix}-all-regions`} disabled={found === 0} title={all ? t('rev.fields.pickNoneTitle') : t('rev.fields.pickAllTitle')} onClick={() => re.getState().pickAllDraftRegions()}>
            {all ? t('rev.fields.none') : t('rev.fields.all')}
          </button>
        </span>
      </div>
      {picked === 0 && <p className="hint">{found === 0 ? t('rev.fields.noClosedRegion') : t('rev.fields.clickRegionHint')}</p>}
    </>
  )
}

/** What the ghost in the viewport says about the feature so far. */
export function PreviewLine({ preview, testPrefix }: { preview: PreviewInfo; testPrefix: string }) {
  const { t, lang } = useT()
  const len = useLength()
  const vol = preview.status === 'ok' ? len.vol(preview.volume, 1) : ''
  const cadErr = (msg: string | null | undefined) => (lang === 'en' ? (msg ?? '') : formatCadErrorZh(msg))
  return (
    <p className={'hint' + (preview.status === 'failed' ? ' warn' : '')} data-test={`${testPrefix}-preview`}>
      {preview.status === 'idle' &&
        (testPrefix === 'surface'
          ? t('rev.fields.preview.idleSurface')
          : testPrefix === 'network'
            ? t('rev.fields.preview.idleNetwork')
          : testPrefix === 'move-body'
            ? t('rev.fields.preview.idleMoveBody')
            : testPrefix === 'import'
              ? t('rev.fields.preview.idleImport')
              : t('rev.fields.preview.idleDefault'))}
      {preview.status === 'building' && (
        <>
          <span className="spinner" /> {testPrefix === 'import' ? t('rev.fields.preview.readingFile') : t('rev.fields.preview.buildingPreview')}
        </>
      )}
      {preview.status === 'ok' &&
        preview.trim &&
        (preview.trim.closed
          ? t('rev.fields.preview.trimClosed', { kept: preview.trim.kept, faces: preview.trim.faces, vol })
          : t('rev.fields.preview.trimOpen', { kept: preview.trim.kept, faces: preview.trim.faces, open: preview.trim.openEdges.length }))}
      {preview.status === 'ok' && preview.surface?.shape && (
        <span data-test="surface-held">
          {t('rev.fields.preview.surfaceSigma', {
            shape: preview.surface.shape === 'plane' ? t('rev.fields.preview.plane') : t('rev.fields.preview.cylinderRadius', { radius: len.fmt(preview.surface.radius ?? NaN, 3) }),
            rms: len.fmt(preview.surface.rms, 3),
            points: preview.surface.points.toLocaleString('en-US'),
          })}
          {preview.surface.relations && preview.surface.relations.length > 0
            ? t('rev.fields.preview.surfaceHeld', {
                rmsFree: len.fmt(preview.surface.rmsFree ?? 0, 3),
                details: preview.surface.relations
                  .map((r) =>
                    r.relation === 'on' && r.shiftMm !== undefined
                      ? t('rev.fields.preview.surfaceRelShift', { words: relationWords(preview.surface!.shape!, r.relation, r.refKind), name: r.name, shift: len.fmt(r.shiftMm, 2), tilt: r.tiltDeg.toFixed(2) })
                      : t('rev.fields.preview.surfaceRel', { words: relationWords(preview.surface!.shape!, r.relation, r.refKind), name: r.name, tilt: r.tiltDeg.toFixed(2) }),
                  )
                  .join(t('rev.fields.preview.relSep')),
              })
            : t('rev.fields.preview.surfaceHeldNone')}
        </span>
      )}
      {preview.status === 'ok' &&
        preview.surface &&
        !preview.surface.shape &&
        t('rev.fields.preview.surfaceFreeform', {
          rms: len.fmt(preview.surface.rms, 3),
          max: len.fmt(preview.surface.max, 3),
          u: preview.surface.net.u,
          v: preview.surface.net.v,
          points: preview.surface.points.toLocaleString('en-US'),
        })}
      {preview.status === 'ok' && preview.sheetFaces !== undefined && t('rev.fields.preview.sheetFaces', { count: preview.sheetFaces })}
      {preview.status === 'ok' &&
        preview.network &&
        (preview.failure
          ? t('rev.fields.preview.errorPrefix', { msg: cadErr(preview.failure.message) })
          : preview.network.closed
            ? t('rev.fields.preview.networkClosed', { vol })
            : t('rev.fields.preview.networkOpen'))}
      {preview.status === 'ok' &&
        !preview.surface &&
        !preview.trim &&
        !preview.network &&
        preview.sheetFaces === undefined &&
        (testPrefix === 'import'
          ? preview.closed
            ? t('rev.fields.preview.importSolid', { vol })
            : t('rev.fields.preview.importSolidOpen', { vol })
          : preview.closed
            ? t('rev.fields.preview.previewSolid', { vol })
            : preview.failure
              ? t('rev.fields.preview.previewOpenErr', { vol, msg: cadErr(preview.failure.message) })
              : t('rev.fields.preview.previewOpen', { vol }))}
      {preview.status === 'failed' && cadErr(preview.message)}
    </p>
  )
}

/** What the last build said was wrong with the feature in the box — why it
 *  failed, or what it built with a warning, the steps a join left a short
 *  line each (their full sentence on hover). Its row only marks it. Held
 *  from when the box opened: the part is built without the feature while
 *  it is open, and its result goes with that build. */
export function BuildSays({ featureId }: { featureId: number | undefined }) {
  const { t, lang } = useT()
  const live = useReverse((s) => (featureId !== undefined ? s.results[featureId] : undefined))
  const features = useReverse((s) => s.features)
  const len = useLength()
  const held = useRef<{ id: number | undefined; result: FeatureResult | undefined }>({ id: undefined, result: undefined })
  if (held.current.id !== featureId) held.current = { id: featureId, result: live }
  else if (live) held.current.result = live
  const r = held.current.result
  const steps = useMemo(
    () => (r?.status === 'ok' && r.stepsBetween?.length ? stepLines(r.stepsBetween, features, { len: (mm, places) => lenShort(mm, len.units, places), bare: (mm, places) => lenBare(mm, len.units, places) }) : null),
    [r, features, len.units],
  )
  if (!r) return null
  if (r.status === 'failed')
    return (
      <p className="hint warn says" data-test="feature-error">
        {lang === 'en' ? (r.message ?? t('rev.fields.failedToBuild')) : formatCadErrorZh(r.message)}
      </p>
    )
  const own = steps ? r.ownWarning : r.warning
  if (!own && !steps) return null
  return (
    <div className="says" data-test="feature-says">
      {own && (
        <p className="hint warn" data-test="feature-warning">
          {lang === 'en' ? own : formatCadErrorZh(own)}
        </p>
      )}
      {steps && (
        <div className="hint warn" data-test="feature-steps">
          {t('rev.fields.stepsBetween')}
          <ul>
            {steps.lines.map((l) => (
              <li key={l.text} title={l.full}>
                {l.text}
              </li>
            ))}
          </ul>
          {steps.more > 0 && (
            <span>
              {steps.hairs > 0
                ? steps.hairs === steps.more
                  ? t('rev.fields.stepsMoreHairsAll', { more: steps.more, hair: lenShort(HAIR_MM, len.units, 3) })
                  : t('rev.fields.stepsMoreHairsSome', { more: steps.more, hairs: steps.hairs, hair: lenShort(HAIR_MM, len.units, 3) })
                : t('rev.fields.stepsMore', { more: steps.more })}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

/** The live map's switch and range, in every editor box: the ghost colours
 *  the scan near it by its signed distance on the Deviation ramp, ± the
 *  range, and the row reads how much of that scan lies within it. The
 *  setting is the operator's, kept between sessions. */
export function AnalysisRow({ testPrefix }: { testPrefix: string }) {
  const { t } = useT()
  const on = useRePrefs((s) => s.liveMap)
  const range = useRePrefs((s) => s.liveMapRange)
  const setOn = useRePrefs((s) => s.setLiveMap)
  const setRange = useRePrefs((s) => s.setLiveMapRange)
  const report = useReverse((s) => s.mapReport)
  const ghost = useReverse((s) => s.preview.status === 'ok')
  const reading = on && ghost && report?.source === 'ghost' ? report : null
  const len = useLength()
  return (
    <div className="analysis" data-test={`${testPrefix}-analysis`}>
      <label className="checkrow">
        <input type="checkbox" data-test="re-analysis-on" checked={on} onChange={(e) => setOn(e.target.checked)} />
        <span>
          {t('rev.fields.liveMap')}
          <InfoDot title={t('rev.fields.liveMap')}>
            <p>
              {t('rev.fields.liveMapInfo')}
            </p>
          </InfoDot>
        </span>
      </label>
      {on && <NumberField label={t('rev.fields.rangePlusMinus')} value={range} step="any" min={LIVE_MAP_MIN_RANGE_MM} kind="length" onCommit={setRange} testId="re-analysis" />}
      {on && (
        <p className="hint" data-test={`${testPrefix}-map`}>
          {!ghost && t('rev.fields.mapAppearsWithGhost')}
          {ghost && !reading && t('rev.fields.mapReading')}
          {reading && (reading.points === 0 ? t('rev.fields.mapNoScan') : t('rev.fields.mapReadingStats', { points: reading.points.toLocaleString(), within: reading.within.toLocaleString(), range: lenShort(reading.range, len.units, 3) }))}
        </p>
      )}
    </div>
  )
}

/** What a solid feature does with what it makes: joined to every body it
 *  meets — a body of its own where it meets none — cut out of every body it
 *  goes into, or kept a body of its own. No body is chosen: the part says. */
export function OpFields({ op, canCut, testPrefix, onOp }: { op: 'new' | 'join' | 'cut'; canCut: boolean; testPrefix: string; onOp: (op: 'new' | 'join' | 'cut') => void }) {
  const { t } = useT()
  return (
    <label className="field">
      <span>{t('rev.fields.opLabel')}</span>
      <select data-test={`${testPrefix}-op`} value={op} onChange={(e) => onOp(e.target.value as 'new' | 'join' | 'cut')}>
        <option value="join" title={t('rev.fields.opJoinTitle')}>
          {t('rev.fields.opJoin')}
        </option>
        <option value="cut" disabled={!canCut} title={t('rev.fields.opCutTitle')}>
          {t('rev.fields.opCut')}
        </option>
        <option value="new" title={t('rev.fields.opNewTitle')}>
          {t('rev.fields.opNew')}
        </option>
      </select>
    </label>
  )
}

/** A number committed on blur or Enter, in the panel's unit style — or an
 *  expression over the parameters (ExprInput), kept beside the number
 *  under `slot` (core/parameters.ts slotsOf) and shown in the field with
 *  the value it comes to. Keyed on its value, so a grip dragging the number
 *  in the viewport shows in the box as it goes. With `nominal` the field
 *  offers the round number a dragged value was probably meant as, one
 *  click to take — not while an expression drives it. `kind` is what the
 *  field wants, read off the unit when not given: no unit is a length,
 *  held in millimetres and shown in the display units. */
export function Num({ label, value, unit, testId, nominal, slot, kind, passKeys, onCommit, hint }: { label: string; value: number; unit?: string; testId: string; nominal?: NominalKind; slot?: string; kind?: ParameterKind; passKeys?: { enter: () => void }; onCommit: (v: number) => void; hint?: string }) {
  const expr = useReverse((s) => (slot ? (s.extrudeDraft ?? s.revolveDraft ?? s.featureDraft)?.exprs?.[slot] : undefined))
  const units = useLength().units
  const round = nominal && !expr ? nominalOf(value, nominal) : null
  const fieldKind: ParameterKind = kind ?? (nominal === 'angle' || unit === '°' ? 'angle' : unit === undefined ? 'length' : 'number')
  return (
    <label className="field">
      <span>
        {label}
        {hint && (
          <InfoDot title={label}>
            <p>{hint}</p>
          </InfoDot>
        )}
      </span>
      {round !== null && nominal && (
        <button className="chip nominal" data-test={`${testId}-nominal`} tabIndex={-1} title="The round number this was probably meant as — click to take it" onClick={() => onCommit(round)}>
          → {nominalText(round, nominal, units)}
        </button>
      )}
      <ExprInput
        value={value}
        expr={expr}
        kind={fieldKind}
        unit={unit}
        testId={testId}
        passKeys={passKeys}
        onCommit={(v, e) => {
          onCommit(v)
          if (slot) useReverse.getState().setDraftExpr(slot, e)
        }}
      />
    </label>
  )
}
