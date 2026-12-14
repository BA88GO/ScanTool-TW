// SPDX-License-Identifier: AGPL-3.0-only
// The box a section is made or edited in: whether it is a cut or a shadow,
// what to cut across — an element, or one of the scan's coordinate planes —
// the offset along its direction, typed here or dragged on the part, the
// tilt the gizmo's rings have given it, a shadow's play and tolerance, and
// what the cut produces. Renders nothing without a section draft.

import { describeShadow } from '../core/section/shadow'
import { useLength } from '../app/useUnits'
import { typedFigure, useFieldUnits } from './NumberField'
import { cutSummary } from '../core/section/slice'
import {
  isRadialRef,
  isWorldAxis,
  SECTION_REF_KINDS,
  sectionRefName,
  tiltOf,
  WORLD_AXES,
  worldPlaneName,
  type SectionRef,
} from '../core/section/frame'
import { isShadow, shadowParams, type SectionKind } from '../state/sectionModel'
import { sectionDraftColorOf, sectionDraftReady, useStore } from '../state/store'
import { InfoDot } from './InfoDot'
import { NameField, providersFor } from './RefSelect'
import { tintStyle } from './tint'
import { zhShadowText, zhWorldPlaneName } from './zhLabels'
import { displaySectionName, useT } from '../i18n'

/** What a section or a cut can go along, as a select's options: the
 *  coordinate planes, then the elements on offer. */
