// SPDX-License-Identifier: AGPL-3.0-only
// The Reverse engineer faceplate: the scan, the kernel's standing, the
// feature tools, the editors, the feature list and the body list — in the
// shape of the measure panel, so an operator at home in one is at home here.
// An extrude or a revolve is set up the way CAD does it: the profiles are
// clicked in the viewport, the body shows as a ghost with grips to drag,
// and the numbers in the box follow the grips as the grips follow them.

import { Fragment, useEffect, useRef, useState } from 'react'
import { useT } from '../../../src/i18n'
import { bodyMaker, dependentsOf, type Feature, type PlaneRef, type SketchFeature } from '../core/features'
import { describePlaneRef } from '../core/resolve'
import { worldPlaneName, type WorldAxis } from '../../../src/core/section/frame'
import { AXIS_COLORS } from '../../../src/viewer/axisGizmo'
import { bodyColor, coordinatePlaneShown, describeSketch, editingFeatureId, openFeatureEditor, reEditorOpen, selectionItems, useReverse, type FeatureDraft } from '../state/reStore'
import type { FeatureResult } from '../core/build'
import { SuppressedRow, SuppressKey, useFeatureMenu } from './FeatureMenu'
import { SweepIcon } from './SweepFields'
import { useStore } from '../../../src/state/store'
import { useThickness } from '../../../src/state/thicknessStore'
import { useLength } from '../../../src/app/useUnits'
import type { SketchChains } from '../app/useReverseWorkspace'
import { ElementRow } from '../../../src/ui/ElementRow'
import { Icon } from '../../../src/ui/icons'
import { InfoDot } from '../../../src/ui/InfoDot'
import { ModelSlot } from '../../../src/ui/ModelSlot'
import { SketchEditor } from './SketchEditor'
import { ParameterList } from './ParameterList'
import { drivenBy, featureExpressionErrors } from '../core/parameters'
import { ContextChips, sketchStartedText } from './ContextChips'
import { BodyList } from './BodyList'
import { bodiesOfPick } from '../core/bodyFolders'
import { ThreadIcon } from './ThreadIcon'
import { bodyFeatureReading, FEATURE_ICONS, keyParameter } from './featureReading'
import { PlaybackBar, PlaybackKey } from './Playback'
import { KeyIcon } from './reIcons'
import { StepFileKey } from './featureFields'
import { PlaneSelect } from './PlaneSelect'
import { ExtrudeEditor } from './ExtrudeEditor'
import { ExportMeshButton } from '../../../src/ui/ExportMeshButton'
import type { MeshFormat } from '../../../src/core/exportMesh'
import { MESH_RESOLUTIONS } from '../core/meshResolution'
import { useRePrefs } from '../state/rePrefs'
import { RevolveEditor } from './RevolveEditor'
import { FeatureEditor } from './FeatureEditor'
import { NoteList } from './NoteList'
import { fittedOf, useFitMarks } from '../app/reFitMarks'
import { formatBodyNameZh, formatCadErrorZh, formatFeatureNameZh, formatPlaneLabelZh } from './formatCadErrorZh'

/** The coordinate planes' rows in the body list, in CAD's order: XY, XZ, YZ. */
const PLANE_ROWS: readonly WorldAxis[] = ['z', 'y', 'x']
const axisColor = (axis: WorldAxis) => `#${AXIS_COLORS[axis].toString(16).padStart(6, '0')}`

/** The expressions behind a feature's numbers, for its row's tooltip:
 *  " · extent.to = height + 5", or nothing. */
function exprNote(f: Feature): string {
  const exprs = 'exprs' in f && f.exprs ? Object.entries(f.exprs) : []
  return exprs.length > 0 ? ` · ${exprs.map(([slot, e]) => `${slot} = ${e}`).join(', ')}` : ''
}

const MESH_RES_LABEL_KEYS: Record<(typeof MESH_RESOLUTIONS)[number]['id'], string> = {
  draft: 'rev.panel.meshRes.draft',
  normal: 'rev.panel.meshRes.normal',
  fine: 'rev.panel.meshRes.fine',
  finest: 'rev.panel.meshRes.finest',
}

/** Export mesh, and how finely: the visible solid bodies as an STL or a
 *  3MF for a printer — which meshes a STEP to its own tolerance — at one of
 *  the named resolutions (core/meshResolution), the one chosen kept. */
