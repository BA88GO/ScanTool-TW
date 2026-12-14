// SPDX-License-Identifier: AGPL-3.0-only
// 將步驟 1「智慧破洞修補」獨立 3D 覆蓋層（HoleRepairLayer）掛載至 SceneManager，
// 並在離開精靈模式或切至進階後處理時徹底卸載破洞線框與筆刷覆蓋層。

import { useEffect, useRef, type RefObject } from 'react'
import { usePrefs } from '../state/prefsStore'
import { useShell } from '../state/shellStore'
import { useStore } from '../state/store'
import type { SceneManager } from '../viewer/SceneManager'
import { HoleRepairLayer } from './holeRepairLayer'
import { useWizardHoleRepair } from './holeRepairStore'
import { PolygonCropOverlay } from './PolygonCropOverlay'

export function HoleRepairSync({ sceneRef }: { sceneRef: RefObject<SceneManager | null> }) {
  const layerRef = useRef<HoleRepairLayer | null>(null)

  const noviceMode = usePrefs((s) => s.noviceMode)
  const workspace = useShell((s) => s.workspace)
  const fileName = useStore((s) => s.fileName)
  const triangleCount = useStore((s) => s.triangleCount)

  const panelOpen = useWizardHoleRepair((s) => s.panelOpen)
  const mode = useWizardHoleRepair((s) => s.mode)
  const overlayVisible = useWizardHoleRepair((s) => s.overlayVisible)
  const brushTool = useWizardHoleRepair((s) => s.brushTool)
  const brushRadiusMm = useWizardHoleRepair((s) => s.brushRadiusMm)
  const takeoffRadiusMm = useWizardHoleRepair((s) => s.takeoffRadiusMm)
  const wandAngleDeg = useWizardHoleRepair((s) => s.wandAngleDeg)
  const smoothRadiusMm = useWizardHoleRepair((s) => s.smoothRadiusMm)
  const smoothStrength = useWizardHoleRepair((s) => s.smoothStrength)
  const smoothTaubin = useWizardHoleRepair((s) => s.smoothTaubin)

  const hasScan = Boolean(fileName) && triangleCount > 0
  const layerVisible = noviceMode && workspace === 'elements' && panelOpen && hasScan

  // 掛載獨立 SceneLayer 至 3D 視口；卸載（例如切至進階後處理）時徹底清除所有覆蓋層與狀態
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    const layer = new HoleRepairLayer(scene, scene.layerHost())
    layerRef.current = layer
    const detach = scene.addLayer(layer)
    return () => {
      detach()
      layerRef.current = null
      const st = useWizardHoleRepair.getState()
      if (st.brushTool !== 'off') st.setBrushTool('off')
      if (st.mode === 'smooth' || st.mode === 'crop' || st.mode === 'takeoff') st.setMode('auto')
      if (st.overlayVisible) st.clearScanResult()
    }
  }, [sceneRef])

  // 即時同步顯示狀態、破洞邊界線框、筆刷模式、魔棒角度與平滑筆刷參數
  useEffect(() => {
    layerRef.current?.syncConfig({
      visible: layerVisible,
      mode,
      overlayVisible,
      brushTool,
      brushRadiusMm,
      takeoffRadiusMm,
      wandAngleDeg,
      smoothRadiusMm,
      smoothStrength,
      smoothTaubin,
    })
  }, [
    layerVisible,
    mode,
    overlayVisible,
    brushTool,
    brushRadiusMm,
    takeoffRadiusMm,
    wandAngleDeg,
    smoothRadiusMm,
    smoothStrength,
    smoothTaubin,
  ])

  // 離開精靈模式、折疊區塊或無掃描檔時，立即關閉筆刷／平滑／裁切預覽並釋放滑鼠左鍵佔用
  useEffect(() => {
    if (!layerVisible) {
      const st = useWizardHoleRepair.getState()
      if (st.brushTool !== 'off') st.setBrushTool('off')
      if (st.mode === 'smooth' || st.mode === 'crop' || st.mode === 'takeoff') st.setMode('auto')
    }
  }, [layerVisible, brushTool, mode])

  // 按 Esc 鍵快速退出模式 B 抹除／魔棒筆刷、抹除特徵（消孔／削凸起）或取消離開模式 C 局部平滑筆刷
  useEffect(() => {
    const brushOn = layerVisible && mode === 'brush' && brushTool !== 'off'
    const takeoffOn = layerVisible && mode === 'takeoff'
    const smoothOn = layerVisible && mode === 'smooth'
    if (!brushOn && !takeoffOn && !smoothOn) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (brushOn) {
          useWizardHoleRepair.getState().setBrushTool('off')
        } else if (takeoffOn) {
          layerRef.current?.clearBrushSelection()
          useWizardHoleRepair.getState().setMode('auto')
        } else if (smoothOn) {
          layerRef.current?.cancelSmoothSession()
          useWizardHoleRepair.getState().setMode('auto')
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [layerVisible, mode, brushTool])

  return <PolygonCropOverlay sceneRef={sceneRef} active={layerVisible && mode === 'crop'} />
}