export function PlaneRefOptions({ options }: { options: readonly { id: number; name: string }[] }) {
  const { t } = useT()
  return (
    <>
      <optgroup label={t('coord.sec.coordPlanes')}>
        {WORLD_AXES.map((a) => (
          <option key={a} value={a}>
            {zhWorldPlaneName(worldPlaneName(a))}
          </option>
        ))}
      </optgroup>
      {options.length > 0 && (
        <optgroup label={t('coord.sec.elementsGroup')}>
          {options.map((el) => (
            <option key={el.id} value={el.id}>
              {el.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  )
}

export function SectionEditor({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void
  onConfirm: () => void
}) {
  const { t, lang } = useT()
  const draft = useStore((s) => s.sectionDraft)
  const elements = useStore((s) => s.elements)
  const sections = useStore((s) => s.sections)
  const color = useStore(sectionDraftColorOf)
  const setRef = useStore((s) => s.setSectionDraftRef)
  const setOffset = useStore((s) => s.setSectionDraftOffset)
  const setName = useStore((s) => s.setSectionDraftName)
  const setKind = useStore((s) => s.setSectionDraftKind)
  const setShadow = useStore((s) => s.setSectionDraftShadow)
  // The lengths typed here are held in millimetres and typed in the units
  // shown.
  const len = useLength()
  const u = useFieldUnits('length', undefined)

  if (draft === null) return null

  const edited = draft.editId !== undefined ? sections.find((x) => x.id === draft.editId) : undefined
  const options = providersFor(['plane', 'axis'], elements, undefined, SECTION_REF_KINDS)
  const summary = draft.cut ? cutSummary(draft.cut) : null
  const ready = sectionDraftReady(draft)
  const orphan = draft.axis !== null && draft.ref === null
  const tilt = draft.frame ? tiltOf(draft.refDir, draft.frame.normal) : 0
  const refName = sectionRefName(draft.ref, elements)
  const radial = isRadialRef(draft.ref) ? draft.ref : null
  const shadow = isShadow(draft)
  const kind: SectionKind = shadow ? 'shadow' : 'cut'
  const params = shadowParams(draft)
  const shape = shadow && draft.cut?.shadow ? draft.cut.shadow : null
  const words = shape ? describeShadow(shape, len.units) : null
  const shownOffset = u.text(round(draft.offset))
  const shownLen = (mm: number): string => u.text(mm)

  const hint = !draft.axis
    ? shadow
      ? t('coord.sec.hintNoAxisShadow')
      : t('coord.sec.hintNoAxisCut')
    : orphan
      ? t('coord.sec.hintOrphan')
      : shadow
        ? t('coord.sec.hintShadow')
        : t('coord.sec.hintCut')

  return (
    <div className="draftbox" style={{ borderLeftColor: color }} data-test="section-editor">
      <div className="sec-head">
        <span className="dot" style={{ background: color }} />
        {edited ? t('coord.sec.editTitle', { name: displaySectionName(edited.name, lang) }) : t('coord.sec.newTitle')}
        <InfoDot title={t('coord.sec.infoTitle')}>
          <p>
            {t('coord.sec.infoP1A')}
            <b>{t('coord.sec.infoP1B')}</b>
            {t('coord.sec.infoP1C')}
          </p>
          <p>{t('coord.sec.infoP2')}</p>
          <p>
            <b>{t('coord.sec.kindShadow')}</b>
            {t('coord.sec.infoP3A')}
            <b>{t('coord.sec.playLabel')}</b>
            {t('coord.sec.infoP3B')}
            <b>{t('coord.sec.smoothLabel')}</b>
            {t('coord.sec.infoP3C')}
          </p>
        </InfoDot>
      </div>

      {draft.editId !== undefined && (
        <NameField value={draft.name ?? ''} testId="section-name" onChange={setName} />
      )}

      <div className="field">
        <span id="section-kind-label">{t('coord.sec.kindLabel')}</span>
        <div className="keys" role="radiogroup" aria-labelledby="section-kind-label">
          {(['cut', 'shadow'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              className={kind === k ? 'on' : undefined}
              data-test={`section-kind-${k}`}
              title={k === 'cut' ? t('coord.sec.kindCutTitle') : t('coord.sec.kindShadowTitle')}
              onClick={() => setKind(k)}
            >
              {k === 'cut' ? t('coord.sec.kindCut') : t('coord.sec.kindShadow')}
            </button>
          ))}
        </div>
      </div>

      <label className="field">
        <span>{shadow ? t('coord.sec.refShadow') : t('coord.sec.refCut')}</span>
        <select
          data-test="section-ref"
          value={isRadialRef(draft.ref) ? 'radial' : (draft.ref ?? '')}
          onChange={(e) => setRef(parseRef(e.target.value))}
        >
          <option value="">{orphan ? t('coord.sec.refDeleted') : t('coord.common.selectPlaceholder')}</option>
          {/* A plane through an axis is made by command; here it is kept,
              or swapped for one of the others. */}
          {radial && <option value="radial">{refName ?? t('coord.sec.throughAxis')}</option>}
          <PlaneRefOptions options={options} />
        </select>
      </label>

      {radial && (
        <label className="field">
          <span>{t('coord.sec.angleDeg')}</span>
          <input
            type="number"
            step="any"
            data-test="section-angle"
            key={round(radial.angleDeg)}
            defaultValue={round(radial.angleDeg)}
            onBlur={(e) => {
              // Text left as shown commits nothing: the field rounds the
              // angle, and tabbing through it would re-cut the plane there.
              // Nor does an emptied field or a typo.
              const v = typedFigure(e.target)
              if (v !== null && e.target.value !== String(round(radial.angleDeg))) setRef({ ...radial, angleDeg: v })
              e.target.value = String(round(radial.angleDeg))
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
        </label>
      )}

      {/* A shadow has no offset to give: it is the same outline anywhere
          along the normal, and is drawn in the middle of the part. */}
      {!shadow && (
        <label className="field">
          {/* A plane still square to a coordinate axis has a coordinate, not an
              offset: its Z is what the field holds. */}
          <span>
            {isWorldAxis(draft.ref) && tilt === 0
              ? `${draft.ref.toUpperCase()} (${u.word})`
              : t('coord.sec.offsetUnit', { unit: u.word })}
          </span>
          <input
            type="number"
            step="any"
            data-test="section-offset"
            disabled={!draft.axis}
            title={t('coord.sec.offsetTitle')}
            // Re-keyed on the value, so a grip dragged in the viewport types
            // itself into the field.
            key={shownOffset}
            defaultValue={shownOffset}
            onBlur={(e) => {
              // Text left as it was shown commits nothing: in inches it is
              // rounded, and committing it back would move the plane.
              const typed = typedFigure(e.target)
              if (e.target.value !== shownOffset && typed !== null) setOffset(u.read(typed))
              e.target.value = shownOffset
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
        </label>
      )}

      {shadow && (
        <>
          <label className="field">
            <span>{t('coord.sec.playUnit', { unit: u.word })}</span>
            <input
              type="number"
              step="any"
              data-test="section-play"
              title={t('coord.sec.playTitle')}
              key={`play-${shownLen(params.play)}`}
              defaultValue={shownLen(params.play)}
              onBlur={(e) => {
                const typed = typedFigure(e.target)
                if (typed !== null && e.target.value !== shownLen(params.play)) setShadow({ play: u.read(typed) })
                e.target.value = shownLen(shadowParams(useStore.getState().sectionDraft ?? {}).play)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
            />
          </label>
          <label className="field">
            <span>{t('coord.sec.tolUnit', { unit: u.word })}</span>
            <input
              type="number"
              step="any"
              min="0"
              data-test="section-tolerance"
              title={t('coord.sec.tolTitle')}
              key={`tol-${shownLen(params.tolerance)}`}
              defaultValue={shownLen(params.tolerance)}
              onBlur={(e) => {
                const typed = typedFigure(e.target)
                if (typed !== null && e.target.value !== shownLen(params.tolerance) && typed > 0) setShadow({ tolerance: u.read(typed) })
                e.target.value = shownLen(shadowParams(useStore.getState().sectionDraft ?? {}).tolerance)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
            />
          </label>
          <label className="field">
            <span>{t('coord.sec.smoothUnit')}</span>
            <input
              type="number"
              step="any"
              min="0"
              max="180"
              data-test="section-smooth"
              title={t('coord.sec.smoothTitle')}
              key={`smooth-${params.smoothDeg}`}
              defaultValue={params.smoothDeg}
              onBlur={(e) => {
                const v = typedFigure(e.target)
                if (v !== null && v >= 0) setShadow({ smoothDeg: v })
                e.target.value = String(shadowParams(useStore.getState().sectionDraft ?? {}).smoothDeg)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
            />
          </label>
          <label className="checkrow">
            <input
              type="checkbox"
              data-test="section-extrude"
              checked={params.extrude}
              onChange={(e) => setShadow({ extrude: e.target.checked })}
            />
            <span title={t('coord.sec.extrudeTitle')}>
              {t('coord.sec.extrudeLabel')}
            </span>
          </label>
        </>
      )}

      {tilt > 0 && (
        <div className="field">
          <span>{t('coord.sec.tiltLabel')}</span>
          <span className="tilt" data-test="section-tilt">
            {tilt.toFixed(1)}°{refName ? t('coord.sec.tiltOff', { ref: refName }) : ''}
            {draft.ref !== null && (
              <button
                type="button"
                data-test="section-square"
                title={t('coord.sec.squareTitle')}
                onClick={() => setRef(draft.ref)}
              >
                {t('coord.sec.square')}
              </button>
            )}
          </span>
        </div>
      )}

      <p className="hint" data-test="section-hint">
        {hint}
      </p>

      <div className="dro">
        <div className="dro-label">
          <span>{shadow ? t('coord.sec.kindShadow') : t('coord.sec.kindCut')}</span>
          {shadow
            ? words && <span data-test="section-band">{zhShadowText(words.band)}</span>
            : summary && (
                <span data-test="section-points">
                  {t('coord.sec.pointCount', { count: summary.points.toLocaleString('en-US') })}
                </span>
              )}
        </div>
        <div
          className={
            'dro-window ' +
            draft.status +
            (draft.status === 'slicing' ? ' working' : draft.status === 'failed' ? ' alarm' : '')
          }
          data-test="section-status"
        >
          {draft.status === 'empty' && (
            <b style={{ fontSize: 12, fontWeight: 400, color: 'var(--dim)' }}>{t('coord.sec.noElement')}</b>
          )}
          {draft.status === 'slicing' && (
            <b>
              <span className="spinner" />
              {shadow ? t('coord.sec.projecting') : t('coord.sec.slicing')}
            </b>
          )}
          {draft.status === 'failed' && <b>{draft.message ?? t('coord.sec.failed')}</b>}
          {draft.status === 'ready' &&
            (shadow && words && summary && summary.chains > 0 ? (
              <b className="tinted" style={tintStyle(color, { fontSize: 13 })} data-test="section-shadow-readout">
                {zhShadowText(words.loops)} · {zhShadowText(words.area)}
              </b>
            ) : summary && summary.chains > 0 ? (
              <b className="tinted" style={tintStyle(color, { fontSize: 13 })}>
                {t('coord.sec.chains', { count: summary.chains })}
              </b>
            ) : (
              <b style={{ fontSize: 12, fontWeight: 400, color: 'var(--dim)' }}>
                {shadow ? t('coord.sec.emptyShadow') : t('coord.sec.emptyCut')}
              </b>
            ))}
        </div>
        {shape?.widened && draft.status === 'ready' && (
          <p className="hint" data-test="section-shadow-cell">
            {t('coord.sec.widenedNote', {
              cell: len.fmt(shape.cell, 2),
              orig: len.fmt(shape.tolerance / 2, 2),
            })}
          </p>
        )}
        {shape && params.extrude && draft.status === 'ready' && shape.loops.length > 0 && (
          <p className="hint" data-test="section-extrude-height">
            {t('coord.sec.extrudeHeightNote', { height: len.fmt(shape.extent.max - shape.extent.min, 2) })}
          </p>
        )}
      </div>

      <button
        className="primary block"
        data-test="create-section"
        disabled={!ready}
        onClick={onConfirm}
      >
        {edited ? t('coord.sec.saveChanges') : t('coord.sec.createSection')}
      </button>
      <div className="toolrow">
        <button data-test="cancel-section" onClick={onCancel}>
          {t('coord.common.cancel')}
        </button>
      </div>
    </div>
  )
}

/** The select's value back into a reference: an axis letter, an element id,
 *  or nothing. The plane through an axis is never chosen afresh here — it
 *  is only the one the draft already has. */
function parseRef(value: string): SectionRef | null {
  if (value === '' || value === 'radial') return null
  if (isWorldAxis(value)) return value
  return Number(value)
}

/** Three decimals is a micrometre — past what a grip dragged across the
 *  screen means, and enough for anything typed. */
function round(v: number): number {
  return Math.round(v * 1000) / 1000
}
