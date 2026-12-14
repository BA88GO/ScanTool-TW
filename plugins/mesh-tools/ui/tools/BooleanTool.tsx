// SPDX-License-Identifier: AGPL-3.0-only
// Boolean: the scan joined with, cut by or intersected with the solids the
// workspace has.

import { useSolids } from '../../../../src/app/solids'
import { useStore } from '../../../../src/state/store'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { booleanSolids, elementSolidsKey } from '../../app/booleanSolids'
import type { BooleanOp } from '../../core/boolean'
import { useMeshTools } from '../../state/meshStore'
import { count } from '../meshFormat'

const BOOLEAN_OPS: { id: BooleanOp; labelKey: string; titleKey: string }[] = [
  { id: 'subtract', labelKey: 'mesh.boolean.opSubtract', titleKey: 'mesh.boolean.opSubtractTitle' },
  { id: 'add', labelKey: 'mesh.boolean.opAdd', titleKey: 'mesh.boolean.opAddTitle' },
  { id: 'intersect', labelKey: 'mesh.boolean.opIntersect', titleKey: 'mesh.boolean.opIntersectTitle' },
]

export function BooleanTool({ ready, busy, onBoolean }: { ready: boolean; busy: boolean; onBoolean: () => void }) {
  const { t } = useT()
  const op = useMeshTools((s) => s.boolOp)
  const setOp = useMeshTools((s) => s.setBoolOp)
  const chosen = useMeshTools((s) => s.boolSolids)
  const toggleSolid = useMeshTools((s) => s.toggleBoolSolid)
  const setSolids = useMeshTools((s) => s.setBoolSolids)
  const closed = useMeshTools((s) => s.boolClosed)
  const editing = useMeshTools((s) => s.editing)
  const bySource = useSolids((s) => s.bySource)
  // Followed so the list is redrawn when a measured solid comes, goes or
  // changes; read whole below.
  useStore((s) => elementSolidsKey(s.elements))
  const solids = booleanSolids(bySource)
  const inHand = solids.filter((x) => chosen.includes(x.key)).length
  const open = closed !== null && (closed.open > 0 || closed.bad > 0)

  const openParts = closed
    ? [
        closed.open > 0
          ? t(closed.open === 1 ? 'mesh.boolean.openEdgeOne' : 'mesh.boolean.openEdgeMany', { count: count(closed.open) })
          : '',
        closed.bad > 0
          ? t(closed.bad === 1 ? 'mesh.boolean.badEdgeOne' : 'mesh.boolean.badEdgeMany', { count: count(closed.bad) })
          : '',
      ]
        .filter(Boolean)
        .join(t('mesh.boolean.edgeJoin'))
    : ''

  return (
    <div className="group" data-test="boolean-tool">
      <div className="sec-head">
        {t('mesh.boolean.title')}
        <InfoDot title={t('mesh.boolean.infoTitle')}>
          <p>
            {t('mesh.boolean.infoPre')}
            <b>{t('mesh.boolean.opSubtract')}</b>
            {t('mesh.boolean.infoComma')}
            <b>{t('mesh.boolean.opAdd')}</b>
            {t('mesh.boolean.infoOr')}
            <b>{t('mesh.boolean.opIntersect')}</b>
            {t('mesh.boolean.infoMid')}
            <b>{t('mesh.boolean.fillHoles')}</b>
            {t('mesh.boolean.infoMid2')}
            <b>Ctrl+Z</b>
            {t('mesh.boolean.infoPost')}
          </p>
        </InfoDot>
      </div>

      <div className="moderow boolean-ops" role="radiogroup" aria-label={t('mesh.boolean.opAria')}>
        {BOOLEAN_OPS.map((o) => (
          <button
            key={o.id}
            role="radio"
            aria-checked={op === o.id}
            className={op === o.id ? 'on' : undefined}
            data-test={`boolean-${o.id}`}
            disabled={busy}
            title={t(o.titleKey)}
            onClick={() => setOp(o.id)}
          >
            {t(o.labelKey)}
          </button>
        ))}
      </div>

      {solids.length > 1 && (
        <div className="toolrow boolean-pick">
          <button
            data-test="boolean-select-all"
            disabled={busy || inHand === solids.length}
            title={t('mesh.boolean.selectAllTitle')}
            onClick={() => setSolids(solids.map((x) => x.key))}
          >
            {t('mesh.boolean.selectAll')}
          </button>
          <button
            data-test="boolean-select-none"
            disabled={busy || inHand === 0}
            title={t('mesh.boolean.unselectAllTitle')}
            onClick={() => setSolids([])}
          >
            {t('mesh.boolean.unselectAll')}
          </button>
        </div>
      )}
      {solids.length > 0 && (
        <div className="boolean-solids" role="group" aria-label={t('mesh.boolean.solidsAria')} data-test="boolean-solids">
          {solids.map((x) => (
            <label key={x.key} className="checkrow" data-test="boolean-solid" data-key={x.key}>
              <input type="checkbox" checked={chosen.includes(x.key)} disabled={busy} onChange={() => toggleSolid(x.key)} />
              <span>
                {x.name} <i>· {x.source}</i>
              </span>
            </label>
          ))}
        </div>
      )}
      {solids.length > 0 && (
        <p className="hint" data-test="boolean-pick-hint">
          {inHand === 0
            ? solids.length === 1
              ? t('mesh.boolean.pickOneNone')
              : t('mesh.boolean.pickManyNone', { total: solids.length })
            : solids.length === 1
              ? t('mesh.boolean.pickOneSelected')
              : t('mesh.boolean.pickManySelected', { selected: inHand, total: solids.length })}
        </p>
      )}
      {solids.length === 0 && (
        <p className="hint" data-test="boolean-no-solid">
          {t('mesh.boolean.noSolid')}
        </p>
      )}

      {ready && (
        <p className={'hint' + (open ? ' warn' : '')} data-test="boolean-closed">
          {closed === null
            ? t('mesh.boolean.checkingClosed')
            : open
              ? t('mesh.boolean.notClosed', { details: openParts })
              : t('mesh.boolean.closed')}
        </p>
      )}

      <button className="primary block" data-test="boolean-run" data-confirm={1} disabled={!ready || busy || inHand === 0 || open} onClick={onBoolean}>
        {editing ? (
          <>
            <span className="spinner" />
            {t('mesh.boolean.working')}
          </>
        ) : (
          t('mesh.boolean.run')
        )}
      </button>
    </div>
  )
}
