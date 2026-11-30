// SPDX-License-Identifier: AGPL-3.0-only
// 將獨立 3D 筆刷覆蓋層（PatchBrushLayer）掛載至 SceneManager，
// 並隨精靈模式、工作區、掃描狀態與筆刷設定即時同步。

import { useEffect, useRef, type RefObject } from 'react'
import { usePrefs } from '../state/prefsStore'
import { useShell } from '../state/shellStore'
import { useStore } from '../state/store'
import type { SceneManager } from '../viewer/SceneManager'
import { PatchBrushLayer } from './patchBrushLayer'
import { useWizardPatch } from './patchStore'

export function PatchBrushSync({ sceneRef }: { sceneRef: RefObject<SceneManager | null> }) {
  const layerRef = useRef<PatchBrushLayer | null>(null)

  const noviceMode = usePrefs((s) => s.noviceMode)
  const workspace = useShell((s) => s.workspace)
  const fileName = useStore((s) => s.fileName)
  const triangleCount = useStore((s) => s.triangleCount)

  const step3Mode = useWizardPatch((s) => s.step3Mode)
  const brushTool = useWizardPatch((s) => s.brushTool)
  const brushRadiusMm = useWizardPatch((s) => s.brushRadiusMm)
  const wandAngleDeg = useWizardPatch((s) => s.wandAngleDeg)

  const hasScan = Boolean(fileName) && triangleCount > 0
  const layerVisible = noviceMode && workspace === 'elements' && step3Mode === 'patch' && hasScan

  // 掛載獨立 SceneLayer 至 3D 視口（在 Viewer onReady 後保證 sceneRef.current 已就緒）
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    const layer = new PatchBrushLayer(scene, scene.layerHost())
    layerRef.current = layer
    const detach = scene.addLayer(layer)
    return () => {
      detach()
      layerRef.current = null
      const patch = useWizardPatch.getState()
      if (patch.brushTool !== 'off') patch.setBrushTool('off')
      if (patch.selectedCount > 0 || patch.previewVisible || patch.previewStats) {
        patch.resetSelectionState()
      }
    }
  }, [sceneRef])

  // 同步顯示狀態、筆刷開關、筆刷半徑與魔棒夾角容差
  useEffect(() => {
    layerRef.current?.syncConfig({
      visible: layerVisible,
      brushTool,
      brushRadiusMm,
      wandAngleDeg,
    })
  }, [layerVisible, brushTool, brushRadiusMm, wandAngleDeg])

  // 離開新手模式、切換至非 3D 工作區或卸載模型時自動釋放筆刷左鍵佔用
  useEffect(() => {
    if (!layerVisible && brushTool !== 'off') {
      useWizardPatch.getState().setBrushTool('off')
    }
  }, [layerVisible, brushTool])

  // 按 Esc 鍵快速退出筆刷塗抹模式
  useEffect(() => {
    if (!layerVisible || brushTool === 'off') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        useWizardPatch.getState().setBrushTool('off')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [layerVisible, brushTool])

  return null
}
