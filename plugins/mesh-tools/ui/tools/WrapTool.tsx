// SPDX-License-Identifier: AGPL-3.0-only
// Wrap: one closed skin round the part, everything inside it dropped and
// every opening narrower than the gap bridged — a preview until it is
// applied.

import { useShallow } from 'zustand/react/shallow'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { useLength } from '../../../../src/app/useUnits'
import type { WrapEdges } from '../../core/wrap'
import { useMeshTools, wrapStale } from '../../state/meshStore'
import { count, typedLen } from '../meshFormat'

const EDGES: { id: WrapEdges; labelKey: string; titleKey: string }[] = [
  { id: 'sharp', labelKey: 'mesh.wrap.edgesSharp', titleKey: 'mesh.wrap.edgesSharpTitle' },
  { id: 'smooth', labelKey: 'mesh.wrap.edgesSmooth', titleKey: 'mesh.wrap.edgesSmoothTitle' },
]

export function WrapTool({
  ready,
  busy,
  onWrap,
  onCancel,
  onApply,
  onDiscard,
}: {
  ready: boolean
  busy: boolean
  onWrap: () => void
  onCancel: () => void
  onApply: () => void
  onDiscard: () => void
}) {
  const { t } = useT()
  // Only what the panel reads: the whole store would render it again on
  // every write to it.
  const m = useMeshTools(
    useShallow((s) => ({
      setWrapEdges: s.setWrapEdges,
      setWrapGap: s.setWrapGap,
      setWrapGrow: s.setWrapGrow,
      wrapEdges: s.wrapEdges,
      wrapGap: s.wrapGap,
      wrapGrow: s.wrapGrow,
      wrapMade: s.wrapMade,
      wrapMessage: s.wrapMessage,
      wrapOpen: s.wrapOpen,
      wrapStage: s.wrapStage,
      wrapStatus: s.wrapStatus,
    })),
  )
  const stale = useMeshTools(wrapStale)
  const len = useLength()
  const made = m.wrapMade
  const r = made?.report
  const running = m.wrapStatus === 'running'
  const seconds = r ? r.stages.reduce((acc, s) => acc + s.ms, 0) / 1000 : 0

  return (
    <>
      <div className="group" data-test="wrap-tool">
        <div className="sec-head">
          {t('mesh.wrap.title')}
          <InfoDot title={t('mesh.wrap.infoTitle')}>
            <p>
              {t('mesh.wrap.infoPre')}
              <b>{t('mesh.wrap.apply')}</b>
              {t('mesh.wrap.infoPost')}
            </p>
          </InfoDot>
        </div>

        <NumberField
          label={t('mesh.wrap.gapLabel')}
          testId="wrap-gap"
          value={m.wrapGap}
          step={0.1}
          min={0.001}
          kind="length"
          disabled={busy}
          onCommit={m.setWrapGap}
          hint={t('mesh.wrap.gapHint')}
        />

        <NumberField
          label={t('mesh.wrap.growLabel')}
          testId="wrap-grow"
          value={m.wrapGrow}
          step={0.1}
          min={0}
          kind="length"
          disabled={busy}
          onCommit={m.setWrapGrow}
          hint={t('mesh.wrap.growHint')}
        />
        {m.wrapOpen !== null && m.wrapOpen > 0 && m.wrapGrow === 0 && (
          <p className="hint" data-test="wrap-open">
            {t(m.wrapOpen === 1 ? 'mesh.wrap.openHintOne' : 'mesh.wrap.openHintMany', { count: count(m.wrapOpen) })}
          </p>
        )}

        <div className="moderow" role="radiogroup" aria-label={t('mesh.wrap.edgesAria')}>
          {EDGES.map((x) => (
            <button
              key={x.id}
              role="radio"
              aria-checked={m.wrapEdges === x.id}
              className={m.wrapEdges === x.id ? 'on' : undefined}
              data-test={`wrap-edges-${x.id}`}
              disabled={busy}
              onClick={() => m.setWrapEdges(x.id)}
              title={t(x.titleKey)}
            >
              {t(x.labelKey)}
            </button>
          ))}
        </div>

        {running ? (
          <div className="toolrow">
            <button className="primary" disabled data-test="wrap-run">
              <span className="spinner" />
              {t('mesh.wrap.wrapping')}
            </button>
            <button data-test="wrap-cancel" onClick={onCancel} title={t('mesh.wrap.cancelTitle')}>
              {t('mesh.wrap.cancel')}
            </button>
          </div>
        ) : (
          <button className="primary block" data-test="wrap-run" data-confirm={made && !stale ? undefined : 1} disabled={!ready || busy} onClick={onWrap}>
            {made ? t('mesh.wrap.wrapAgain') : t('mesh.wrap.run')}
          </button>
        )}
        {running && m.wrapStage && (
          <p className="hint" data-test="wrap-stage">
            {m.wrapStage}
          </p>
        )}
        {m.wrapMessage && <p className="alarmtext">{m.wrapMessage}</p>}
      </div>

      {r && made && (
        <div className="group" data-test="wrap-result">
          <div className="dro hero">
            <div className="dro-label">
              <span>{t('mesh.wrap.resultLabel')}</span>
              <span>{t(r.shells === 1 ? 'mesh.wrap.shellsOne' : 'mesh.wrap.shellsMany', { count: count(r.shells) })}</span>
            </div>
            <div className="dro-window" data-test="wrap-triangles">
              <b>{count(r.triangles)}</b>
              <span>{t('mesh.wrap.trianglesUnit')}</span>
            </div>
            <div className="dro-note">
              {r.settings.grow > 0
                ? t('mesh.wrap.resultNoteGrown', {
                    input: count(r.inputTriangles),
                    gap: typedLen(r.settings.gap, len.units),
                    grow: typedLen(r.settings.grow, len.units),
                  })
                : t('mesh.wrap.resultNote', {
                    input: count(r.inputTriangles),
                    gap: typedLen(r.settings.gap, len.units),
                  })}
            </div>
          </div>

          <div className="kv" data-test="wrap-dropped">
            <span className="name">{t('mesh.wrap.droppedLabel')}</span>
            <b>{count(r.dropped)}</b>
          </div>
          {r.settings.edges === 'sharp' && r.settings.grow === 0 && (
            <div className="kv" data-test="wrap-sharp">
              <span className="name">{t('mesh.wrap.sharpLabel')}</span>
              <b>
                {r.sharpCorners > 0
                  ? t(r.sharpCorners === 1 ? 'mesh.wrap.sharpPointsCornerOne' : 'mesh.wrap.sharpPointsCornerMany', {
                      points: count(r.sharpEdges),
                      corners: count(r.sharpCorners),
                    })
                  : t('mesh.wrap.sharpPoints', { points: count(r.sharpEdges) })}
              </b>
            </div>
          )}
          <div className="kv" data-test="wrap-bridged">
            <span className="name">{t('mesh.wrap.bridgedLabel')}</span>
            <b>{len.area(r.bridgedArea, 1)}</b>
          </div>
          <div className="kv">
            <span className="name">{t('mesh.wrap.volumeLabel')}</span>
            <b>
              {made.volumeBefore !== null ? `${len.vol(made.volumeBefore, 1)} → ` : ''}
              {len.vol(r.volume, 1)}
            </b>
          </div>
          <div className="kv">
            <span className="name">
              {t('mesh.wrap.gridLabel')}
              <InfoDot title={t('mesh.wrap.gridInfoTitle')}>
                <p>{t('mesh.wrap.gridInfo')}</p>
                <p>
                  {r.stages.map((s) => `${s.name} ${(s.ms / 1000).toFixed(2)} s`).join(' · ')}
                </p>
              </InfoDot>
            </span>
            <b>
              {len.fmt(r.cell, 3)} · {seconds.toFixed(1)} s
            </b>
          </div>
          {r.warning && (
            <p className="warnnote" data-test="wrap-warning">
              {r.warning}
            </p>
          )}
          {r.coarsened && r.fullGap !== null && (
            <p className="warnnote" data-test="wrap-coarsened">
              {t('mesh.wrap.coarsened', {
                gap: typedLen(r.settings.gap, len.units),
                fullGap: typedLen(r.fullGap, len.units),
              })}
            </p>
          )}
          {stale && (
            <p className="hint" data-test="wrap-stale">
              {t('mesh.wrap.stale')}
            </p>
          )}

          <div className="divider" />
          <p className="hint" data-test="wrap-preview">
            {t('mesh.wrap.previewHint')}
          </p>
          <div className="toolrow">
            <button data-test="wrap-discard" disabled={busy} onClick={onDiscard} title={t('mesh.wrap.discardTitle')}>
              {t('mesh.wrap.discard')}
            </button>
            <button
              className="primary"
              data-test="wrap-apply"
              disabled={busy}
              onClick={onApply}
              title={t('mesh.wrap.applyTitle')}
            >
              {t('mesh.wrap.apply')}
            </button>
          </div>
        </div>
      )}
    </>
  )
}
