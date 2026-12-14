// SPDX-License-Identifier: AGPL-3.0-only
// Shapr3D-style floating frosted-glass bottom dock shown above the ViewBar
// in Reverse Engineering 3D Idle Mode (not in Sketch Mode, not editing a
// feature, and not in playback). Allows full-screen modeling with the left
// panel collapsed.

import { useEffect, useRef, useState } from 'react'
import { useT } from '../../../src/i18n'
import { useStore } from '../../../src/state/store'
import { Icon } from '../../../src/ui/icons'
import type { PlaneRef, SketchFeature } from '../core/features'
import { coordinatePlaneOffers } from '../core/resolve'
import { reEditorOpen, useReverse } from '../state/reStore'
import { sketchStartedText } from './ContextChips'
import { formatPlaneLabelZh } from './formatCadErrorZh'
import { KeyIcon } from './reIcons'
import { SweepIcon } from './SweepFields'
import { ThreadIcon } from './ThreadIcon'

interface PlaneOption {
  key: string
  label: string
  ref: PlaneRef
  group: string
}

export function ReverseBottomDock() {
  const { t, lang } = useT()

  const fileName = useStore((s) => s.fileName)
  const sections = useStore((s) => s.sections)
  const elements = useStore((s) => s.elements)
  const modelCenter = useStore((s) => s.modelCenter)
  const appliedAlignment = useStore((s) => s.appliedAlignment)

  const kernelStatus = useReverse((s) => s.kernelStatus)
  const features = useReverse((s) => s.features)
  const bodies = useReverse((s) => s.bodies)
  const selection = useReverse((s) => s.selection)
  const sketchDraft = useReverse((s) => s.sketchDraft)
  const extrudeDraft = useReverse((s) => s.extrudeDraft)
  const revolveDraft = useReverse((s) => s.revolveDraft)
  const featureDraft = useReverse((s) => s.featureDraft)
  const playback = useReverse((s) => s.playback)

  const [planeOpen, setPlaneOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const stepInputRef = useRef<HTMLInputElement | null>(null)

  const editorOpen = reEditorOpen({ sketchDraft, extrudeDraft, revolveDraft, featureDraft })
  const visible = !editorOpen && playback === null
  const radialOpen = selection !== null

  // Close plane popover whenever an editor, playback, or the 3D radial menu opens.
  useEffect(() => {
    if (!visible || radialOpen) {
      setPlaneOpen(false)
    }
  }, [visible, radialOpen])

  // Clear hovered plane preview when the plane popover closes without starting a sketch.
  useEffect(() => {
    if (!planeOpen && !useReverse.getState().sketchDraft) {
      useReverse.getState().setHint(null)
    }
  }, [planeOpen])

  // Dismiss open plane popover on outside click or Escape.
  useEffect(() => {
    if (!planeOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) {
        setPlaneOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setPlaneOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [planeOpen])

  if (!visible) return null

  const re = useReverse.getState
  const ready = kernelStatus === 'ready'
  const sketches = features.filter((f): f is SketchFeature => f.kind === 'sketch')
  const hasBody = bodies.length > 0 && ready
  const hasSolidElement = elements.some(
    (e) =>
      e.fit &&
      (e.fit.kind === 'plane' ||
        e.fit.kind === 'cylinder' ||
        e.fit.kind === 'cone' ||
        e.fit.kind === 'sphere' ||
        e.fit.kind === 'torus'),
  )
  const hasShadow = sections.some((x) => x.kind === 'shadow')
  const hasSurfaceBody = bodies.some((b) => b.surface)

  const planeOptions: PlaneOption[] = []
  for (const sec of sections) {
    planeOptions.push({ key: `section:${sec.id}`, label: sec.name, ref: { kind: 'section', id: sec.id }, group: t('rev.plane.groupSections') })
  }
  for (const el of elements) {
    if (el.fit?.kind === 'plane') {
      planeOptions.push({ key: `plane:${el.id}`, label: el.name, ref: { kind: 'plane', id: el.id }, group: t('rev.plane.groupPlanes') })
    }
  }
  const hasScan = fileName !== null
  for (const o of coordinatePlaneOffers({ centre: hasScan ? modelCenter : null, atZero: !hasScan || appliedAlignment !== null })) {
    planeOptions.push({
      key: o.key,
      label: lang === 'en' ? o.label : formatPlaneLabelZh(o.label),
      ref: o.ref,
      group: t('rev.plane.groupCoord'),
    })
  }

  const startSketchOn = (ref: PlaneRef) => {
    setPlaneOpen(false)
    const store = useStore.getState()
    if (!re().startSketchOn(ref)) store.setError(t('rev.chips.planeUnavailable'))
    else store.setStatus(sketchStartedText())
  }

  const runAction = (fn: () => void) => {
    setPlaneOpen(false)
    fn()
  }

  const handleStepFile = async (file: File | undefined) => {
    if (!file) return
    const text = await file.text()
    if (!/^\s*ISO-10303-21\s*;/.test(text.slice(0, 256))) {
      useStore.getState().setError(`${file.name} is not a STEP file — it does not begin as one (ISO-10303-21).`)
      return
    }
    const ref = re().addStepFile(file.name, text)
    re().startFeature('import', { file: ref, name: file.name.replace(/\.(step|stp)$/i, '') })
  }

  return (
    <div
      ref={wrapRef}
      className={'sketch-bottom-wrap rev-dock-wrap' + (radialOpen ? ' radial-hidden' : '')}
      data-test="reverse-bottom-dock"
      aria-hidden={radialOpen}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <input
        ref={stepInputRef}
        type="file"
        accept=".step,.stp"
        hidden
        data-test="rev-dock-import-file"
        onChange={(e) => {
          void handleStepFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      {planeOpen && (
        <div
          className="rev-dock-popover rev-dock-plane-popover"
          role="menu"
          aria-label={t('rev.dock.sketchPlaneTitle')}
          data-test="rev-dock-plane-menu"
          onPointerLeave={() => {
            if (!re().sketchDraft) re().setHint(null)
          }}
        >
          <div className="rev-dock-popover-head">{t('rev.dock.sketchPlaneTitle')}</div>
          <div className="rev-dock-plane-list">
            {planeOptions.map((o) => (
              <button
                key={o.key}
                type="button"
                role="menuitem"
                className="rev-dock-plane-item"
                data-test={`rev-dock-plane-${o.key}`}
                onPointerEnter={() => re().setHint({ kind: 'plane', ref: o.ref, name: o.label })}
                onClick={() => startSketchOn(o.ref)}
              >
                <span className="rev-dock-plane-label">{o.label}</span>
                <span className="rev-dock-plane-group">{o.group}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="sketch-bottom-bar rev-dock-bar" role="toolbar" aria-label={t('rev.dock.aria')}>
        <button
          type="button"
          className={'sketch-bottom-btn' + (planeOpen ? ' on' : '')}
          data-test="rev-dock-sketch"
          aria-haspopup="menu"
          aria-expanded={planeOpen}
          title={t('rev.dock.sketchTitle')}
          onClick={() => setPlaneOpen((v) => !v)}
        >
          <KeyIcon name="sketch" size={18} />
          <span>{t('rev.dock.sketch')}</span>
        </button>

        <span className="sketch-bottom-sep" aria-hidden="true" />

        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-revolve"
          disabled={!ready || sketches.length === 0}
          title={t('rev.panel.btn.revolveTitle')}
          onClick={() => runAction(() => re().startRevolve())}
        >
          <Icon name="revolve" size={18} />
          <span>{t('rev.panel.btn.revolve')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-loft"
          disabled={!ready || sketches.length < 2}
          title={t('rev.panel.btn.loftTitle')}
          onClick={() => runAction(() => re().startFeature('loft'))}
        >
          <Icon name="loft" size={18} />
          <span>{t('rev.panel.btn.loft')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-sweep"
          disabled={!ready || sketches.length < 2}
          title={t('rev.panel.btn.sweepTitle')}
          onClick={() => runAction(() => re().startFeature('sweep'))}
        >
          <SweepIcon />
          <span>{t('rev.panel.btn.sweep')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-boolean"
          disabled={!hasBody || bodies.length < 2}
          title={t('rev.panel.btn.booleanTitle')}
          onClick={() => runAction(() => re().startFeature('boolean'))}
        >
          <Icon name="combine" size={18} />
          <span>{t('rev.dock.boolean')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-pattern"
          disabled={!hasBody}
          title={t('rev.panel.btn.patternTitle')}
          onClick={() => runAction(() => re().startFeature('pattern'))}
        >
          <Icon name="pattern" size={18} />
          <span>{t('rev.panel.btn.pattern')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-split"
          disabled={!hasBody || bodies.length < 2}
          title={t('rev.panel.btn.splitTitle')}
          onClick={() => runAction(() => re().startFeature('split'))}
        >
          <Icon name="split" size={18} />
          <span>{t('rev.panel.btn.split')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-cut-plane"
          disabled={!hasBody}
          title={t('rev.panel.btn.cutPlaneTitle')}
          onClick={() => runAction(() => re().startFeature('cutPlane'))}
        >
          <Icon name="cutPlane" size={18} />
          <span>{t('rev.panel.btn.cutPlane')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-thread"
          disabled={!hasBody}
          title={t('rev.panel.btn.threadTitle')}
          onClick={() => runAction(() => re().startFeature('thread'))}
        >
          <ThreadIcon />
          <span>{t('rev.panel.btn.thread')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-offset-body"
          disabled={!hasBody}
          title={t('rev.panel.btn.offsetBodyTitle')}
          onClick={() => runAction(() => re().startFeature('offsetBody'))}
        >
          <KeyIcon name="offsetBody" size={18} />
          <span>{t('rev.panel.btn.offsetBody')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-extract"
          disabled={!fileName || !ready || (!hasSolidElement && !hasShadow)}
          title={t('rev.panel.btn.extractTitle')}
          onClick={() => runAction(() => re().startFeature('extract'))}
        >
          <Icon name="extract" size={18} />
          <span>{t('rev.panel.btn.extract')}</span>
        </button>

        <span className="sketch-bottom-sep" aria-hidden="true" />

        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-sheet"
          disabled={!ready || sketches.length === 0}
          title={t('rev.panel.btn.sheetTitle')}
          onClick={() => runAction(() => re().startFeature('sheet'))}
        >
          <Icon name="sheet" size={18} />
          <span>{t('rev.panel.btn.sheet')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-surface"
          disabled={!fileName || !ready}
          title={t('rev.panel.btn.surfaceTitle')}
          onClick={() => runAction(() => re().startFeature('surface'))}
        >
          <Icon name="surface" size={18} />
          <span>{t('rev.panel.btn.surface')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-network"
          disabled={!fileName || !ready}
          title={t('rev.panel.btn.networkTitle')}
          onClick={() => runAction(() => re().startFeature('network'))}
        >
          <Icon name="surface" size={18} />
          <span>{t('rev.panel.btn.network')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-trim"
          disabled={!fileName || !ready || (!hasSurfaceBody && !hasSolidElement)}
          title={t('rev.panel.btn.trimTitle')}
          onClick={() => runAction(() => re().startFeature('trim'))}
        >
          <Icon name="trim" size={18} />
          <span>{t('rev.panel.btn.trim')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-thicken"
          disabled={!ready || !hasSurfaceBody}
          title={t('rev.panel.btn.thickenTitle')}
          onClick={() => runAction(() => re().startFeature('thicken'))}
        >
          <KeyIcon name="shell" size={18} />
          <span>{t('rev.panel.btn.thicken')}</span>
        </button>
        <button
          type="button"
          className="sketch-bottom-btn"
          data-test="rev-dock-import"
          disabled={!ready}
          title={t('rev.panel.btn.importTitle')}
          onClick={() => {
            setPlaneOpen(false)
            stepInputRef.current?.click()
          }}
        >
          <KeyIcon name="importStep" size={18} />
          <span>{t('rev.panel.btn.import')}</span>
        </button>
      </div>
    </div>
  )
}
