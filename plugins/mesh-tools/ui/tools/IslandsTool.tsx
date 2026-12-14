// SPDX-License-Identifier: AGPL-3.0-only
// Remove islands: the specks floating off the scan, under a size, found,
// marked on the part and deleted once asked.

import { useLength } from '../../../../src/app/useUnits'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { useMeshTools } from '../../state/meshStore'
import { SurveyWait } from '../SurveyWait'
import { count, typedLen } from '../meshFormat'

export function IslandsTool({ ready, busy, onRemove }: { ready: boolean; busy: boolean; onRemove: () => void }) {
  const { t } = useT()
  const pieceSize = useMeshTools((s) => s.pieceSize)
  const setPieceSize = useMeshTools((s) => s.setPieceSize)
  const survey = useMeshTools((s) => s.survey)
  const editing = useMeshTools((s) => s.editing)
  const confirming = useMeshTools((s) => s.confirming)
  const setConfirming = useMeshTools((s) => s.setConfirming)
  const len = useLength()
  // A count for another size than the one in the field is on its way out.
  const s = survey && survey.minSize === pieceSize ? survey : null
  const removable = s !== null && s.islands > 0 && s.islands < s.pieces
  const islands = (n: number) => t(n === 1 ? 'mesh.islands.countOne' : 'mesh.islands.countMany', { count: count(n) })

  return (
    <div className="group" data-test="islands-tool">
      <div className="sec-head">
        {t('mesh.islands.title')}
        <InfoDot title={t('mesh.islands.infoTitle')}>
          <p>
            {t('mesh.islands.infoPre')}
            <b>Ctrl+Z</b>
            {t('mesh.islands.infoPost')}
          </p>
        </InfoDot>
      </div>

      <NumberField
        label={t('mesh.islands.sizeLabel')}
        testId="islands-size"
        value={pieceSize}
        step={0.5}
        min={0.001}
        kind="length"
        disabled={busy}
        onCommit={setPieceSize}
        hint={t('mesh.islands.sizeHint')}
      />

      {ready && !s && <SurveyWait looking={t('mesh.islands.looking')} />}
      {s && (
        <>
          <div className="kv" data-test="islands-pieces">
            <span className="name">{t('mesh.islands.piecesLabel')}</span>
            <b>{count(s.pieces)}</b>
          </div>
          <div className="kv" data-test="islands-count">
            <span className="name">{t('mesh.islands.islandsUnder', { size: typedLen(s.minSize, len.units) })}</span>
            <b>
              {count(s.islands)} · {count(s.islandTriangles)} △
            </b>
          </div>
          {removable && (
            <p className="hint" data-test="islands-gap">
              {t('mesh.islands.gap', {
                largest: len.fmt(s.largestIsland!, 2),
                smallestKept: len.fmt(s.smallestKept!, 2),
              })}
            </p>
          )}
          {s.islands === 0 && (
            <p className="hint" data-test="islands-none">
              {s.smallestKept !== null && s.pieces > 1
                ? t('mesh.islands.noneWithSmallest', { smallest: len.fmt(s.smallestKept, 2) })
                : t('mesh.islands.none')}
            </p>
          )}
          {s.islands > 0 && s.islands === s.pieces && (
            <p className="warnnote" data-test="islands-all">
              {t('mesh.islands.allWarn')}
            </p>
          )}
        </>
      )}

      {confirming && removable ? (
        <div className="confirmbox" data-test="islands-confirm" role="alertdialog" aria-label={t('mesh.islands.confirmAria')}>
          <p>
            {t('mesh.islands.confirmPre')}
            <b>{islands(s.islands)}</b>
            {t('mesh.islands.confirmPost', { triangles: count(s.islandTriangles) })}
          </p>
          <p className="hint">{t('mesh.islands.undoHint')}</p>
          <div className="toolrow">
            <button data-test="islands-keep" onClick={() => setConfirming(false)} title={t('mesh.islands.keepTitle')}>
              {t('mesh.islands.keep')}
            </button>
            <button
              className="primary"
              data-test="islands-delete"
              data-confirm={1}
              disabled={busy}
              onClick={onRemove}
              title={t('mesh.islands.deleteTitle')}
            >
              {t('mesh.islands.deleteCount', { islands: islands(s.islands) })}
            </button>
          </div>
        </div>
      ) : (
        <button
          className="primary block"
          data-test="remove-islands"
          disabled={!ready || busy || !removable}
          onClick={() => setConfirming(true)}
        >
          {editing ? (
            <>
              <span className="spinner" />
              {t('mesh.islands.removing')}
            </>
          ) : removable ? (
            t('mesh.islands.removeCount', { islands: islands(s.islands) })
          ) : (
            t('mesh.islands.removeBtn')
          )}
        </button>
      )}
    </div>
  )
}
