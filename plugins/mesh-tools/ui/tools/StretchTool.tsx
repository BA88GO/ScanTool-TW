// SPDX-License-Identifier: AGPL-3.0-only
// Stretch: the part cut across a direction at one place, the side past the
// cut moved out and the cut's cross-section put in across the gap — or,
// negative, a slab taken out — the whole part, or the piece clicked.

import { useShallow } from 'zustand/react/shallow'
import { isWorldAxis, SECTION_REF_KINDS, WORLD_AXES, type SectionRef } from '../../../../src/core/section/frame'
import { useStore } from '../../../../src/state/store'
import { useLength } from '../../../../src/app/useUnits'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { providersFor } from '../../../../src/ui/RefSelect'
import { featuresCut, pickingPiece, stretchSetupOf } from '../../app/stretchSetup'
import { useMeshTools } from '../../state/meshStore'

export function StretchTool({ ready, busy, onStretch }: { ready: boolean; busy: boolean; onStretch: () => void }) {
  const { t } = useT()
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
        {t('mesh.stretch.title')}
        <InfoDot title={t('mesh.stretch.infoTitle')}>
          <p>{t('mesh.stretch.info1')}</p>
          <p>
            {t('mesh.stretch.info2Pre')}
            <b>{t('mesh.stretch.amountLabel')}</b>
            {t('mesh.stretch.info2Post')}
          </p>
        </InfoDot>
      </div>

      <label className="field">
        <span>{t('mesh.stretch.alongLabel')}</span>
        <select data-test="stretch-ref" value={String(m.stretchRef)} disabled={busy} onChange={(e) => m.setStretchRef(parseRef(e.target.value))}>
          <optgroup label={t('mesh.stretch.axesGroup')}>
            {WORLD_AXES.map((a) => (
              <option key={a} value={a}>
                {a.toUpperCase()}
              </option>
            ))}
          </optgroup>
          {options.length > 0 && (
            <optgroup label={t('mesh.stretch.elementsGroup')}>
              {options.map((el) => (
                <option key={el.id} value={el.id}>
                  {el.name}
                </option>
              ))}
            </optgroup>
          )}
          {!isWorldAxis(m.stretchRef) && !options.some((el) => el.id === m.stretchRef) && (
            <option value={String(m.stretchRef)}>{t('mesh.common.deletedElement')}</option>
          )}
        </select>
      </label>

      <NumberField
        label={t('mesh.stretch.amountLabel')}
        testId="stretch-amount"
        value={m.stretchAmount}
        step={0.1}
        min={-1e6}
        kind="length"
        disabled={busy}
        onCommit={m.setStretchAmount}
        hint={t('mesh.stretch.amountHint')}
      />

      {pieces && (
        <label className="checkrow" data-test="stretch-piece">
          <input type="checkbox" checked={piece} disabled={busy} onChange={(e) => m.setStretchScope(e.target.checked ? 'piece' : 'all')} />
          <span>{t('mesh.stretch.onlyPiece')}</span>
        </label>
      )}
      {waiting && (
        <p className="hint" data-test="stretch-pick-hint">
          {t('mesh.stretch.pickPieceHint')}
        </p>
      )}

      {report && axisName && (
        <div className="kv" data-test="stretch-cut">
          <span className="name">{t('mesh.stretch.cutAt', { axis: axisName })}</span>
          <b>{len.fmt(at, 2)}</b>
        </div>
      )}
      {report && axisName && reachBefore !== null && reachAfter !== null && (
        <div className="kv" data-test="stretch-reach">
          <span className="name">{t('mesh.stretch.partAlong', { axis: axisName })}</span>
          <b>
            {len.fmt(reachBefore, 2)} → {len.fmt(reachAfter, 2)}
          </b>
        </div>
      )}
      {outOfRound.length > 0 && (
        <p className="warnnote" data-test="stretch-features">
          {t(
            m.stretchAmount < 0
              ? outOfRound.length === 1
                ? 'mesh.stretch.featuresSlabOne'
                : 'mesh.stretch.featuresSlabMany'
              : outOfRound.length === 1
                ? 'mesh.stretch.featuresCutOne'
                : 'mesh.stretch.featuresCutMany',
            { features: outOfRound.join(t('mesh.stretch.featureJoin')) },
          )}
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
            {t('mesh.stretch.stretching')}
          </>
        ) : (
          t('mesh.stretch.run')
        )}
      </button>
      {ready && report && m.stretchAmount === 0 && !waiting && (
        <p className="hint" data-test="stretch-hint">
          {t('mesh.stretch.readyHint')}
        </p>
      )}
    </div>
  )
}
