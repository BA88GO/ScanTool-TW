// SPDX-License-Identifier: AGPL-3.0-only
// Shapr3D-style floating frosted-glass bottom toolbar shown above the ViewBar
// during 2D Sketch Mode. Displays the full set of drawing & modification tools
// by default, and dynamically switches to the full Dimension · Relations & Edit
// toolbar whenever entities are selected in Select mode.

import { useEffect, useRef, useState } from 'react'
import { useT } from '../../../src/i18n'
import { useLength } from '../../../src/app/useUnits'
import { useStore } from '../../../src/state/store'
import { Icon } from '../../../src/ui/icons'
import type { DrawModes } from '../core/draw'
import { POLYGON_MAX_SIDES, type Constraint } from '../core/sketch'
import { useRePrefs } from '../state/rePrefs'
import { useReverse, type SketchTool } from '../state/reStore'
import { KeyIcon, type KeyIconName } from './reIcons'
import { applySketchOffset, useSketchOffset } from './sketchOffsetState'

interface DrawModeOption {
  id: string
  icon: KeyIconName
  labelKey: string
  titleKey: string
}

const SHAPE_DRAW_MODES: { [K in keyof DrawModes]: (DrawModeOption & { id: DrawModes[K] })[] } = {
  rectangle: [
    { id: 'corners', icon: 'rectangle', labelKey: 'rev.sketch.mode.rectCorners', titleKey: 'rev.sketch.mode.rectCornersTitle' },
    { id: 'center', icon: 'rectangleCenter', labelKey: 'rev.sketch.mode.rectCenter', titleKey: 'rev.sketch.mode.rectCenterTitle' },
    { id: 'threePoint', icon: 'rectangleThreePoint', labelKey: 'rev.sketch.mode.rectThreePoint', titleKey: 'rev.sketch.mode.rectThreePointTitle' },
  ],
  polygon: [
    { id: 'inscribed', icon: 'polygon', labelKey: 'rev.sketch.mode.polyInscribed', titleKey: 'rev.sketch.mode.polyInscribedTitle' },
    { id: 'circumscribed', icon: 'polygonOutside', labelKey: 'rev.sketch.mode.polyCircumscribed', titleKey: 'rev.sketch.mode.polyCircumscribedTitle' },
  ],
  circle: [
    { id: 'center', icon: 'circle', labelKey: 'rev.sketch.mode.circleCenter', titleKey: 'rev.sketch.mode.circleCenterTitle' },
    { id: 'twoPoint', icon: 'circleTwoPoint', labelKey: 'rev.sketch.mode.circleTwoPoint', titleKey: 'rev.sketch.mode.circleTwoPointTitle' },
    { id: 'threePoint', icon: 'circleThreePoint', labelKey: 'rev.sketch.mode.circleThreePoint', titleKey: 'rev.sketch.mode.circleThreePointTitle' },
  ],
  arc: [
    { id: 'threePoint', icon: 'arc', labelKey: 'rev.sketch.mode.arcThreePoint', titleKey: 'rev.sketch.mode.arcThreePointTitle' },
    { id: 'center', icon: 'arcCenter', labelKey: 'rev.sketch.mode.arcCenter', titleKey: 'rev.sketch.mode.arcCenterTitle' },
  ],
}

const isShapeTool = (tool: SketchTool): tool is keyof DrawModes =>
  tool === 'rectangle' || tool === 'polygon' || tool === 'circle' || tool === 'arc'

