// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 3「3D 局部貼合塊（模組 3）」前端狀態 Store 與圖層控制橋接

import { create } from 'zustand'
import type { BuiltFile } from '../app/exports'
import type { PatchExtrudeMode, PatchNurbsDiagnostics, PatchSolidResult } from './patchExtractor'

export type Step3Mode = 'slice' | 'patch'
export type PatchBrushTool = 'off' | 'paint' | 'wand' | 'erase'
export type PatchSurfaceResolution = 32 | 48 | 64 | 96 | 128

export interface PatchPreviewStats {
  topTriangles: number
  bottomTriangles: number
  sideTriangles: number
  totalTriangles: number
  boundaryEdges: number
  boundaryLoops: number
  watertight: boolean
  singleClosedManifold: boolean
}

export interface PatchLayerController {
  clearSelection(): void
  previewSolid(): PatchSolidResult
  hidePreview(): void
  exportStl(stem: string): BuiltFile
  exportNurbsIges(stem: string): BuiltFile
}

let activeController: PatchLayerController | null = null

export function registerPatchController(ctrl: PatchLayerController | null): void {
  activeController = ctrl
}

export function getPatchController(): PatchLayerController | null {
  return activeController
}

interface WizardPatchState {
  /** 步驟 3 作用中模式：2D 剖面切片 或 3D 局部貼合塊 */
  step3Mode: Step3Mode
  /** 筆刷互動模式：關閉 / 球形筆刷 / 魔棒選面 / 橡皮擦 */
  brushTool: PatchBrushTool
  /** 筆刷半徑（單位 mm，預設 10） */
  brushRadiusMm: number
  /** 魔棒相鄰面夾角容差（5° ～ 60°，預設 20°） */
  wandAngleDeg: number
  /** 拉普拉斯平滑強度（0 ～ 5 次，預設 1；0 為完全保留銳邊） */
  smoothIterations: number
  /** 裝配間隙外擴（單位 mm，預設 0.2） */
  clearanceMm: number
  /** 實體加厚厚度（單位 mm，預設 6.0） */
  thicknessMm: number
  /** 生成方向：平底厚塊（曲面平均法向）或等厚曲面殼（各點法向） */
  extrudeMode: PatchExtrudeMode
  /** NURBS 曲面重採樣細緻度（32 粗糙 / 48 標準 / 64 精細 / 96 超細 / 128 極致） */
  surfaceResolution: PatchSurfaceResolution
  /** 已選取三角形數量 */
  selectedCount: number
  /** NURBS 選區形狀防呆診斷（覆蓋率與陡峭折邊比例） */
  nurbsDiagnostics: PatchNurbsDiagnostics | null
  /** 目前 3D 預覽實體統計資訊 */
  previewStats: PatchPreviewStats | null
  /** 是否正顯示 3D 貼合實體預覽 */
  previewVisible: boolean

  setStep3Mode: (mode: Step3Mode) => void
  setBrushTool: (tool: PatchBrushTool) => void
  setBrushRadiusMm: (mm: number) => void
  setWandAngleDeg: (deg: number) => void
  setSmoothIterations: (iters: number) => void
  setClearanceMm: (mm: number) => void
  setThicknessMm: (mm: number) => void
  setExtrudeMode: (mode: PatchExtrudeMode) => void
  setSurfaceResolution: (res: PatchSurfaceResolution) => void
  setSelectedCount: (count: number) => void
  setNurbsDiagnostics: (diag: PatchNurbsDiagnostics | null) => void
  setPreviewResult: (stats: PatchPreviewStats | null, visible: boolean) => void
  resetSelectionState: () => void
}

export const useWizardPatch = create<WizardPatchState>((set) => ({
  step3Mode: 'slice',
  brushTool: 'off',
  brushRadiusMm: 10,
  wandAngleDeg: 20,
  smoothIterations: 1,
  clearanceMm: 0.2,
  thicknessMm: 6.0,
  extrudeMode: 'average-normal',
  surfaceResolution: 48,
  selectedCount: 0,
  nurbsDiagnostics: null,
  previewStats: null,
  previewVisible: false,

  setStep3Mode: (step3Mode) =>
    set((s) => ({
      step3Mode,
      brushTool: step3Mode === 'patch' ? s.brushTool : 'off',
    })),
  setBrushTool: (brushTool) => set({ brushTool }),
  setBrushRadiusMm: (brushRadiusMm) =>
    set({ brushRadiusMm: Math.max(0.5, Number.isFinite(brushRadiusMm) ? brushRadiusMm : 10) }),
  setWandAngleDeg: (wandAngleDeg) =>
    set({ wandAngleDeg: Math.max(5, Math.min(60, Math.round(Number.isFinite(wandAngleDeg) ? wandAngleDeg : 20))) }),
  setSmoothIterations: (smoothIterations) =>
    set({ smoothIterations: Math.max(0, Math.min(5, Math.round(smoothIterations))) }),
  setClearanceMm: (clearanceMm) =>
    set({ clearanceMm: Number.isFinite(clearanceMm) ? clearanceMm : 0.2 }),
  setThicknessMm: (thicknessMm) =>
    set({ thicknessMm: Math.max(0.2, Number.isFinite(thicknessMm) ? thicknessMm : 6.0) }),
  setExtrudeMode: (extrudeMode) => set({ extrudeMode }),
  setSurfaceResolution: (surfaceResolution) => set({ surfaceResolution }),
  setSelectedCount: (selectedCount) => set({ selectedCount }),
  setNurbsDiagnostics: (nurbsDiagnostics) => set({ nurbsDiagnostics }),
  setPreviewResult: (previewStats, previewVisible) => set({ previewStats, previewVisible }),
  resetSelectionState: () =>
    set({
      brushTool: 'off',
      selectedCount: 0,
      nurbsDiagnostics: null,
      previewStats: null,
      previewVisible: false,
    }),
}))
