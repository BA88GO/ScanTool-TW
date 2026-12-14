// SPDX-License-Identifier: AGPL-3.0-only
// Delete marked: the surface marked by hand taken off the scan.

import { useMark } from '../../../../src/state/markStore'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { MarkTools } from '../../../../src/ui/MarkTools'
import { useMeshTools } from '../../state/meshStore'
import { count } from '../meshFormat'

export function DeleteTool({
  ready,
  busy,
  onDelete,
  onClear,
}: {
  ready: boolean
  busy: boolean
  onDelete: () => void
  onClear: () => void
}) {
  const { t } = useT()
  const marked = useMark((s) => s.count)
  const editing = useMeshTools((s) => s.editing)
  const confirming = useMeshTools((s) => s.confirming)
  const setConfirming = useMeshTools((s) => s.setConfirming)

  return (
    <div className="group" data-test="delete-tool">
      <div className="sec-head">
        {t('mesh.delete.title')}
        <InfoDot title={t('mesh.delete.infoTitle')}>
          <p>
            {t('mesh.delete.infoPre')}
            <b>{t('mesh.delete.markWindow')}</b>
            {t('mesh.delete.infoComma')}
            <b>{t('mesh.delete.markBrush')}</b>
            {t('mesh.delete.infoOr')}
            <b>{t('mesh.delete.markLasso')}</b>
            {t('mesh.delete.infoMid')}
            <b>{t('mesh.delete.fillHoles')}</b>
            {t('mesh.delete.infoMid2')}
            <b>Ctrl+Z</b>
            {t('mesh.delete.infoPost')}
          </p>
        </InfoDot>
      </div>

      <MarkTools escapeNote={t('mesh.delete.escapeNote')} onClear={onClear} />

      {confirming && marked > 0 ? (
        <div className="confirmbox" data-test="delete-confirm" role="alertdialog" aria-label={t('mesh.delete.confirmAria')}>
          <p>
            {t('mesh.delete.confirmPre')}
            <b>{t(marked === 1 ? 'mesh.delete.pointsOne' : 'mesh.delete.pointsMany', { count: count(marked) })}</b>
            {t('mesh.delete.confirmPost')}
          </p>
          <p className="hint">{t('mesh.delete.undoHint')}</p>
          <div className="toolrow">
            <button data-test="delete-keep" onClick={() => setConfirming(false)} title={t('mesh.delete.keepTitle')}>
              {t('mesh.delete.keep')}
            </button>
            <button
              className="primary"
              data-test="delete-marked-confirm"
              data-confirm={1}
              disabled={busy}
              onClick={onDelete}
              title={t('mesh.delete.deleteTitle')}
            >
              {t('mesh.delete.deleteBtn')}
            </button>
          </div>
        </div>
      ) : (
        <button
          className="primary block"
          data-test="delete-marked"
          disabled={!ready || busy || marked === 0}
          onClick={() => setConfirming(true)}
        >
          {editing ? (
            <>
              <span className="spinner" />
              {t('mesh.delete.deleting')}
            </>
          ) : (
            t('mesh.delete.run')
          )}
        </button>
      )}
      {ready && marked === 0 && !editing && <p className="hint">{t('mesh.delete.pickHint')}</p>}
    </div>
  )
}
