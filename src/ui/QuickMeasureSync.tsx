// SPDX-License-Identifier: AGPL-3.0-only
// Mounts QuickMeasureLayer on the 3D SceneManager, syncs workspace visibility,
// display units, store state, volume/area calculation, and Escape / Enter shortcuts.

import { useEffect, useRef, type RefObject } from 'react'
import { usePrefs } from '../state/prefsStore'
import { useShell } from '../state/shellStore'
import { useStore } from '../state/store'
import { useQuickMeasure } from '../state/quickMeasureStore'
import { computeMeshVolumeAndArea } from '../viewer/quickMeasureGeometry'
import { QuickMeasureLayer } from '../viewer/quickMeasureLayer'
import type { SceneManager } from '../viewer/SceneManager'

export interface QuickMeasureSyncProps {
  sceneRef: RefObject<SceneManager | null>
}

export function QuickMeasureSync({ sceneRef }: QuickMeasureSyncProps) {
  const layerRef = useRef<QuickMeasureLayer | null>(null)

  const noviceMode = usePrefs((s) => s.noviceMode)
  const units = usePrefs((s) => s.units)
  const workspace = useShell((s) => s.workspace)
  const fileName = useStore((s) => s.fileName)
  const triangleCount = useStore((s) => s.triangleCount)
  const scanScale = useStore((s) => s.scanScale)
  const hasOtherEditor = useStore(
    (s) => s.draft !== null || s.sectionDraft !== null || s.alignDraft !== null || s.dimDraft !== null,
  )

  const mode = useQuickMeasure((s) => s.mode)
  const items = useQuickMeasure((s) => s.items)
  const draftPoints = useQuickMeasure((s) => s.draftPoints)
  const draftPlanes = useQuickMeasure((s) => s.draftPlanes)
  const statsOpen = useQuickMeasure((s) => s.statsOpen)

  const hasScan = Boolean(fileName) && triangleCount > 0
  const workspaceVisible = !noviceMode && workspace === 'elements' && hasScan

  // Attach QuickMeasureLayer to SceneManager once it is ready
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    const layer = new QuickMeasureLayer(scene, scene.layerHost(), usePrefs.getState().units)
    layerRef.current = layer
    const detach = scene.addLayer(layer)
    layer.setWorkspaceVisible(workspaceVisible)
    layer.syncState()
    return () => {
      detach()
      layerRef.current = null
    }
  }, [sceneRef, hasScan])

  useEffect(() => {
    layerRef.current?.setWorkspaceVisible(workspaceVisible)
  }, [workspaceVisible])

  useEffect(() => {
    layerRef.current?.setUnits(units)
  }, [units])

  useEffect(() => {
    layerRef.current?.syncState()
  }, [mode, items, draftPoints, draftPlanes, workspaceVisible])

  // Compute mesh surface area & volume on demand when the stats panel is open
  useEffect(() => {
    if (!hasScan) {
      useQuickMeasure.getState().setMeshStats(null)
      return
    }
    if (!statsOpen) return
    const geo = sceneRef.current?.scanGeometry() ?? null
    useQuickMeasure.getState().setMeshStats(computeMeshVolumeAndArea(geo))
  }, [sceneRef, statsOpen, hasScan, fileName, triangleCount, scanScale])

  // Exit active quick measure picking when leaving workspace or opening another editor
  useEffect(() => {
    if (mode !== null && (!workspaceVisible || hasOtherEditor)) {
      useQuickMeasure.getState().exitMode()
    }
  }, [mode, workspaceVisible, hasOtherEditor])

  // Keyboard shortcuts while quick measure mode is active
  useEffect(() => {
    if (!workspaceVisible || mode === null) return
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName) || target.isContentEditable)) {
        if (e.key !== 'Escape') return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        useQuickMeasure.getState().exitMode()
        return
      }
      if (e.key === 'Enter' && mode === 'perimeter') {
        const st = useQuickMeasure.getState()
        if (st.draftPoints.length >= 2) {
          e.preventDefault()
          e.stopPropagation()
          st.finishPerimeter()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [workspaceVisible, mode])

  return null
}
