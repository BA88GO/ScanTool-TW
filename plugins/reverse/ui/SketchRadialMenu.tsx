// SPDX-License-Identifier: AGPL-3.0-only
// Compact 5-button radial quick menu shown around a short-clicked line, arc
// or circle in 2D Sketch select mode so constraints and edits stay under the
// cursor without travelling back to the side panel.

import { useEffect } from 'react'
import { useT } from '../../../src/i18n'
import { useReverse } from '../state/reStore'
import { KeyIcon, type KeyIconName } from './reIcons'
import { useSketchOffset } from './sketchOffsetState'

const SKETCH_RADIAL_RADIUS_PX = 76

export interface SketchRadialAnchor {
  x: number
  y: number
}

export function SketchRadialMenu({
  anchor,
  onClose,
}: {
  anchor: SketchRadialAnchor | null
  onClose: () => void
}) {
  const { t } = useT()
  const draft = useReverse((s) => s.sketchDraft)
  const offsetActive = useSketchOffset((s) => s.active)

  useEffect(() => {
    if (!anchor) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [anchor, onClose])

  if (!anchor || !draft || draft.tool !== 'select' || offsetActive || draft.selection.length === 0) return null

  // Inspect the first selected entity to decide whether Horiz/Vert applies and
  // which orientation matches its current angle (or toggles an existing one).
  const selectedEntities = draft.selection
    .map((id) => draft.sketch.entities.find((e) => e.id === id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e))

  const hasTarget = selectedEntities.some((e) => e.kind === 'line' || e.kind === 'arc' || e.kind === 'circle')
  if (!hasTarget) return null

  const firstLine = selectedEntities.find((e) => e.kind === 'line')
  let hvKind: 'horizontal' | 'vertical' | null = null
  if (firstLine && firstLine.kind === 'line') {
    const existingH = draft.sketch.constraints.some((c) => c.kind === 'horizontal' && c.entity === firstLine.id)
    const existingV = draft.sketch.constraints.some((c) => c.kind === 'vertical' && c.entity === firstLine.id)
    if (existingH && !existingV) {
      hvKind = 'vertical'
    } else if (existingV && !existingH) {
      hvKind = 'horizontal'
    } else {
      const dx = Math.abs(firstLine.b[0] - firstLine.a[0])
      const dy = Math.abs(firstLine.b[1] - firstLine.a[1])
      hvKind = dx >= dy ? 'horizontal' : 'vertical'
    }
  }

  const allFixed = selectedEntities.length > 0 && selectedEntities.every((e) => Boolean(e.fixed))
  const allConstruction = selectedEntities.length > 0 && selectedEntities.every((e) => Boolean(e.construction))

  const re = useReverse.getState
  const actions: {
    key: string
    icon: KeyIconName
    label: string
    title: string
    disabled?: boolean
    active?: boolean
    run: () => void
  }[] = [
    {
      key: 'dimension',
      icon: 'dimDistance',
      label: t('rev.sketch.radial.dimension'),
      title: t('rev.sketch.radial.dimensionTitle'),
      run: () => re().dimensionSelection(),
    },
    {
      key: 'hv',
      icon: hvKind === 'vertical' ? 'vertical' : 'horizontal',
      label: hvKind === 'vertical' ? t('rev.sketch.radial.vertical') : hvKind === 'horizontal' ? t('rev.sketch.radial.horizontal') : t('rev.sketch.radial.hv'),
      title: t('rev.sketch.radial.hvTitle'),
      disabled: hvKind === null,
      run: () => {
        if (hvKind) re().addRelation(hvKind)
      },
    },
    {
      key: 'fix',
      icon: 'fix',
      label: t('rev.sketch.radial.fix'),
      title: t('rev.sketch.radial.fixTitle'),
      active: allFixed,
      run: () => re().toggleFixedSelected(),
    },
    {
      key: 'construction',
      icon: 'construction',
      label: t('rev.sketch.radial.construction'),
      title: t('rev.sketch.radial.constructionTitle'),
      active: allConstruction,
      run: () => re().toggleConstructionSelected(),
    },
    {
      key: 'delete',
      icon: 'deleteFace',
      label: t('rev.sketch.radial.delete'),
      title: t('rev.sketch.radial.deleteTitle'),
      run: () => re().deleteSelected(),
    },
  ]

  // Clamp center inside viewport so no button is clipped near screen edges.
  const padX = SKETCH_RADIAL_RADIUS_PX + 54
  const padY = SKETCH_RADIAL_RADIUS_PX + 46
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720
  const cx = Math.max(padX, Math.min(vw - padX, anchor.x))
  const cy = Math.max(padY, Math.min(vh - padY, anchor.y))

  return (
    <div
      className="re-radial-root re-radial-sketch"
      data-test="sketch-radial-menu"
      style={{ left: cx, top: cy }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="re-radial-center" aria-hidden="true" />
      {actions.map((a, idx) => {
        const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / actions.length
        const bx = Math.round(Math.cos(angle) * SKETCH_RADIAL_RADIUS_PX)
        const by = Math.round(Math.sin(angle) * SKETCH_RADIAL_RADIUS_PX)
        return (
          <button
            key={a.key}
            type="button"
            className={'re-radial-btn' + (a.active ? ' active' : '') + (a.key === 'delete' ? ' danger' : '')}
            data-test={`sketch-radial-${a.key}`}
            title={a.title}
            disabled={a.disabled}
            style={{ '--rx': `${bx}px`, '--ry': `${by}px` } as React.CSSProperties}
            onClick={() => {
              a.run()
              onClose()
            }}
          >
            <KeyIcon name={a.icon} size={14} />
            <span className="re-radial-label">{a.label}</span>
          </button>
        )
      })}
    </div>
  )
}