const DRAW_TOOLS: {
  id: SketchTool
  icon: KeyIconName
  labelKey: string
  toolKey: string
  titleKey: string
}[] = [
  { id: 'select', icon: 'select', labelKey: 'rev.sketch.bar.select', toolKey: 'rev.sketch.tool.select', titleKey: 'rev.sketch.tool.selectTitle' },
  { id: 'line', icon: 'line', labelKey: 'rev.sketch.bar.line', toolKey: 'rev.sketch.tool.line', titleKey: 'rev.sketch.tool.lineTitle' },
  { id: 'rectangle', icon: 'rectangle', labelKey: 'rev.sketch.bar.rectangle', toolKey: 'rev.sketch.tool.rectangle', titleKey: 'rev.sketch.tool.rectangleTitle' },
  { id: 'polygon', icon: 'polygon', labelKey: 'rev.sketch.bar.polygon', toolKey: 'rev.sketch.tool.polygon', titleKey: 'rev.sketch.tool.polygonTitle' },
  { id: 'circle', icon: 'circle', labelKey: 'rev.sketch.bar.circle', toolKey: 'rev.sketch.tool.circle', titleKey: 'rev.sketch.tool.circleTitle' },
  { id: 'arc', icon: 'arc', labelKey: 'rev.sketch.bar.arc', toolKey: 'rev.sketch.tool.arc', titleKey: 'rev.sketch.tool.arcTitle' },
  { id: 'spline', icon: 'spline', labelKey: 'rev.sketch.bar.spline', toolKey: 'rev.sketch.tool.spline', titleKey: 'rev.sketch.tool.splineTitle' },
  { id: 'fillet', icon: 'filletCorner', labelKey: 'rev.sketch.bar.fillet', toolKey: 'rev.sketch.tool.fillet', titleKey: 'rev.sketch.tool.filletTitle' },
  { id: 'chamfer', icon: 'chamferCorner', labelKey: 'rev.sketch.bar.chamfer', toolKey: 'rev.sketch.tool.chamfer', titleKey: 'rev.sketch.tool.chamferTitle' },
  { id: 'point', icon: 'sketchPoint', labelKey: 'rev.sketch.bar.point', toolKey: 'rev.sketch.tool.point', titleKey: 'rev.sketch.tool.pointTitle' },
  { id: 'trim', icon: 'trim', labelKey: 'rev.sketch.bar.trim', toolKey: 'rev.sketch.tool.trim', titleKey: 'rev.sketch.tool.trimTitle' },
  { id: 'project', icon: 'project', labelKey: 'rev.sketch.bar.project', toolKey: 'rev.sketch.tool.project', titleKey: 'rev.sketch.tool.projectTitle' },
]

const BAR_RELATIONS: {
  kind: Constraint['kind']
  icon: KeyIconName
  labelKey: string
  titleKey: string
}[] = [
  { kind: 'coincident', icon: 'coincident', labelKey: 'rev.sketch.bar.coincident', titleKey: 'rev.sketch.rel.coincidentTitle' },
  { kind: 'horizontal', icon: 'horizontal', labelKey: 'rev.sketch.bar.horizontal', titleKey: 'rev.sketch.rel.horizontalTitle' },
  { kind: 'vertical', icon: 'vertical', labelKey: 'rev.sketch.bar.vertical', titleKey: 'rev.sketch.rel.verticalTitle' },
  { kind: 'parallel', icon: 'parallel', labelKey: 'rev.sketch.bar.parallel', titleKey: 'rev.sketch.rel.parallelTitle' },
  { kind: 'perpendicular', icon: 'perpendicular', labelKey: 'rev.sketch.bar.perpendicular', titleKey: 'rev.sketch.rel.perpendicularTitle' },
  { kind: 'tangent', icon: 'tangent', labelKey: 'rev.sketch.bar.tangent', titleKey: 'rev.sketch.rel.tangentTitle' },
  { kind: 'concentric', icon: 'concentric', labelKey: 'rev.sketch.bar.concentric', titleKey: 'rev.sketch.rel.concentricTitle' },
  { kind: 'equal', icon: 'equal', labelKey: 'rev.sketch.bar.equal', titleKey: 'rev.sketch.rel.equalTitle' },
  { kind: 'symmetric', icon: 'symmetric', labelKey: 'rev.sketch.bar.symmetric', titleKey: 'rev.sketch.rel.symmetricTitle' },
]

const FLYOUT_OPEN_MS = 220
const FLYOUT_CLOSE_MS = 180

