// SPDX-License-Identifier: AGPL-3.0-only
// Shell: a closed part hollowed to a wall, or an open surface thickened to
// one, on the side chosen.

import { useShallow } from 'zustand/react/shallow'
import { useLength } from '../../../../src/app/useUnits'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import type { ThickenSide } from '../../core/offset'
import { shellModeOf, useMeshTools } from '../../state/meshStore'
import { count, typedLen } from '../meshFormat'
import { SurveyWait } from '../SurveyWait'

const SIDES: { id: ThickenSide; labelKey: string; titleKey: string }[] = [
  { id: 'in', labelKey: 'mesh.shell.sideIn', titleKey: 'mesh.shell.sideInTitle' },
  { id: 'out', labelKey: 'mesh.shell.sideOut', titleKey: 'mesh.shell.sideOutTitle' },
  { id: 'both', labelKey: 'mesh.shell.sideBoth', titleKey: 'mesh.shell.sideBothTitle' },
]

export function ShellTool({ ready, busy, onShell }: { ready: boolean; busy: boolean; onShell: (mode: 'hollow' | 'thicken') => void }) {
  const { t } = useT()
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the cut preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      editing: s.editing,
      setShellSide: s.setShellSide,
      setShellThickness: s.setShellThickness,
      setTool: s.setTool,
      shellSide: s.shellSide,
      shellSurvey: s.shellSurvey,
      shellThickness: s.shellThickness,
    })),
  )
  const survey = m.shellSurvey
  const mode = survey ? shellModeOf(survey) : null
  const len = useLength()
  const thick = typedLen(m.shellThickness, len.units)
  const twice = typedLen(2 * m.shellThickness, len.units)
  const way =
    m.shellSide === 'out'
      ? t('mesh.shell.wayOut')
      : m.shellSide === 'both'
        ? t('mesh.shell.wayBoth')
        : t('mesh.shell.wayIn')

  return (
    <div className="group" data-test="shell-tool">
      <div className="sec-head">
        {t('mesh.shell.title')}
        <InfoDot title={t('mesh.shell.infoTitle')}>
          <p>
            <b>{t('mesh.shell.infoClosed')}</b>
            {t('mesh.shell.infoMid1')}
            <b>{t('mesh.shell.infoOpen')}</b>
            {t('mesh.shell.infoMid2')}
            <b>Ctrl+Z</b>
            {t('mesh.shell.infoPost')}
          </p>
        </InfoDot>
      </div>

      <NumberField
        label={mode === 'hollow' ? t('mesh.shell.wallLabel') : t('mesh.shell.thicknessLabel')}
        testId="shell-thickness"
        value={m.shellThickness}
        step={0.5}
        min={0.001}
        kind="length"
        disabled={busy}
        onCommit={m.setShellThickness}
        hint={t('mesh.shell.thicknessHint')}
      />

      {mode !== null && mode !== 'hollow' && (
        <div className="moderow shell-sides" role="radiogroup" aria-label={t('mesh.shell.sidesAria')}>
          {SIDES.map((x) => (
            <button
              key={x.id}
              role="radio"
              aria-checked={m.shellSide === x.id}
              className={m.shellSide === x.id ? 'on' : undefined}
              data-test={`shell-side-${x.id}`}
              disabled={busy}
              onClick={() => m.setShellSide(x.id)}
              title={t(x.titleKey)}
            >
              {t(x.labelKey)}
            </button>
          ))}
        </div>
      )}

      {ready && survey === null && <SurveyWait looking={t('mesh.shell.looking')} />}
      {survey && mode === 'hollow' && (
        <p className="hint" data-test="shell-closed">
          {t('mesh.shell.closedHint', { thickness: thick, twice })}
          {survey.bad > 0
            ? t(survey.bad === 1 ? 'mesh.shell.badEdgesOne' : 'mesh.shell.badEdgesMany', { count: count(survey.bad) })
            : ''}
        </p>
      )}
      {survey && mode === 'thicken' && (
        <p className="hint" data-test="shell-open">
          {t(survey.rims === 1 ? 'mesh.shell.openHintOne' : 'mesh.shell.openHintMany', {
            rims: count(survey.rims),
            way,
            thickness: thick,
          })}
        </p>
      )}
      {survey && mode === 'holes' && (
        <p className="warnnote" data-test="shell-holes">
          {t(survey.holes === 1 ? 'mesh.shell.holesWarnOne' : 'mesh.shell.holesWarnMany', {
            holes: count(survey.holes),
            size: typedLen(survey.holeSize, len.units),
          })}
        </p>
      )}

      {mode === 'holes' ? (
        <div className="toolrow">
          <button data-test="shell-thicken-anyway" disabled={!ready || busy} onClick={() => onShell('thicken')} title={t('mesh.shell.thickenAnywayTitle')}>
            {t('mesh.shell.thickenAnyway')}
          </button>
          <button className="primary" data-test="shell-fill-first" data-confirm={1} disabled={busy} onClick={() => m.setTool('holes')} title={t('mesh.shell.fillFirstTitle')}>
            {t('mesh.shell.fillFirst')}
          </button>
        </div>
      ) : (
        <button
          className="primary block"
          data-test="shell-run"
          data-confirm={1}
          disabled={!ready || busy || mode === null}
          onClick={() => mode && onShell(mode === 'hollow' ? 'hollow' : 'thicken')}
        >
          {m.editing ? (
            <>
              <span className="spinner" />
              {mode === 'hollow' ? t('mesh.shell.hollowing') : t('mesh.shell.thickening')}
            </>
          ) : mode === 'hollow' ? (
            t('mesh.shell.runHollow', { thickness: thick })
          ) : mode === 'thicken' ? (
            t('mesh.shell.runThicken', { way, thickness: thick })
          ) : (
            t('mesh.shell.runDefault')
          )}
        </button>
      )}
    </div>
  )
}
