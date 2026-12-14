// SPDX-License-Identifier: AGPL-3.0-only
// Fill holes: the gaps in the scan under a size closed, flat or following
// the surface round them.

import { useLength } from '../../../../src/app/useUnits'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { useMeshTools } from '../../state/meshStore'
import { SurveyWait } from '../SurveyWait'
import { count, typedLen } from '../meshFormat'

export function HolesTool({ ready, busy, onFill }: { ready: boolean; busy: boolean; onFill: () => void }) {
  const { t } = useT()
  const holeSize = useMeshTools((s) => s.holeSize)
  const setHoleSize = useMeshTools((s) => s.setHoleSize)
  const fillMode = useMeshTools((s) => s.fillMode)
  const setFillMode = useMeshTools((s) => s.setFillMode)
  const survey = useMeshTools((s) => s.holeSurvey)
  const editing = useMeshTools((s) => s.editing)
  const len = useLength()
  // A count for another size than the one in the field is on its way out.
  const s = survey && survey.maxSize === holeSize ? survey : null
  const holes = (n: number) => t(n === 1 ? 'mesh.holes.countOne' : 'mesh.holes.countMany', { count: count(n) })

  return (
    <div className="group" data-test="holes-tool">
      <div className="sec-head">
        {t('mesh.holes.title')}
        <InfoDot title={t('mesh.holes.infoTitle')}>
          <p>{t('mesh.holes.info1')}</p>
          <p>
            <b>{t('mesh.holes.modeCurved')}</b>
            {t('mesh.holes.info2Mid1')}
            <b>{t('mesh.holes.modeFlat')}</b>
            {t('mesh.holes.info2Mid2')}
            <b>Ctrl+Z</b>
            {t('mesh.holes.info2Post')}
          </p>
        </InfoDot>
      </div>

      <NumberField
        label={t('mesh.holes.sizeLabel')}
        testId="holes-size"
        value={holeSize}
        step={0.5}
        min={0.001}
        kind="length"
        disabled={busy}
        onCommit={setHoleSize}
        hint={t('mesh.holes.sizeHint')}
      />

      <div className="field">
        <span>{t('mesh.holes.modeLabel')}</span>
        <div className="moderow" role="radiogroup" aria-label={t('mesh.holes.modeAria')}>
          {(['curved', 'flat'] as const).map((mode) => (
            <button
              key={mode}
              role="radio"
              aria-checked={fillMode === mode}
              className={fillMode === mode ? 'on' : undefined}
              data-test={`fill-${mode}`}
              disabled={busy}
              onClick={() => setFillMode(mode)}
              title={mode === 'curved' ? t('mesh.holes.modeCurvedTitle') : t('mesh.holes.modeFlatTitle')}
            >
              {mode === 'curved' ? t('mesh.holes.modeCurved') : t('mesh.holes.modeFlat')}
            </button>
          ))}
        </div>
      </div>

      {ready && !s && <SurveyWait looking={t('mesh.holes.looking')} />}
      {s && (
        <>
          <div className="kv" data-test="holes-rims">
            <span className="name">{t('mesh.holes.openRims')}</span>
            <b>{count(s.rims)}</b>
          </div>
          <div className="kv" data-test="holes-count">
            <span className="name">{t('mesh.holes.holesUnder', { size: typedLen(s.maxSize, len.units) })}</span>
            <b>{count(s.holes)}</b>
          </div>
          {s.holes > 0 && (
            <p className="hint" data-test="holes-gap">
              {s.smallestOpen !== null
                ? t('mesh.holes.gapWithOpen', {
                    largest: len.fmt(s.largestHole!, 2),
                    smallestOpen: len.fmt(s.smallestOpen, 2),
                  })
                : t('mesh.holes.gapOnly', { largest: len.fmt(s.largestHole!, 2) })}
            </p>
          )}
          {s.rims === 0 && (
            <p className="hint" data-test="holes-closed">
              {t('mesh.holes.closed')}
            </p>
          )}
          {s.rims > 0 && s.holes === 0 && (
            <p className="hint" data-test="holes-none">
              {t('mesh.holes.none', { smallest: len.fmt(s.smallestOpen!, 2) })}
            </p>
          )}
        </>
      )}

      <button
        className="primary block"
        data-test="fill-holes"
        data-confirm={1}
        disabled={!ready || busy || !s || s.holes === 0}
        onClick={onFill}
      >
        {editing ? (
          <>
            <span className="spinner" />
            {t('mesh.holes.filling')}
          </>
        ) : s && s.holes > 0 ? (
          t('mesh.holes.fillCount', { holes: holes(s.holes) })
        ) : (
          t('mesh.holes.fillBtn')
        )}
      </button>
    </div>
  )
}