function MeshExportRow({ disabled, onExport }: { disabled: boolean; onExport: (format: MeshFormat) => void }) {
  const { t } = useT()
  const chosen = useRePrefs((s) => s.meshResolution)
  const len = useLength()
  return (
    <div data-test="export-body-mesh-row">
      <ExportMeshButton testId="export-body-mesh" block disabled={disabled} title={t('rev.panel.exportMeshTitle')} onExport={onExport} />
      <div className="moderow" role="radiogroup" aria-label={t('rev.panel.meshResAria')} data-test="export-mesh-resolution" title={t('rev.panel.meshResTitle')}>
        {MESH_RESOLUTIONS.map((r) => {
          const label = t(MESH_RES_LABEL_KEYS[r.id])
          return (
            <button
              key={r.id}
              role="radio"
              aria-checked={chosen === r.id}
              className={chosen === r.id ? 'on' : undefined}
              data-test={`export-mesh-${r.id}`}
              title={t('rev.panel.meshResItemTitle', { label, chord: len.fmt(r.chord, 3), angle: Math.round(r.angleDeg * 10) / 10 })}
              onClick={() => useRePrefs.getState().setMeshResolution(r.id)}
            >
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

const PANEL_COLLAPSED_KEY = 'scantool.reverse.panelCollapsed'

// 3D feature tools that require picking parameters in the left panel (e.g.
// Loft profiles, Sweep path, Boolean bodies, Mirror plane, Pattern params,
// Hole/Thread specs, Surface/Network/Trim controls). Direct 3D-manipulator
// tools (Extrude, Revolve, Fillet, Chamfer, Shell, Draft, Move face, Move
// body, Delete face) respect a collapsed panel so full-screen modeling stays
// uninterrupted.
const PANEL_REQUIRED_FEATURE_KINDS = new Set<FeatureDraft['kind']>([
  'loft',
  'sweep',
  'boolean',
  'split',
  'mirror',
  'pattern',
  'cutPlane',
  'hole',
  'thread',
  'extract',
  'sheet',
  'surface',
  'network',
  'trim',
  'thicken',
  'offsetBody',
  'import',
])

export function ReversePanel({ onOpenScan, onExportStep, onExportMesh, onCompare, chainsOf }: { onOpenScan: (file: File) => void; onExportStep: () => void; onExportMesh: (format: MeshFormat) => void; onCompare: () => void; chainsOf: () => SketchChains | null }) {
  const { t, lang } = useT()
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(PANEL_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })
  const [idleTab, setIdleTab] = useState<'tools' | 'tree'>('tools')
  const toggleCollapsed = (next: boolean) => {
    setCollapsed(next)
    try {
      localStorage.setItem(PANEL_COLLAPSED_KEY, next ? '1' : '0')
    } catch {
      // Ignore storage failures in private browsing.
    }
  }
  const fileName = useStore((s) => s.fileName)
  const triangleCount = useStore((s) => s.triangleCount)
  const busy = useStore((s) => s.busy)
  const sections = useStore((s) => s.sections)
  const elements = useStore((s) => s.elements)
  const kernelStatus = useReverse((s) => s.kernelStatus)
  const kernelMessage = useReverse((s) => s.kernelMessage)
  const kernelVersion = useReverse((s) => s.kernelVersion)
  const features = useReverse((s) => s.features)
  const rolledBack = useReverse((s) => s.rolledBack)
  const playback = useReverse((s) => s.playback)
  const results = useReverse((s) => s.results)
  const bodies = useReverse((s) => s.bodies)
  const bodyStyles = useReverse((s) => s.bodyStyles)
  const planesShown = useReverse((s) => s.planesShown)
  const building = useReverse((s) => s.building)
  const buildError = useReverse((s) => s.buildError)
  const sketchDraft = useReverse((s) => s.sketchDraft)
  const extrudeDraft = useReverse((s) => s.extrudeDraft)
  const revolveDraft = useReverse((s) => s.revolveDraft)
  const featureDraft = useReverse((s) => s.featureDraft)
  const len = useLength()
  const re = useReverse
  // Draw the rows again when a number is marked fitted or forgotten.
  useFitMarks((s) => s.version)
  const editorOpen = reEditorOpen({ sketchDraft, extrudeDraft, revolveDraft, featureDraft })
  const scope = useReverse((s) => s.parameterTable.scope)
  /** The feature reopened for editing: the rows after it are drawn set
   *  aside, as the part is built without them while the box is open. */
  const editingId = editingFeatureId({ sketchDraft, extrudeDraft, revolveDraft, featureDraft })
  const editingAt = editingId === null ? -1 : features.findIndex((f) => f.id === editingId)
  // The box opens above the list, where a row edited from the bottom of a
  // long list cannot see it: the panel scrolls up to it.
  const editorRef = useRef<HTMLDivElement | null>(null)
  // Respect collapsed panel state for 2D Sketch Mode and direct 3D manipulator
  // tools (Extrude, Revolve, Fillet, Chamfer, Shell, Draft, Move face/body);
  // only auto-expand for features that require selecting parameters in the panel.
  const panelRequiredEditorOpen = Boolean(featureDraft && PANEL_REQUIRED_FEATURE_KINDS.has(featureDraft.kind))
  const prevPanelRequiredEditorOpen = useRef(panelRequiredEditorOpen)
  useEffect(() => {
    if (!prevPanelRequiredEditorOpen.current && panelRequiredEditorOpen && collapsed) {
      setCollapsed(false)
    }
    prevPanelRequiredEditorOpen.current = panelRequiredEditorOpen
  }, [panelRequiredEditorOpen, collapsed])
  useEffect(() => {
    if (editorOpen) editorRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }, [editorOpen])
  const fmtFeature = (name: string) => (lang === 'en' ? name : formatFeatureNameZh(name))
  const fmtBody = (name: string) => (lang === 'en' ? name : (formatBodyNameZh(name) ?? name))
  const fmtPlane = (name: string) => (lang === 'en' ? name : formatPlaneLabelZh(name))
  const fmtErr = (msg: string) => (lang === 'en' ? msg : formatCadErrorZh(msg))
  const names = (id: number) => {
    const raw = features.find((f) => f.id === id)?.name
    return raw ? fmtFeature(raw) : t('rev.playback.featureFallback', { id })
  }
  /** A body by the id of the feature that made it — its name in the body
   *  list (Solid 1, Shell 2), or the feature's while it is not built. */
  const bodyNames = (id: number) => {
    const raw = bodies.find((b) => b.id === id)?.name
    return raw ? fmtBody(raw) : names(id)
  }
  /** What a solid feature did with its solid, as its row says it: the
   *  bodies it joined or cut, by name, as the last build found them — or
   *  that it is a body of its own. */
  const resultText = (f: { id: number; op: 'new' | 'join' | 'cut'; target?: number }, r: FeatureResult | undefined) => {
    if (f.op === 'new') return t('rev.fields.opNew')
    if (f.target !== undefined) return f.op === 'join' ? t('rev.panel.joinsTarget', { target: bodyNames(f.target) }) : t('rev.panel.cutsTarget', { target: bodyNames(f.target) })
    const met = [...new Set((r?.bodies ?? []).filter((id) => bodyMaker(id) !== f.id))]
    if (f.op === 'join') return met.length > 0 ? t('rev.panel.joinsTarget', { target: met.map(bodyNames).join(t('rev.chips.nameSep')) }) : t('rev.panel.joinTouchesNone')
    return met.length > 0 ? t('rev.panel.cutsTarget', { target: met.map(bodyNames).join(t('rev.chips.nameSep')) }) : t('rev.fields.opCut')
  }
  /** The shell's wall from the Thickness map's reading of the part, when
   *  one was measured: its mean, to the twentieth of a millimetre — or, in
   *  inches, to the round inch step beside it (0.005 in). */
  const startShell = (init?: Partial<FeatureDraft>) => {
    const t = useThickness.getState()
    const mean = t.status === 'ready' && t.stats && Number.isFinite(t.stats.mean) && t.stats.mean > 0 ? t.stats.mean : null
    const inchStep = len.step(0.05)
    const wall = mean === null ? null : len.units === 'mm' ? Math.round(mean * 20) / 20 : len.fromDisplay(Math.round(len.toDisplay(mean) / inchStep) * inchStep)
    re.getState().startFeature('shell', { ...(wall !== null ? { thickness: wall, thicknessFrom: 'map' as const } : {}), ...init })
  }
  const ready = kernelStatus === 'ready'
  const sketches = features.filter((f): f is SketchFeature => f.kind === 'sketch')
  const hasBody = bodies.length > 0 && ready
  /** The bodies a Move opens on: those of the rows picked in the body list
   *  and of what is selected on the part, or the one body there is. */
  const movingBodies = (): number[] => {
    const s = re.getState()
    const listed = bodiesOfPick(s.bodyFolders, s.listSelection)
    const picked = [...new Set([...bodies.filter((b) => listed.has(b.id)).map((b) => b.id), ...selectionItems(s.selection).map((i) => i.bodyId)])]
    return picked.length > 0 ? picked : bodies.length === 1 ? [bodies[0].id] : []
  }
  const hasSolidElement = elements.some((e) => e.fit && (e.fit.kind === 'plane' || e.fit.kind === 'cylinder' || e.fit.kind === 'cone' || e.fit.kind === 'sphere' || e.fit.kind === 'torus'))
  const hasShadow = sections.some((x) => x.kind === 'shadow')
  // A Patch network's sheet is a skin of the part: it goes into the file too.
  const canExport = bodies.some((b) => b.visible && (b.closed || (b.surface && features.some((f) => f.kind === 'network' && f.id === bodyMaker(b.id))))) && !building
  const canCompare = Boolean(fileName) && bodies.some((b) => b.visible && !b.surface) && !building && !busy

  // The rollback bar: dragged between the rows, it lands in the gap nearest
  // the cursor — counted in rows above it — and the list is rolled there as
  // it is let go. While dragged it is drawn where it would land.
  const featureListRef = useRef<HTMLDivElement | null>(null)
  const [rollDrag, setRollDrag] = useState<number | null>(null)
  // A playback moves the bar itself, and the rows stand down while it runs:
  // the row it has come to is lit and kept in sight.
  const barLocked = editorOpen || playback !== null
  const playedId = playback && playback.at > 0 ? (features[playback.at - 1]?.id ?? null) : null
  // The features the parameter pointed at drives, lit as its row is.
  const parameterLit = useReverse((s) => s.parameterLit)
  const parameterList = useReverse((s) => s.parameters)
  const litName = parameterList.find((p) => p.id === parameterLit)?.name
  const drivenLit = new Set(litName ? drivenBy(litName, parameterList, features) : [])
  useEffect(() => {
    if (playedId === null) return
    const rows = featureListRef.current?.querySelectorAll<HTMLElement>('[data-test="feature-row"]')
    rows?.[features.findIndex((f) => f.id === playedId)]?.scrollIntoView?.({ block: 'nearest' })
  }, [playedId, features])
  const gapAt = (clientY: number): number => {
    const rows = featureListRef.current?.querySelectorAll<HTMLElement>('[data-test="feature-row"], [data-test="feature-row-rolled"]') ?? []
    let above = 0
    for (const row of rows) {
      const r = row.getBoundingClientRect()
      if (clientY > r.top + r.height / 2) above++
    }
    return above
  }
  const bar = (
    <div
      className={'rollbar' + (rollDrag !== null ? ' dragging' : '') + (barLocked ? ' off' : '')}
      data-test="rollback-bar"
      data-at={features.length}
      title={playback ? t('rev.panel.rollbackPlayingTitle') : editorOpen ? t('rev.common.finishOpenFirst') : t('rev.panel.rollbackTitle')}
      onPointerDown={(e) => {
        if (barLocked || e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        setRollDrag(features.length)
      }}
      onPointerMove={(e) => {
        if (rollDrag !== null) setRollDrag(gapAt(e.clientY))
      }}
      onPointerUp={(e) => {
        if (rollDrag === null) return
        const at = gapAt(e.clientY)
        setRollDrag(null)
        re.getState().rollTo(at)
      }}
      onPointerCancel={() => setRollDrag(null)}
    >
      <span className="grip" />
      {rolledBack.length > 0 && rollDrag === null && !playback && (
        <button data-test="rollback-end" disabled={editorOpen} title={t('rev.panel.rollbackEndTitle')} onPointerDown={(e) => e.stopPropagation()} onClick={() => re.getState().rollTo(null)}>
          {t('rev.panel.rollbackEnd')}
        </button>
      )}
    </div>
  )
  /** What stands in the gap under `count` rows: the bar where the list is
   *  rolled to, and a mark where a drag would put it — the bar itself stays
   *  put while it is dragged, a moved element being one that has let go of
   *  the pointer. */
  const marks = (count: number) => (
    <>
      {count === features.length && bar}
      {rollDrag !== null && rollDrag !== features.length && count === rollDrag && <div className="rollmark" data-test="rollback-mark" />}
    </>
  )

  const startSketchOn = (ref: PlaneRef) => {
    const store = useStore.getState()
    if (!re.getState().startSketchOn(ref)) store.setError(t('rev.chips.planeUnavailable'))
    else store.setStatus(sketchStartedText())
  }

  // A right click on a feature's row: suppress it, or its kind.
  const featureMenu = useFeatureMenu(featureListRef, editorOpen)
  const totalFeatures = features.length + rolledBack.length
  const showTools = !editorOpen && idleTab === 'tools'
  const showTree = editorOpen || idleTab === 'tree'

  if (collapsed) {
    return (
      <>
        <aside className="panel re-panel-collapsed" data-test="reverse-panel-collapsed">
          <button
            type="button"
            className="re-panel-expand-btn"
            data-test="reverse-panel-expand"
            title={t('rev.panel.expandTitle')}
            aria-label={t('rev.panel.expandTitle')}
            onClick={() => toggleCollapsed(false)}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
              <path d="M6 2.5v11" />
              <path d="M9.2 6 11.4 8 9.2 10" />
            </svg>
            <span>{t('rev.panel.expand')}</span>
          </button>
        </aside>
        <ContextChips />
      </>
    )
  }

  return (
    <aside className="panel re-panel" data-test="reverse-panel">
      <div className="group">
        <div className="sec-head re-panel-head">
          <span className="re-panel-head-title">
            {t('rev.panel.modelHeading')}
            <InfoDot title={t('rev.panel.reverseInfoTitle')}>
              <p>
                {t('rev.panel.reverseInfo1Before')}
                <b>{t('rev.panel.reverseInfo1Bold')}</b>
                {t('rev.panel.reverseInfo1After')}
              </p>
              <p>
                {t('rev.panel.reverseInfo2')}
              </p>
              <p>
                {t('rev.panel.reverseInfo3Before')}
                <b>Open CASCADE Technology</b>
                {t('rev.panel.reverseInfo3After')}
              </p>
            </InfoDot>
          </span>
          <button
            type="button"
            className="re-panel-collapse-btn"
            data-test="reverse-panel-collapse"
            title={t('rev.panel.collapseTitle')}
            aria-label={t('rev.panel.collapseTitle')}
            onClick={() => toggleCollapsed(true)}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
              <path d="M6 2.5v11" />
              <path d="M11.2 6 9 8l2.2 2" />
            </svg>
            <span>{t('rev.panel.collapse')}</span>
          </button>
        </div>
        <ModelSlot role={t('rev.panel.scanRole')} name={fileName} detail={t('rev.panel.triangleCount', { count: triangleCount.toLocaleString('en-US') })} dotColor="#8b9099" busy={busy} onOpen={onOpenScan} />
        <p className="hint" data-test="kernel-status">
          {kernelStatus === 'idle' && t('rev.panel.kernelIdle')}
          {kernelStatus === 'loading' && (
            <>
              <span className="spinner" /> {t('rev.panel.kernelLoading')}
            </>
          )}
          {kernelStatus === 'ready' && t('rev.panel.kernelReady', { version: kernelVersion ?? '' })}
          {kernelStatus === 'unavailable' && <>
            <span className="warn">{t('rev.fields.preview.errorPrefix', { msg: kernelMessage ?? '' })}</span>
            <button data-test="retry-kernel" onClick={() => useReverse.getState().setKernel('idle')}>{t('rev.panel.retryKernel')}</button>
          </>}
        </p>
      </div>

      {!editorOpen && (
        <div className="re-panel-tabs" role="tablist" aria-label={t('rev.panel.tab.aria')} data-test="reverse-panel-tabs">
          <button
            type="button"
            role="tab"
            aria-selected={idleTab === 'tools'}
            className={'re-panel-tab' + (idleTab === 'tools' ? ' active' : '')}
            data-test="reverse-tab-tools"
            onClick={() => setIdleTab('tools')}
          >
            <span>{t('rev.panel.tab.tools')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={idleTab === 'tree'}
            className={'re-panel-tab' + (idleTab === 'tree' ? ' active' : '')}
            data-test="reverse-tab-tree"
            onClick={() => setIdleTab('tree')}
          >
            <span>{t('rev.panel.tab.tree')}</span>
            <span className="re-panel-tab-badge" data-test="reverse-tab-tree-count">{totalFeatures}</span>
          </button>
        </div>
      )}

      {showTools && (
        <div className="group">
          <div className="sec-head">
            {t('rev.panel.createFeature')}
            <InfoDot title={t('rev.panel.featuresInfoTitle')}>
              <p>
                <b>{t('rev.panel.featuresInfo1Sketch')}</b>
                {t('rev.panel.featuresInfo1Mid')}
                <b>{t('rev.panel.featuresInfo1Extrude')}</b>
                {t('rev.panel.featuresInfo1And')}
                <b>{t('rev.panel.featuresInfo1Revolve')}</b>
                {t('rev.panel.featuresInfo1End')}
              </p>
              <p>
                {t('rev.panel.featuresInfo2Before')}
                <b>{t('rev.fields.opNew')}</b>
                {t('rev.panel.featuresInfo2Sep1')}
                <b>{t('rev.fields.opJoin')}</b>
                {t('rev.panel.featuresInfo2Sep2')}
                <b>{t('rev.fields.opCut')}</b>
                {t('rev.panel.featuresInfo2After')}
              </p>
            </InfoDot>
          </div>
          <label className="field">
            <span>{t('rev.panel.sketchOn')}</span>
            <PlaneSelect value={null} testId="sketch-plane-select" placeholder={t('rev.panel.choosePlane')} onChange={startSketchOn} />
          </label>
          <div className="kindrow featurekeys" data-test="feature-keys">
            <button data-test="feature-extrude" disabled={!ready || sketches.length === 0} title={t('rev.panel.btn.extrudeTitle')} onClick={() => re.getState().startExtrude()}>
              <Icon name="extrude" />
              <span>{t('rev.panel.btn.extrude')}</span>
            </button>
            <button data-test="feature-revolve" disabled={!ready || sketches.length === 0} title={t('rev.panel.btn.revolveTitle')} onClick={() => re.getState().startRevolve()}>
              <Icon name="revolve" />
              <span>{t('rev.panel.btn.revolve')}</span>
            </button>
            <button data-test="feature-extract" disabled={!fileName || !ready || (!hasSolidElement && !hasShadow)} title={t('rev.panel.btn.extractTitle')} onClick={() => re.getState().startFeature('extract')}>
              <Icon name="extract" />
              <span>{t('rev.panel.btn.extract')}</span>
            </button>
            <StepFileKey testId="feature-import" disabled={!ready} title={t('rev.panel.btn.importTitle')} onFile={(file) => re.getState().startFeature('import', { file, name: file.name.replace(/\.(step|stp)$/i, '') })}>
              <KeyIcon name="importStep" />
              <span>{t('rev.panel.btn.import')}</span>
            </StepFileKey>
            <button data-test="feature-shell" disabled={!hasBody} title={t('rev.panel.btn.shellTitle')} onClick={() => startShell()}>
              <Icon name="shell" />
              <span>{t('rev.panel.btn.shell')}</span>
            </button>
            <button data-test="feature-fillet" disabled={!hasBody} title={t('rev.panel.btn.filletTitle')} onClick={() => re.getState().startFeature('fillet')}>
              <Icon name="fillet" />
              <span>{t('rev.panel.btn.fillet')}</span>
            </button>
            <button data-test="feature-chamfer" disabled={!hasBody} title={t('rev.panel.btn.chamferTitle')} onClick={() => re.getState().startFeature('chamfer')}>
              <Icon name="chamfer" />
              <span>{t('rev.panel.btn.chamfer')}</span>
            </button>
            <button data-test="feature-draft" disabled={!hasBody} title={t('rev.panel.btn.draftTitle')} onClick={() => re.getState().startFeature('draft')}>
              <Icon name="draft" />
              <span>{t('rev.panel.btn.draft')}</span>
            </button>
            <button data-test="feature-move-face" disabled={!hasBody} title={t('rev.panel.btn.moveFaceTitle')} onClick={() => re.getState().startFeature('moveFace')}>
              <Icon name="moveFace" />
              <span>{t('rev.panel.btn.moveFace')}</span>
            </button>
            <button data-test="feature-delete-face" disabled={!hasBody} title={t('rev.panel.btn.deleteFaceTitle')} onClick={() => re.getState().startFeature('deleteFace')}>
              <KeyIcon name="deleteFace" />
              <span>{t('rev.panel.btn.deleteFace')}</span>
            </button>
            <button data-test="feature-hole" disabled={!hasBody} title={t('rev.panel.btn.holeTitle')} onClick={() => re.getState().startFeature('hole')}>
              <Icon name="hole" />
              <span>{t('rev.panel.btn.hole')}</span>
            </button>
            <button data-test="feature-thread" disabled={!hasBody} title={t('rev.panel.btn.threadTitle')} onClick={() => re.getState().startFeature('thread')}>
              <ThreadIcon />
              <span>{t('rev.panel.btn.thread')}</span>
            </button>
            <button data-test="feature-cut-plane" disabled={!hasBody} title={t('rev.panel.btn.cutPlaneTitle')} onClick={() => re.getState().startFeature('cutPlane')}>
              <Icon name="cutPlane" />
              <span>{t('rev.panel.btn.cutPlane')}</span>
            </button>
            <button data-test="feature-mirror" disabled={!hasBody} title={t('rev.panel.btn.mirrorTitle')} onClick={() => re.getState().startFeature('mirror')}>
              <Icon name="mirror" />
              <span>{t('rev.panel.btn.mirror')}</span>
            </button>
            <button data-test="feature-boolean" disabled={!hasBody || bodies.length < 2} title={t('rev.panel.btn.booleanTitle')} onClick={() => re.getState().startFeature('boolean')}>
              <Icon name="combine" />
              <span>{t('rev.panel.btn.boolean')}</span>
            </button>
            <button data-test="feature-sheet" disabled={!ready || sketches.length === 0} title={t('rev.panel.btn.sheetTitle')} onClick={() => re.getState().startFeature('sheet')}>
              <Icon name="sheet" />
              <span>{t('rev.panel.btn.sheet')}</span>
            </button>
            <button data-test="feature-split" disabled={!hasBody || bodies.length < 2} title={t('rev.panel.btn.splitTitle')} onClick={() => re.getState().startFeature('split')}>
              <Icon name="split" />
              <span>{t('rev.panel.btn.split')}</span>
            </button>
            <button data-test="feature-loft" disabled={!ready || sketches.length < 2} title={t('rev.panel.btn.loftTitle')} onClick={() => re.getState().startFeature('loft')}>
              <Icon name="loft" />
              <span>{t('rev.panel.btn.loft')}</span>
            </button>
            <button data-test="feature-sweep" disabled={!ready || sketches.length < 2} title={t('rev.panel.btn.sweepTitle')} onClick={() => re.getState().startFeature('sweep')}>
              <SweepIcon />
              <span>{t('rev.panel.btn.sweep')}</span>
            </button>
            <button data-test="feature-pattern" disabled={!hasBody} title={t('rev.panel.btn.patternTitle')} onClick={() => re.getState().startFeature('pattern')}>
              <Icon name="pattern" />
              <span>{t('rev.panel.btn.pattern')}</span>
            </button>
            <button data-test="feature-move-body" disabled={!hasBody} title={t('rev.panel.btn.moveBodyTitle')} onClick={() => re.getState().startFeature('moveBody', { bodies: movingBodies() })}>
              <KeyIcon name="moveBody" />
              <span>{t('rev.panel.btn.moveBody')}</span>
            </button>
            <button data-test="feature-offset-body" disabled={!hasBody} title={t('rev.panel.btn.offsetBodyTitle')} onClick={() => re.getState().startFeature('offsetBody')}>
              <KeyIcon name="offsetBody" />
              <span>{t('rev.panel.btn.offsetBody')}</span>
            </button>
            <button data-test="feature-surface" disabled={!fileName || !ready} title={t('rev.panel.btn.surfaceTitle')} onClick={() => re.getState().startFeature('surface')}>
              <Icon name="surface" />
              <span>{t('rev.panel.btn.surface')}</span>
            </button>
            <button data-test="feature-network" disabled={!fileName || !ready} title={t('rev.panel.btn.networkTitle')} onClick={() => re.getState().startFeature('network')}>
              <Icon name="surface" />
              <span>{t('rev.panel.btn.network')}</span>
            </button>
            <button data-test="feature-trim" disabled={!fileName || !ready || (!bodies.some((b) => b.surface) && !hasSolidElement)} title={t('rev.panel.btn.trimTitle')} onClick={() => re.getState().startFeature('trim')}>
              <Icon name="trim" />
              <span>{t('rev.panel.btn.trim')}</span>
            </button>
            <button data-test="feature-thicken" disabled={!ready || !bodies.some((b) => b.surface)} title={t('rev.panel.btn.thickenTitle')} onClick={() => re.getState().startFeature('thicken')}>
              <KeyIcon name="shell" />
              <span>{t('rev.panel.btn.thicken')}</span>
            </button>
          </div>
          {sketches.length === 0 && fileName && <p className="hint">{t('rev.panel.startSketchWithScan')}</p>}
          {sketches.length === 0 && !fileName && <p className="hint">{t('rev.panel.startSketchNoScan')}</p>}
        </div>
      )}

      <ContextChips />
      <div ref={editorRef} data-test="re-editor">
        <SketchEditor chainsOf={chainsOf} />
        <ExtrudeEditor />
        <RevolveEditor />
        <FeatureEditor />
      </div>

      {showTree && totalFeatures === 0 && !editorOpen && (
        <div className="group" data-test="feature-tree-empty">
          <div className="g-label">
            <span>{t('rev.panel.featureTree')}</span>
            <b>0</b>
          </div>
          <p className="hint">{t('rev.panel.treeEmpty')}</p>
        </div>
      )}

      {showTree && totalFeatures > 0 && (
        <div className="group" ref={featureListRef}>
          <div className="g-label">
            <span>
              {t('rev.panel.featureTree')}
              <InfoDot title={t('rev.panel.featureTreeInfoTitle')}>
                <p>
                  {t('rev.panel.featureTreeInfo1Before')}
                  <b>{t('rev.panel.featureTreeInfo1Bar')}</b>
                  {t('rev.panel.featureTreeInfo1Mid')}
                  <b>{t('rev.panel.rollbackEnd')}</b>
                  {t('rev.panel.featureTreeInfo1After')}
                </p>
                <p>
                  {t('rev.panel.featureTreeInfo2')}
                </p>
                <p>
                  {t('rev.panel.featureTreeInfo3Before')}
                  <b>{t('rev.playback.play')}</b>
                  {t('rev.panel.featureTreeInfo3After')}
                </p>
              </InfoDot>
            </span>
            {building && (
              <span className="working">
                <span className="spinner" /> {t('rev.panel.building')}
              </span>
            )}
            {!playback && <PlaybackKey />}
            <b>{rolledBack.length > 0 ? `${features.length} / ${features.length + rolledBack.length}` : features.length}</b>
          </div>
          <PlaybackBar />
          {marks(0)}
          {features.map((f) => {
            // Suppressed: left out of the build — a row of its own, greyed,
            // its suppress key struck through.
            if (f.suppressed)
              return (
                <Fragment key={f.id}>
                  <SuppressedRow feature={f} icon={FEATURE_ICONS[f.kind]} locked={editorOpen} />
                  {marks(features.indexOf(f) + 1)}
                </Fragment>
              )
            const r = results[f.id]
            // The row is an icon and a name, as a CAD tree's rows are; what
            // the feature stands on and reads — the plane, the body
            // operation, the distance, the counts — is the tooltip's, and
            // a failure or a warning shows as a mark, its words in the box.
            const about =
              f.kind === 'sketch'
                ? `${describeSketch(f.sketch)} on ${describePlaneRef(f.plane, { sections, elements }, len.units)}`
                : f.kind === 'extrude' || f.kind === 'revolve'
                  ? `${resultText(f, r)} · ${keyParameter(f, len.units)}${exprNote(f)} · ${f.kind === 'extrude' && f.face ? `pulls a face of ${bodyNames(f.face.body)}` : `${f.regions.length} profile${f.regions.length === 1 ? '' : 's'} of ${features.find((g) => g.id === f.sketchId)?.name ?? 'a sketch'}`}`
                  : (() => {
                      const b = bodyFeatureReading(f, bodyNames, { sections, elements }, len.units)
                      const extra = r?.surface ? ` · σ ${len.fmt(r.surface.rms, 3)}` : r?.trim ? (r.trim.closed ? ` · solid, ${r.trim.kept} of ${r.trim.faces} faces` : ` · open, ${r.trim.openEdges.length} open edge${r.trim.openEdges.length === 1 ? '' : 's'}`) : ''
                      return `${b.text}${extra} — ${b.title}`
                    })()
            // A number an agent had fitted to the scan: said so, with how well.
            const fitted = fittedOf(f.id, f)
            // What went wrong is only marked here — the row tinted, a ⚠ —
            // and said in full in the feature's box (BuildSays).
            const warned = r?.status === 'ok' && Boolean(r.warning)
            const reading =
              r?.status === 'failed' ? (
                <b className="error" data-test="feature-failed" title={t('rev.panel.failedTitle')}>
                  {t('rev.panel.failedBadge')}
                </b>
              ) : r?.trim && !r.trim.closed ? (
                <b className="warn" title={about}>
                  {t('rev.body.open')}
                </b>
              ) : warned ? (
                <b className="warn" data-test="feature-warned" title={t('rev.panel.warnedTitle')}>
                  {t('rev.panel.warnedBadge')}
                </b>
              ) : fitted ? (
                <b
                  className="fitted"
                  data-test="feature-fitted"
                  title={Object.entries(fitted)
                    .map(([k, v]) =>
                      t('rev.panel.fittedTitle', {
                        key: k,
                        value: `${v.value}${v.sigma !== null ? ` ± ${v.sigma}` : ''}`,
                        nominal: v.nominal,
                        sigmas: v.sigmas !== null ? t('rev.panel.fittedSigmas', { sigmas: v.sigmas }) : '',
                        points: v.points,
                      }),
                    )
                    .join('\n')}
                >
                  {t('rev.panel.fittedBadge')}
                </b>
              ) : null
            const blocked = dependentsOf(f.id, [...features, ...rolledBack]).length > 0
            const bodyOf =
              f.kind === 'sketch'
                ? null
                : f.kind === 'extrude' || f.kind === 'revolve' || f.kind === 'extract' || f.kind === 'loft' || f.kind === 'sweep' || f.kind === 'thicken'
                  ? (r?.bodies?.[0] ?? f.target ?? f.id)
                  : f.kind === 'sheet' || f.kind === 'surface' || f.kind === 'network' || f.kind === 'trim'
                    ? f.id
                    : f.kind === 'import' || f.kind === 'moveBody'
                      ? (r?.bodies?.[0] ?? (f.kind === 'moveBody' ? (f.bodies[0] ?? f.id) : f.id))
                      : f.body
            return (
              <Fragment key={f.id}>
              <ElementRow
                testId="feature-row"
                menu={false}
                name={fmtFeature(f.name)}
                picture={<KeyIcon name={FEATURE_ICONS[f.kind]} size={15} />}
                title={about}
                color={bodyOf === null ? '#3d8fd6' : (bodyStyles[bodyOf]?.color ?? bodies.find((b) => b.id === bodyOf)?.color ?? bodyColor(bodyOf))}
                // A sketch's eye shows it on the part or hides it; any other
                // feature's row has the suppress key there — hiding its tool
                // hid nothing, the body it made being the body list's.
                visible={f.kind !== 'sketch' || f.visible}
                eyeKey={f.kind === 'sketch' ? undefined : <SuppressKey feature={f} locked={editorOpen || playback !== null} />}
                reading={reading}
                tone={r?.status === 'failed' ? 'error' : warned ? 'warn' : undefined}
                selected={editingId === f.id || playedId === f.id || drivenLit.has(f.id)}
                muted={editingAt >= 0 && features.indexOf(f) > editingAt}
                editorOpen={editorOpen || playback !== null}
                onEdit={() => openFeatureEditor(f.id)}
                onToggleVisible={() => re.getState().toggleFeatureVisible(f.id)}
                onDelete={() => {
                  if (blocked) useStore.getState().setError(t('rev.menu.dependentError', { name: fmtFeature(f.name) }))
                  else re.getState().removeFeature(f.id)
                }}
              />
              {r?.status === 'ok' && r.note && (
                <p className="hint rowerror" data-test="feature-note">
                  {r.note}
                </p>
              )}
              {(() => {
                // An expression of the feature's that cannot be read now — a
                // parameter gone from under it: the number it last came to
                // stands, and the row says so.
                const errs = Object.values(featureExpressionErrors(f, scope))
                return errs.length > 0 ? (
                  <p className="hint warn rowerror" data-test="feature-expr-error">
                    {errs.join(' · ')}
                  </p>
                ) : null
              })()}
              {marks(features.indexOf(f) + 1)}
              </Fragment>
            )
          })}
          {/* Below the bar: set aside, not built, there to come back. */}
          {rolledBack.map((f, i) => (
            <Fragment key={f.id}>
              <div className="kv ghost rolled" data-test="feature-row-rolled" title={playback ? t('rev.panel.rolledPlaybackTitle', { name: fmtFeature(f.name) }) : t('rev.panel.rolledTitle', { name: fmtFeature(f.name) })}>
                <span className="dot" />
                <span className="name">{fmtFeature(f.name)}</span>
                <b>{playback ? t('rev.panel.toCome') : t('rev.panel.rolledBack')}</b>
              </div>
              {marks(features.length + i + 1)}
            </Fragment>
          ))}
          {buildError && <p className="hint warn" data-test="build-error">{t('rev.fields.preview.errorPrefix', { msg: fmtErr(buildError) })}</p>}
        </div>
      )}

      {featureMenu}

      {showTree && (
        <>
          {/* The coordinate planes head the list the bodies land in, as CAD's
              browser has its origin planes over its bodies. */}
          <BodyList bodies={bodies}>
            {PLANE_ROWS.map((axis) => {
              const shown = coordinatePlaneShown(planesShown, axis, fileName !== null)
              const name = fmtPlane(worldPlaneName(axis))
              return (
                <div key={axis} className={'kv planerow' + (shown ? '' : ' ghost')} data-test="plane-row" title={t('rev.panel.planeRowTitle', { name })}>
                  <span className="dot plane" style={{ background: axisColor(axis) }} />
                  <span className="name">{name}</span>
                  <b>{axis} = 0</b>
                  <button className={'x eye' + (shown ? '' : ' off')} data-test="plane-visible" title={shown ? t('rev.panel.hidePlane', { name }) : t('rev.panel.showPlane', { name })} onClick={() => re.getState().setPlaneShown(axis, !shown)}>
                    <Icon name={shown ? 'eye' : 'eyeOff'} size={14} />
                  </button>
                </div>
              )
            })}
          </BodyList>

          <ParameterList />

          {/* What the person wants of the part, pinned on it for the agent — while
              the agent connection is on. */}
          <NoteList />
        </>
      )}

      {/* A body leaves the tool whether or not a scan stood behind it; only the
          comparison needs one. */}
      {(fileName || bodies.length > 0) && (
        <>
          <div className="divider" />
          <div className="toolrow">
            <button className="withicon" data-test="export-body-step" disabled={!canExport} onClick={onExportStep} title={t('rev.panel.exportStepTitle')}>
              <Icon name="exportStep" size={18} />
              {t('rev.panel.exportStep')}
            </button>
            <button className="withicon" data-test="compare-in-deviation" disabled={!canCompare} onClick={onCompare} title={t('rev.panel.compareTitle')}>
              <Icon name="compare" size={18} />
              {t('rev.panel.compare')}
            </button>
          </div>
          <MeshExportRow disabled={!canExport} onExport={onExportMesh} />
        </>
      )}
    </aside>
  )
}

