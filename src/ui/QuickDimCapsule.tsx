// SPDX-License-Identifier: AGPL-3.0-only
// Floating top-of-viewport quick dimension capsule for general browse mode:
// single-select a diameter feature or Ctrl-select 2 features to create
// diameter, distance, or angle dimensions in one click without opening a form.

import { useMemo } from 'react'
import {
  DIMENSION_TYPES,
  assignDimensionRefs,
  evaluateDimension,
  type Dimension,
} from '../core/dimensions'
import { hasDiameter } from '../core/elements/assumed'
import type { FitData } from '../core/types'
import { useStore } from '../state/store'
import { useShell } from '../state/shellStore'
import { usePrefs } from '../state/prefsStore'
import { localizeMeasureName } from './measureZhTw'
import { useT } from '../i18n'

interface QuickAction {
  key: 'diameter' | 'distance' | 'angle'
  label: string
  type: Dimension['type']
  refs: number[]
}

export function QuickDimCapsule() {
  const { t, lang } = useT()
  const workspace = useShell((s) => s.workspace)
  const noviceMode = usePrefs((s) => s.noviceMode)
  const elements = useStore((s) => s.elements)
  const quickSelectIds = useStore((s) => s.quickSelectIds)
  const draft = useStore((s) => s.draft)
  const dimDraft = useStore((s) => s.dimDraft)
  const sectionDraft = useStore((s) => s.sectionDraft)
  const alignDraft = useStore((s) => s.alignDraft)
  const scaleDraft = useStore((s) => s.scaleDraft)
  const quickCommitDimension = useStore((s) => s.quickCommitDimension)
  const clearQuickSelect = useStore((s) => s.clearQuickSelect)

  const active =
    workspace === 'elements' &&
    !noviceMode &&
    !draft &&
    !dimDraft &&
    !sectionDraft &&
    !alignDraft &&
    !scaleDraft &&
    quickSelectIds.length > 0

  const selected = useMemo(() => {
    if (!active) return []
    return quickSelectIds
      .map((id) => elements.find((e) => e.id === id && e.fit))
      .filter((e): e is (typeof elements)[number] & { fit: FitData } => Boolean(e && e.fit))
  }, [active, quickSelectIds, elements])

  const actions = useMemo<QuickAction[]>(() => {
    if (selected.length === 1) {
      const el = selected[0]
      if (hasDiameter(el.fit) || el.kind === 'circle' || el.kind === 'cylinder' || el.kind === 'sphere' || el.kind === 'torus') {
        const diamType =
          DIMENSION_TYPES.find((t) => t.group === 'size' && t.slots.length === 1 && t.id.includes('diam')) ??
          DIMENSION_TYPES.find((t) => t.group === 'size' && t.slots.length === 1)
        if (diamType) {
          const val = evaluateDimension(diamType.id, [el.fit], { anchor: 'center' })
          if (!val.invalid) {
            return [{ key: 'diameter', label: t('coord.qdc.diam'), type: diamType.id, refs: [el.id] }]
          }
        }
      }
      return []
    }

    if (selected.length === 2) {
      const picks = selected.map((e) => ({ id: e.id, kind: e.kind }))
      const byId = new Map(selected.map((e) => [e.id, e.fit]))
      const found: QuickAction[] = []
      let hasDist = false
      let hasAngle = false

      for (const dt of DIMENSION_TYPES) {
        if (dt.family !== 'dimension' || dt.slots.length !== 2) continue
        const isDist = dt.group === 'distance' || dt.id.includes('dist')
        const isAngle = dt.group === 'angle' || dt.id.includes('angle')
        if (!isDist && !isAngle) continue
        if (isDist && hasDist) continue
        if (isAngle && hasAngle) continue

        const assigned = assignDimensionRefs(dt.id, picks)
        if (assigned.some((r) => r === null)) continue
        const refIds = assigned as number[]
        const fits = refIds.map((r) => byId.get(r)).filter((f): f is FitData => f !== undefined)
        if (fits.length !== 2) continue
        const val = evaluateDimension(dt.id, fits, { anchor: 'center' })
        if (val.invalid) continue

        if (isDist) {
          hasDist = true
          found.push({ key: 'distance', label: t('coord.qdc.dist'), type: dt.id, refs: refIds })
        } else if (isAngle) {
          hasAngle = true
          found.push({ key: 'angle', label: t('coord.qdc.angle'), type: dt.id, refs: refIds })
        }
      }
      return found
    }

    return []
  }, [selected, lang])

  if (!active || selected.length === 0) return null

  const names = selected.map((e) => localizeMeasureName(e.name))

  return (
    <div className="quick-dim-capsule-wrap" data-test="quick-dim-capsule">
      <div className="quick-dim-capsule">
        {selected.length === 1 ? (
          <>
            <span className="qdc-label">
              {t('coord.qdc.selectedOpen')}
              <b>{names[0]}</b>
              {t('coord.qdc.selectedClose')}
            </span>
            {actions.map((act) => (
              <button
                key={act.key}
                type="button"
                className="qdc-btn primary"
                data-test={`quick-dim-${act.key}`}
                onClick={() => quickCommitDimension(act.type, act.refs)}
              >
                {act.label}
              </button>
            ))}
            <span className="qdc-sep" />
            <span className="qdc-hint">
              {actions.length > 0 ? (
                <>
                  {t('coord.qdc.holdPrefix')}
                  <kbd>Ctrl</kbd>
                  {t('coord.qdc.holdDist')}
                </>
              ) : (
                <>
                  {t('coord.qdc.holdPrefix')}
                  <kbd>Ctrl</kbd>
                  {t('coord.qdc.holdDistAngle')}
                </>
              )}
            </span>
          </>
        ) : (
          <>
            <span className="qdc-label">
              {t('coord.qdc.selectedOpen')}
              <b>{names[0]}</b>
              {t('coord.qdc.selectedPairSep')}
              <b>{names[1]}</b>
              {t('coord.qdc.selectedClose')}
            </span>
            {actions.length > 0 ? (
              <div className="qdc-actions">
                {actions.map((act, idx) => (
                  <button
                    key={act.key}
                    type="button"
                    className={`qdc-btn${idx === 0 ? ' primary' : ''}`}
                    data-test={`quick-dim-${act.key}`}
                    onClick={() => quickCommitDimension(act.type, act.refs)}
                  >
                    {act.label}
                  </button>
                ))}
              </div>
            ) : (
              <span className="qdc-hint">{t('coord.qdc.incompatible')}</span>
            )}
          </>
        )}
        <span className="qdc-sep" />
        <button
          type="button"
          className="qdc-cancel"
          data-test="quick-dim-cancel"
          onClick={clearQuickSelect}
          title={t('coord.qdc.cancelTitle')}
        >
          <kbd>Esc</kbd> {t('coord.common.cancel')}
        </button>
      </div>
    </div>
  )
}
