// SPDX-License-Identifier: AGPL-3.0-only
// The edited copy of the scan: the edits it carries, the copy put to use or
// discarded, and its deviation from the scan it was made from.

import { useStore } from '../../../src/state/store'
import { useUnits } from '../../../src/app/useUnits'
import { useT } from '../../../src/i18n'
import { InfoDot } from '../../../src/ui/InfoDot'
import { ExportMeshButton } from '../../../src/ui/ExportMeshButton'
import type { MeshFormat } from '../../../src/core/exportMesh'
import { scanEditFigure, scanEditText, useMeshTools } from '../state/meshStore'
import { count } from './meshFormat'

/** The copy of the scan the tools have edited, and what to do with it: the
 *  edits made on it, how large it is, and the buttons that take it into use
 *  or throw it away. */
export function EditedCopy({ busy, onUse, onDiscard, onExport }: { busy: boolean; onUse: () => void; onDiscard: () => void; onExport: (format: MeshFormat) => void }) {
  const { t } = useT()
  const pending = useMeshTools((s) => s.pending)
  const triangles = useMeshTools((s) => s.copyTriangles)
  const scanTriangles = useStore((s) => s.triangleCount)
  const units = useUnits()
  if (triangles === null) return null

  return (
    <div className="group" data-test="edited-copy">
      <div className="sec-head">
        {t('mesh.edited.title')}
        <InfoDot title={t('mesh.edited.infoTitle')}>
          <p>
            {t('mesh.edited.infoPre')}
            <b>{t('mesh.edited.useForAnalysis')}</b>
            {t('mesh.edited.infoMid')}
            <b>Ctrl+Z</b>
            {t('mesh.edited.infoPost')}
          </p>
        </InfoDot>
      </div>
      <div className="kv" data-test="edited-triangles">
        <span className="name">{t('mesh.edited.triangles')}</span>
        <b>
          {count(triangles)}
          <span className="dim">{t('mesh.edited.scanInUse', { count: count(scanTriangles) })}</span>
        </b>
      </div>
      {pending.map((e, i) => (
        <div key={i} className="kv" data-test="pending-edit">
          <span className="name">{scanEditText(e, units)}</span>
          <b>{scanEditFigure(e, units)}</b>
        </div>
      ))}
      <p className="hint">
        {t('mesh.edited.hintPre')}
        <b>{t('mesh.edited.deviation')}</b>
        {t('mesh.edited.hintPost')}
      </p>
      <div className="toolrow">
        <button data-test="discard-edited" disabled={busy} onClick={onDiscard} title={t('mesh.edited.discardTitle')}>
          {t('mesh.edited.discard')}
        </button>
        <ExportMeshButton
          testId="export-edited"
          disabled={busy}
          onExport={onExport}
          title={t('mesh.edited.exportTitle')}
        />
        <button
          className="primary"
          data-test="use-edited"
          disabled={busy}
          onClick={onUse}
          title={t('mesh.edited.useTitle')}
        >
          {t('mesh.edited.useForAnalysis')}
        </button>
      </div>
    </div>
  )
}