function BottomShapeButton({
  shape,
  label,
  title,
  active,
  onPress,
}: {
  shape: keyof DrawModes
  label: string
  title: string
  active: boolean
  onPress: () => void
}) {
  const { t } = useT()
  const current = useRePrefs((s) => s.drawModes[shape])
  const modes: DrawModeOption[] = SHAPE_DRAW_MODES[shape]
  const mode = modes.find((m) => m.id === current) ?? modes[0]
  const [open, setOpen] = useState(false)
  const timer = useRef<number | null>(null)

  const after = (ms: number, to: boolean) => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    if (ms <= 0) setOpen(to)
    else timer.current = window.setTimeout(() => setOpen(to), ms)
  }

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  return (
    <div
      className="sketch-bottom-flywrap"
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') after(open ? 0 : FLYOUT_OPEN_MS, true)
      }}
      onPointerLeave={() => after(FLYOUT_CLOSE_MS, false)}
      onFocus={(e) => {
        if (e.target.matches(':focus-visible')) after(0, true)
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) after(0, false)
      }}
    >
      <button
        type="button"
        className={'sketch-bottom-btn has-modes' + (active ? ' on' : '')}
        data-test={`sketch-bar-${shape}`}
        aria-pressed={active}
        aria-haspopup="true"
        aria-expanded={open}
        title={title}
        onClick={() => {
          if (active) after(0, true)
          onPress()
        }}
      >
        <KeyIcon name={mode.icon} size={18} />
        <span>{label}</span>
      </button>
      {open && (
        <div className="sketch-bottom-flyout" role="radiogroup" aria-label={label}>
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode.id === m.id}
              className={'sketch-bottom-flybtn' + (mode.id === m.id ? ' on' : '')}
              title={`${t(m.labelKey)} — ${t(m.titleKey)}`}
              aria-label={t(m.labelKey)}
              onClick={() => {
                useSketchOffset.getState().exit()
                useRePrefs.getState().setDrawMode(shape, m.id as never)
                useReverse.getState().setSketchTool(shape)
                after(0, false)
              }}
            >
              <KeyIcon name={m.icon} size={18} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function SketchBottomBar() {
  const { t } = useT()
  const len = useLength()
  const draft = useReverse((s) => s.sketchDraft)
  const gridSnap = useRePrefs((s) => s.gridSnap)
  const showRelations = useRePrefs((s) => s.sketchRelations)
  const polygonSides = useRePrefs((s) => s.polygonSides)
  const offsetActive = useSketchOffset((s) => s.active)
  const [offsetInput, setOffsetInput] = useState(() => String(len.units === 'in' ? 0.1 : 2))
  const [forceDrawBar, setForceDrawBar] = useState(false)

  const selectionKey = draft ? draft.selection.join(',') : ''
  const activeTool = draft?.tool ?? 'select'

  // Reset the "Back to Drawing" override whenever selection or active tool changes.
  useEffect(() => {
    setForceDrawBar(false)
  }, [selectionKey, activeTool])

  // Keep default display value and live preview distance synced with unit changes.
  useEffect(() => {
    if (!offsetActive) {
      const def = len.units === 'in' ? 0.1 : 2
      setOffsetInput(String(def))
      useSketchOffset.getState().setDistMm(len.fromDisplay(def))
    }
  }, [len.units, offsetActive, len])

  // Sync typed offset distance to the shared store for live 2D sheet preview.
  useEffect(() => {
    const raw = Number.parseFloat(offsetInput.trim())
    useSketchOffset.getState().setDistMm(Number.isFinite(raw) ? len.fromDisplay(raw) : 0)
  }, [offsetInput, len])

  // Exit offset mode cleanly when sketch closes or another tool is chosen.
  useEffect(() => {
    if (!draft || draft.tool !== 'select') {
      if (useSketchOffset.getState().active) useSketchOffset.getState().exit()
    }
  }, [draft?.tool, draft])

  // Capture Esc anywhere (offset input, popover buttons, or canvas) while Offset
  // mode is active to immediately cancel the preview and return to Select mode.
  useEffect(() => {
    if (!offsetActive) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      useSketchOffset.getState().exit()
      const re = useReverse.getState()
      re.clearSelection()
      if (re.sketchDraft && re.sketchDraft.tool !== 'select') re.setSketchTool('select')
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [offsetActive])

  if (!draft) return null

  const re = useReverse.getState
  const selectTool = (tool: SketchTool) => {
    useSketchOffset.getState().exit()
    if (tool === 'fillet' || tool === 'chamfer') {
      if (draft.selection.length === 2 && draft.tool !== tool) {
        if (tool === 'fillet') re().filletSelected()
        else re().chamferSelected()
        return
      }
      re().setSketchTool(draft.tool === tool ? 'select' : tool)
      return
    }
    re().setSketchTool(tool)
  }

  const hasOffsetTarget = draft.selection.some((id) => {
    const e = draft.sketch.entities.find((x) => x.id === id)
    return e && (e.kind === 'line' || e.kind === 'circle' || e.kind === 'arc')
  })

  const runOffset = () => {
    const raw = Number.parseFloat(offsetInput.trim())
    if (!Number.isFinite(raw) || Math.abs(raw) < 1e-6) {
      useStore.getState().setError(t('rev.sketch.bar.offsetInvalid'))
      return
    }
    if (!hasOffsetTarget) {
      useStore.getState().setError(t('rev.sketch.bar.offsetEmpty'))
      return
    }
    const distMm = len.fromDisplay(raw)
    const count = applySketchOffset(distMm)
    if (count > 0) {
      useStore.getState().setStatus(t('rev.sketch.bar.offsetDone', { count }))
      useSketchOffset.getState().exit()
    } else {
      useStore.getState().setError(t('rev.sketch.bar.offsetEmpty'))
    }
  }

  const finishSketch = () => {
    useSketchOffset.getState().exit()
    re().commitSketch()
  }

  const finishButton = (
    <>
      <span className="sketch-bottom-sep" aria-hidden="true" />
      <button
        type="button"
        className="sketch-bottom-finish"
        data-test="sketch-bar-finish"
        title={t('rev.sketch.finishTitle')}
        onClick={finishSketch}
      >
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.2 8.4 6.5 11.7 13 4.8" />
        </svg>
        <span>{t('rev.sketch.finish')}</span>
      </button>
    </>
  )

  const showRelationBar = draft.tool === 'select' && !offsetActive && draft.selection.length > 0 && !forceDrawBar

  const selectedEntities = draft.selection
    .map((id) => draft.sketch.entities.find((e) => e.id === id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e))
  const allFixed = selectedEntities.length > 0 && selectedEntities.every((e) => Boolean(e.fixed))
  const allConstruction = selectedEntities.length > 0 && selectedEntities.every((e) => Boolean(e.construction))
  const oneLine = draft.selection.length === 1 && selectedEntities[0]?.kind === 'line'

  return (
    <div
      className="sketch-bottom-wrap"
      data-test="sketch-bottom-bar"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {offsetActive && (
        <div className="sketch-offset-popover" data-test="sketch-offset-popover">
          <span className="sketch-offset-pop-label">{t('rev.sketch.bar.offsetDist')}</span>
          <div className="sketch-offset-pop-field">
            <input
              type="text"
              inputMode="decimal"
              spellCheck={false}
              value={offsetInput}
              data-test="sketch-offset-value"
              onChange={(e) => setOffsetInput(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') {
                  e.preventDefault()
                  runOffset()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  useSketchOffset.getState().exit()
                  re().clearSelection()
                  if (re().sketchDraft && re().sketchDraft!.tool !== 'select') re().setSketchTool('select')
                  e.currentTarget.blur()
                }
              }}
            />
            <i>{len.word()}</i>
          </div>
          <button
            type="button"
            className="sketch-offset-pop-btn"
            data-test="sketch-offset-flip"
            onClick={() => {
              const v = Number.parseFloat(offsetInput.trim())
              if (Number.isFinite(v)) setOffsetInput(String(-v))
            }}
          >
            {t('rev.sketch.bar.offsetFlip')}
          </button>
          <button
            type="button"
            className="primary sketch-offset-pop-btn"
            data-test="sketch-offset-apply"
            disabled={!hasOffsetTarget}
            title={hasOffsetTarget ? t('rev.sketch.bar.offsetTitle') : t('rev.sketch.bar.offsetEmpty')}
            onClick={runOffset}
          >
            {t('rev.sketch.bar.offsetApply')}
          </button>
          {!hasOffsetTarget && <span className="sketch-offset-pop-hint">{t('rev.sketch.bar.offsetEmpty')}</span>}
        </div>
      )}

      {!offsetActive && !showRelationBar && draft.tool === 'polygon' && (
        <div className="sketch-offset-popover" data-test="sketch-bar-polygon-sides">
          <span className="sketch-offset-pop-label">{t('rev.sketch.bar.polygonSides')}</span>
          <div className="sketch-polygon-stepper">
            <button
              type="button"
              className="sketch-offset-pop-btn"
              disabled={polygonSides <= 3}
              onClick={() => useRePrefs.getState().setPolygonSides(Math.max(3, polygonSides - 1))}
            >
              -
            </button>
            <span className="sketch-polygon-count">{polygonSides}</span>
            <button
              type="button"
              className="sketch-offset-pop-btn"
              disabled={polygonSides >= POLYGON_MAX_SIDES}
              onClick={() => useRePrefs.getState().setPolygonSides(Math.min(POLYGON_MAX_SIDES, polygonSides + 1))}
            >
              +
            </button>
          </div>
        </div>
      )}

      {showRelationBar ? (
        <div
          className="sketch-bottom-bar sketch-bottom-bar-rel"
          role="toolbar"
          aria-label={t('rev.sketch.bar.relAria')}
          data-test="sketch-bottom-relations"
        >
          <div className="sketch-bar-sel-group">
            <span className="sketch-bar-sel-badge" data-test="sketch-bar-sel-count">
              {t('rev.sketch.bar.selectedCount', { count: draft.selection.length })}
            </span>
            <button
              type="button"
              className="sketch-bar-back-btn"
              data-test="sketch-bar-back-draw"
              title={t('rev.sketch.bar.backToDrawTitle')}
              onClick={() => setForceDrawBar(true)}
            >
              {t('rev.sketch.bar.backToDraw')}
            </button>
          </div>

          <span className="sketch-bottom-sep" aria-hidden="true" />

          <button
            type="button"
            className="sketch-bottom-btn"
            data-test="sketch-bar-dimension"
            title={t('rev.sketch.dimensionTitle')}
            onClick={() => re().dimensionSelection()}
          >
            <Icon name="dimDistance" size={18} />
            <span>{t('rev.sketch.bar.dimension')}</span>
          </button>

          {BAR_RELATIONS.map((r) => (
            <button
              key={r.kind}
              type="button"
              className="sketch-bottom-btn"
              data-test={`sketch-bar-rel-${r.kind}`}
              title={t(r.titleKey)}
              onClick={() => re().addRelation(r.kind)}
            >
              <KeyIcon name={r.icon} size={18} />
              <span>{t(r.labelKey)}</span>
            </button>
          ))}

          <span className="sketch-bottom-sep" aria-hidden="true" />

          <button
            type="button"
            className="sketch-bottom-btn"
            data-test="sketch-bar-sharpen"
            title={t('rev.sketch.edit.sharpenTitle')}
            onClick={() => re().sharpenSelected()}
          >
            <Icon name="sharpCorner" size={18} />
            <span>{t('rev.sketch.bar.sharpen')}</span>
          </button>
          <button
            type="button"
            className={'sketch-bottom-btn' + (allFixed ? ' on' : '')}
            data-test="sketch-bar-fix"
            aria-pressed={allFixed}
            title={t('rev.sketch.edit.fixTitle')}
            onClick={() => re().toggleFixedSelected()}
          >
            <Icon name="fix" size={18} />
            <span>{t('rev.sketch.bar.fix')}</span>
          </button>
          <button
            type="button"
            className={'sketch-bottom-btn' + (allConstruction ? ' on' : '')}
            data-test="sketch-bar-construction"
            aria-pressed={allConstruction}
            title={t('rev.sketch.edit.constructionTitle')}
            onClick={() => re().toggleConstructionSelected()}
          >
            <Icon name="construction" size={18} />
            <span>{t('rev.sketch.bar.construction')}</span>
          </button>
          <button
            type="button"
            className={'sketch-bottom-btn' + (draft.pattern ? ' on' : '')}
            data-test="sketch-bar-pattern"
            aria-pressed={Boolean(draft.pattern)}
            title={t('rev.sketch.edit.patternTitle')}
            onClick={() => (draft.pattern ? re().cancelSketchPattern() : re().openSketchPattern())}
          >
            <KeyIcon name="sketchPattern" size={18} />
            <span>{t('rev.sketch.bar.pattern')}</span>
          </button>
          <button
            type="button"
            className="sketch-bottom-btn"
            data-test="sketch-bar-align"
            disabled={!oneLine}
            title={t('rev.sketch.edit.alignTitle')}
            onClick={() => re().alignToSelected()}
          >
            <Icon name="alignSheet" size={18} />
            <span>{t('rev.sketch.bar.align')}</span>
          </button>
          <button
            type="button"
            className="sketch-bottom-btn danger"
            data-test="sketch-bar-delete"
            title={t('rev.sketch.edit.deleteTitle')}
            onClick={() => re().deleteSelected()}
          >
            <Icon name="del" size={18} />
            <span>{t('rev.sketch.bar.delete')}</span>
          </button>
          {finishButton}
        </div>
      ) : (
        <div
          className="sketch-bottom-bar"
          role="toolbar"
          aria-label={t('rev.sketch.bar.aria')}
          data-test="sketch-bottom-draw"
        >
          {DRAW_TOOLS.map((tool) => {
            const active = !offsetActive && draft.tool === tool.id
            const label = t(tool.labelKey)
            const title = `${t(tool.toolKey)} — ${t(tool.titleKey)}`
            if (isShapeTool(tool.id)) {
              return (
                <BottomShapeButton
                  key={tool.id}
                  shape={tool.id}
                  label={label}
                  title={title}
                  active={active}
                  onPress={() => selectTool(tool.id)}
                />
              )
            }
            return (
              <button
                key={tool.id}
                type="button"
                className={'sketch-bottom-btn' + (active ? ' on' : '')}
                data-test={`sketch-bar-${tool.id}`}
                aria-pressed={active}
                title={title}
                onClick={() => selectTool(tool.id)}
              >
                <KeyIcon name={tool.icon} size={18} />
                <span>{label}</span>
              </button>
            )
          })}

          <span className="sketch-bottom-sep" aria-hidden="true" />

          <button
            type="button"
            className={'sketch-bottom-btn' + (offsetActive ? ' on' : '')}
            data-test="sketch-bar-offset"
            aria-pressed={offsetActive}
            title={t('rev.sketch.bar.offsetTitle')}
            onClick={() => {
              const next = !offsetActive
              if (next && draft.tool !== 'select') re().setSketchTool('select')
              useSketchOffset.getState().setActive(next)
            }}
          >
            <KeyIcon name="offsetBody" size={18} />
            <span>{t('rev.sketch.bar.offset')}</span>
          </button>

          <span className="sketch-bottom-sep" aria-hidden="true" />

          <button
            type="button"
            className={'sketch-bottom-btn' + (gridSnap ? ' on' : '')}
            data-test="sketch-bar-grid-snap"
            aria-pressed={gridSnap}
            title={t('rev.sketch.gridSnapTitle')}
            onClick={() => useRePrefs.getState().setGridSnap(!gridSnap)}
          >
            <Icon name="gridSnap" size={18} />
            <span>{t('rev.sketch.bar.gridSnap')}</span>
          </button>
          <button
            type="button"
            className={'sketch-bottom-btn' + (showRelations ? ' on' : '')}
            data-test="sketch-bar-show-relations"
            aria-pressed={showRelations}
            title={t('rev.sketch.showRelationsTitle')}
            onClick={() => useRePrefs.getState().setSketchRelations(!showRelations)}
          >
            <Icon name={showRelations ? 'eye' : 'eyeOff'} size={18} />
            <span>{t('rev.sketch.bar.showRelations')}</span>
          </button>
          {finishButton}
        </div>
      )}
    </div>
  )
}
