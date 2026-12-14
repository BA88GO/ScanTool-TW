// SPDX-License-Identifier: AGPL-3.0-only
// Reduce mesh: a light copy of the scan to model over in CAD, held within a
// tolerance, its sharp edges kept — a preview until it is applied.

import { useShallow } from 'zustand/react/shallow'
import { usePulse } from '../../../../src/app/useHints'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { useLength } from '../../../../src/app/useUnits'
import { ExportMeshButton } from '../../../../src/ui/ExportMeshButton'
import type { MeshFormat } from '../../../../src/core/exportMesh'
import { reductionStale, useMeshTools } from '../../state/meshStore'
import { count, SHARE, typedLen } from '../meshFormat'

export function ReduceTool({
  ready,
  busy,
  onReduce,
  onApply,
  onDiscard,
  onExport,
}: {
  ready: boolean
  busy: boolean
  onReduce: () => void
  onApply: () => void
  onDiscard: () => void
  onExport: (format: MeshFormat) => void
}) {
  const { t } = useT()
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the cut preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      maxTriangles: s.maxTriangles,
      message: s.message,
      report: s.report,
      setMaxTriangles: s.setMaxTriangles,
      setTolerance: s.setTolerance,
      status: s.status,
      tolerance: s.tolerance,
    })),
  )
  const stale = useMeshTools(reductionStale)
  const pulse = usePulse('reduce-mesh')
  const r = m.report
  const len = useLength()
  const fmtLen = (v: number) => len.fmt(v, 3)
  const tol = r ? typedLen(r.settings.tolerance, len.units) : ''

  return (
    <>
      <div className="group">
        <div className="sec-head">
          {t('mesh.reduce.title')}
          <InfoDot title={t('mesh.reduce.infoTitle')}>
            <p>{t('mesh.reduce.info1')}</p>
            <p>
              {t('mesh.reduce.info2Pre')}
              <b>{t('mesh.reduce.apply')}</b>
              {t('mesh.reduce.info2Mid')}
              <b>{t('mesh.edited.useForAnalysis')}</b>
              {t('mesh.reduce.info2Post')}
            </p>
          </InfoDot>
        </div>

        <NumberField
          label={t('mesh.reduce.tolLabel')}
          testId="reduce-tolerance"
          value={m.tolerance}
          step={0.01}
          min={0.0001}
          kind="length"
          disabled={busy}
          onCommit={m.setTolerance}
          hint={
            <>
              <p>{t('mesh.reduce.tolHint1')}</p>
              <p>{t('mesh.reduce.tolHint2')}</p>
            </>
          }
        />

        <NumberField
          label={t('mesh.reduce.limitLabel')}
          testId="reduce-max-triangles"
          value={m.maxTriangles}
          step={1000}
          min={4}
          unit="△"
          disabled={busy}
          onCommit={m.setMaxTriangles}
          hint={
            <>
              <p>{t('mesh.reduce.limitHint')}</p>
            </>
          }
        />

        <button
          className={pulse ? 'primary block pulse' : 'primary block'}
          data-test="reduce-mesh"
          data-confirm={r && !stale ? undefined : 1}
          disabled={!ready || busy}
          onClick={onReduce}
        >
          {m.status === 'running' ? (
            <>
              <span className="spinner" />
              {t('mesh.reduce.reducing')}
            </>
          ) : r ? (
            t('mesh.reduce.reduceAgain')
          ) : (
            t('mesh.reduce.run')
          )}
        </button>
        <p className="hint">{t('mesh.reduce.rerunHint')}</p>
        {m.message && <p className="alarmtext">{m.message}</p>}
      </div>

      {r && (
        <div className="group" data-test="reduce-result">
          <div className="dro hero">
            <div className="dro-label">
              <span>{t('mesh.reduce.resultLabel')}</span>
              <span>{r.held ? t('mesh.reduce.withinTol', { tol }) : t('mesh.reduce.pastTol')}</span>
            </div>
            <div className="dro-window" data-test="reduce-triangles">
              <b>{count(r.triangles)}</b>
              <span>{t('mesh.reduce.trianglesUnit')}</span>
            </div>
            <div className="dro-note">
              {t('mesh.reduce.resultNote', {
                input: count(r.inputTriangles),
                pct: ((r.triangles / r.inputTriangles) * 100).toFixed(r.triangles / r.inputTriangles < 0.01 ? 2 : 1),
                vertices: count(r.vertices),
              })}
            </div>
          </div>

          <div className="kv" data-test="reduce-within">
            <span className="name">{t('mesh.reduce.scanWithin', { tol })}</span>
            <b>{((r.within / r.measured) * 100).toFixed(2)} %</b>
          </div>
          <div className="kv" data-test="reduce-p999">
            <span className="name">{t('mesh.reduce.shareWithin', { share: SHARE })}</span>
            <b>{fmtLen(r.p999)}</b>
          </div>
          <div className="kv">
            <span className="name">{t('mesh.reduce.furthestPoint')}</span>
            <b>{fmtLen(r.max)}</b>
          </div>
          <div className="kv">
            <span className="name">
              {t('mesh.reduce.backDeviation', { share: SHARE })}
              <InfoDot title={t('mesh.reduce.backInfoTitle')}>
                <p>{t('mesh.reduce.backInfo1')}</p>
                <p>{t('mesh.reduce.backInfoMax', { max: fmtLen(r.backMax) })}</p>
              </InfoDot>
            </span>
            <b>{fmtLen(r.backP999)}</b>
          </div>
          <div className="kv">
            <span className="name">{t('mesh.reduce.rms')}</span>
            <b>{fmtLen(r.rms)}</b>
          </div>

          {r.capped && !r.held && (
            <p className="warnnote" data-test="reduce-capped">
              {t('mesh.reduce.cappedPast', {
                limit: count(r.settings.maxTriangles),
                tol,
                share: SHARE,
                p999: fmtLen(r.p999),
              })}
            </p>
          )}
          {r.capped && r.held && (
            <p className="hint" data-test="reduce-capped">
              {t('mesh.reduce.cappedHeld', {
                limit: count(r.settings.maxTriangles),
                tol,
              })}
            </p>
          )}
          {!r.capped && !r.held && (
            <p className="warnnote" data-test="reduce-not-held">
              {t('mesh.reduce.notHeld', {
                tol,
                share: SHARE,
                p999: fmtLen(r.p999),
              })}
            </p>
          )}
          {stale && (
            <p className="hint" data-test="reduce-stale">
              {t('mesh.reduce.stale')}
            </p>
          )}

          <div className="divider" />
          <p className="hint" data-test="reduce-preview">
            {t('mesh.reduce.previewHint')}
          </p>
          <div className="toolrow">
            <button data-test="reduce-discard" disabled={busy} onClick={onDiscard} title={t('mesh.reduce.discardTitle')}>
              {t('mesh.reduce.discard')}
            </button>
            <ExportMeshButton
              testId="export-reduced-mesh"
              disabled={busy}
              onExport={onExport}
              title={t('mesh.reduce.exportTitle')}
            />
            <button
              className="primary"
              data-test="reduce-apply"
              disabled={busy}
              onClick={onApply}
              title={t('mesh.reduce.applyTitle')}
            >
              {t('mesh.reduce.apply')}
            </button>
          </div>
        </div>
      )}
    </>
  )
}
