// SPDX-License-Identifier: AGPL-3.0-only
// The Scale part box of the Alignment group: lengths measured on the scan
// held against the same lengths on the real part, or a factor typed outright.
// The scan is scaled when Scale part is pressed — see app/partScale.

import { useMemo } from 'react'
import { factorProblem, sizeLooksOff, type ScaleReference } from '../core/scanScale'
import { useLength } from '../app/useUnits'
import { useStore } from '../state/store'
import {
  diameterElements,
  freshScaleRef,
  lengthDimensions,
  measuredOf,
  scaleFromDraft,
  type ScaleRefDraft,
} from '../state/scaleModel'
import { InfoDot } from './InfoDot'
import { useT } from '../i18n'

/** A row's choice as the select holds it. */
const valueOf = (r: ScaleRefDraft): string =>
  r.kind === 'points' ? 'points' : r.id === null ? '' : `${r.kind === 'dimension' ? 'd' : 'e'}:${r.id}`

const factorText = (f: number): string => `×${+f.toPrecision(6)}`
const pctText = (share: number): string => `${share >= 0 ? '+' : '−'}${Math.abs(share * 100).toFixed(2)} %`

export function ScaleBox({
  refusal,
  onApply,
}: {
  /** Why the scan cannot be scaled now, or null. */
  refusal: string | null
  onApply: (factor: number, references: ScaleReference[]) => void
}) {
  const { t } = useT()
  const draft = useStore((s) => s.scaleDraft)!
  const elements = useStore((s) => s.elements)
  const dimensions = useStore((s) => s.dimensions)
  const sections = useStore((s) => s.sections)
  const modelSize = useStore((s) => s.modelSize)
  const busy = useStore((s) => s.busy)
  const setDraft = useStore((s) => s.setScaleDraft)
  const cancel = useStore((s) => s.cancelScale)
  const len = useLength()

  const dims = lengthDimensions(dimensions)
  const diameters = diameterElements(elements)
  const state = { elements, sections, dimensions }
  const read = useMemo(
    () => {
      try {
        return scaleFromDraft(draft, { elements, sections, dimensions }, len.fromDisplay)
      } catch (e) {
        return { combined: null, references: [], problem: e instanceof Error ? e.message : String(e) }
      }
    },
    [draft, elements, sections, dimensions, len],
  )
  const factor = draft.mode === 'factor' ? draft.factor : (read.combined?.factor ?? NaN)
  const ready = Number.isFinite(factor) && factorProblem(factor) === null
  const across = 2 * modelSize
  const off = sizeLooksOff(across)

  const setRow = (i: number, row: ScaleRefDraft) => setDraft({ refs: draft.refs.map((r, j) => (j === i ? row : r)) })
  const choose = (i: number, value: string) => {
    const keep = draft.refs[i].true
    if (value === 'points') setDraft({ refs: draft.refs.map((r, j) => (j === i ? { ...freshScaleRef('points'), true: keep } : r)), pickRow: i })
    else if (value === '') setRow(i, { kind: 'dimension', id: null, true: keep })
    else setRow(i, { kind: value[0] === 'd' ? 'dimension' : 'element', id: Number(value.slice(2)), true: keep })
    if (value !== 'points' && draft.pickRow === i) setDraft({ pickRow: null })
  }

  return (
    <div className="draftbox" data-test="scale-box">
      <div className="sec-head">
        {t('ui.scale.title')}
        <InfoDot title={t('ui.scale.title')}>
          <p>{t('ui.scale.info1')}</p>
          <p>{t('ui.scale.info2')}</p>
          <p>{t('ui.scale.info3')}</p>
          <p>{t('ui.scale.info4')}</p>
        </InfoDot>
      </div>
      <label className="field">
        <span>{t('ui.scale.fromLabel')}</span>
        <select
          data-test="scale-mode"
          value={draft.mode}
          onChange={(e) => setDraft({ mode: e.target.value as 'reference' | 'factor', pickRow: null })}
        >
          <option value="reference">{t('ui.scale.modeReference')}</option>
          <option value="factor">{t('ui.scale.modeFactor')}</option>
        </select>
      </label>

      {draft.mode === 'reference' ? (
        <>
          {dims.length === 0 && diameters.length === 0 && (
            <p className="hint" data-test="scale-nothing">
              {t('ui.scale.nothingHint')}
            </p>
          )}
          {draft.refs.map((ref, i) => {
            const m = measuredOf(ref, state)
            const weighed = read.combined?.references.find((r) => r.label === m.label && Math.abs(r.measured - m.measured) < 1e-12)
            const picking = draft.pickRow === i
            return (
              <div className="dro" key={i} data-test={`scale-ref-${i}`}>
                <label className="field">
                  <span>{draft.refs.length > 1 ? t('ui.scale.lengthLabelN', { n: i + 1 }) : t('ui.scale.lengthLabel')}</span>
                  <select data-test={`scale-ref-${i}-what`} value={valueOf(ref)} onChange={(e) => choose(i, e.target.value)}>
                    <option value="">{t('ui.scale.selectPlaceholder')}</option>
                    {dims.length > 0 && (
                      <optgroup label={t('ui.scale.groupDimensions')}>
                        {dims.map((d) => (
                          <option key={d.id} value={`d:${d.id}`}>
                            {d.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {diameters.length > 0 && (
                      <optgroup label={t('ui.scale.groupDiameters')}>
                        {diameters.map((e) => (
                          <option key={e.id} value={`e:${e.id}`}>
                            {e.name} Ø
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <option value="points">{t('ui.scale.twoPointsOption')}</option>
                  </select>
                </label>
                {ref.kind === 'points' && (
                  <div className="toolrow">
                    <button
                      data-test={`scale-ref-${i}-pick`}
                      className={picking ? 'on' : ''}
                      onClick={() => setDraft({ pickRow: picking ? null : i, refs: draft.refs.map((r, j) => (j === i && r.kind === 'points' && !picking ? { ...r, points: [] } : r)) })}
                    >
                      {picking
                        ? t('ui.scale.pickingPoints', { count: ref.points.length })
                        : ref.points.length === 2
                          ? t('ui.scale.pickAgain')
                          : t('ui.scale.pickTwoPoints')}
                    </button>
                  </div>
                )}
                <label className="field">
                  <span>{t('ui.scale.trueLength', { unit: len.word() })}</span>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    data-test={`scale-ref-${i}-true`}
                    value={Number.isFinite(ref.true) ? ref.true : ''}
                    onChange={(e) => setRow(i, { ...ref, true: e.target.value === '' ? NaN : Number(e.target.value) })}
                  />
                </label>
                {Number.isFinite(m.measured) && (
                  <div className="dro-note" data-test={`scale-ref-${i}-reading`}>
                    {t('ui.scale.measuredOnScan', { value: len.fmt(m.measured, 4) })}
                    {weighed && t('ui.scale.asksForFactor', { factor: factorText(weighed.factor) })}
                    {weighed && read.combined!.references.length > 1 && t('ui.scale.offAverage', { pct: pctText(weighed.off) })}
                  </div>
                )}
                {draft.refs.length > 1 && (
                  <div className="toolrow">
                    <button
                      data-test={`scale-ref-${i}-remove`}
                      onClick={() => setDraft({ refs: draft.refs.filter((_, j) => j !== i), pickRow: null })}
                    >
                      {t('ui.scale.remove')}
                    </button>
                  </div>
                )}
              </div>
            )
          })}
          <div className="toolrow">
            <button data-test="scale-add-ref" onClick={() => setDraft({ refs: [...draft.refs, freshScaleRef('dimension')] })}>
              {t('ui.scale.addLength')}
            </button>
          </div>
          {read.problem && <p className="hint">{read.problem}</p>}
          {read.combined && read.combined.references.length > 1 && read.combined.spread > 0.01 && (
            <p className="alarmtext" data-test="scale-spread">
              {t('ui.scale.spreadWarn', { pct: (read.combined.spread * 100).toFixed(1) })}
            </p>
          )}
        </>
      ) : (
        <>
          <label className="field">
            <span>{t('ui.scale.factorLabel')}</span>
            <input
              type="number"
              step="any"
              min="0"
              data-test="scale-factor"
              value={Number.isFinite(draft.factor) ? draft.factor : ''}
              onChange={(e) => setDraft({ factor: e.target.value === '' ? NaN : Number(e.target.value) })}
            />
          </label>
          {off && off.guesses.length > 0 && (
            <div className="toolrow">
              {off.guesses.map((g) => (
                <button key={g.factor} data-test={`scale-guess-${g.factor}`} title={t('ui.scale.guessTitle', { word: g.word })} onClick={() => setDraft({ factor: g.factor })}>
                  {factorText(g.factor)} ({g.word})
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {ready && (
        <p className="hint" data-test="scale-result">
          {t('ui.scale.resultPreview', {
            factor: factorText(factor),
            now: len.fmt(across, 3),
            after: len.fmt(across * factor, 3),
          })}
        </p>
      )}
      {refusal && (
        <p className="alarmtext" data-test="scale-refusal">
          {refusal}
        </p>
      )}
      <button
        className="primary block"
        data-test="apply-scale"
        data-confirm={1}
        disabled={!ready || busy || refusal !== null}
        onClick={() => onApply(factor, draft.mode === 'factor' ? [] : read.references)}
      >
        {t('ui.scale.applyBtn')}
      </button>
      <div className="toolrow">
        <button data-test="cancel-scale" onClick={cancel}>
          {t('ui.scale.cancel')}
        </button>
      </div>
    </div>
  )
}
