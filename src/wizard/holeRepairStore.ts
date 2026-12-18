// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 1「智慧破洞修補」前端狀態 Store 與 3D 覆蓋層控制橋接

import { create } from 'zustand'
import type { PolygonCropDirection, ScreenPoint2D } from './meshPolygonCrop'

export type HoleRepairMode = 'auto' | 'crop' | 'brush' | 'smooth' | 'takeoff'
export type HoleBrushTool = 'off' | 'paint' | 'wand' | 'erase'

export interface HoleLoopSummary {
  id: number
  diameterMm: number
  edgeCount: number
}

export interface MeshStlSnapshot {
  /** 還原時使用的 STL 檔名（必為 .stl 副檔名以供原生載入流程解析） */
  fileName: string
  /** 修補前的 Binary STL 位元組資料 */
  stlBytes: Uint8Array
}

export interface HoleRepairExecutionOutput {
  /** 供原生載入流程替換 3D 場景之記憶體內 Binary STL File */
  file: File
  /** 修補後 Binary STL 位元組資料（供「匯出修補後 STL」直接下載） */
  stlBytes: Uint8Array
  /** 執行修補當下的原始模型快照（供「還原修補前模型」使用） */
  snapshot: MeshStlSnapshot
  filledLoops: number
  skippedLargeLoops: number
  removedTriangles: number
  addedTriangles: number
  remainingLoops: number
  triangleCount: number
}

export interface SmoothApplyOutput {
  /** 供原生載入流程替換 3D 場景之記憶體內 Binary STL File */
  file: File
  /** 平滑後 Binary STL 位元組資料 */
  stlBytes: Uint8Array
  /** 套用平滑前的原始模型快照（供「還原平滑前模型」使用） */
  snapshot: MeshStlSnapshot
  triangleCount: number
  strokeCount: number
}

export interface CropExecutionOutput {
  /** 供原生載入流程替換 3D 場景之記憶體內 Binary STL File */
  file: File
  /** 裁切後 Binary STL 位元組資料 */
  stlBytes: Uint8Array
  /** 執行裁切當下的原始模型快照（供「還原修補前模型」使用） */
  snapshot: MeshStlSnapshot
  triangleCount: number
  removedTriangles: number
  removedIslands: number
  filledLoops: number
  addedTriangles: number
  remainingLoops: number
}

export interface DecimateExecutionOutput {
  /** 供原生載入流程替換 3D 場景之記憶體內 Binary STL File */
  file: File
  /** 執行降面當下的原始模型快照（供「還原降面前模型」使用） */
  snapshot: MeshStlSnapshot
  triangleCount: number
  totalArea: number
  cellSize: number
}

export interface FlipNormalsExecutionOutput {
  /** 供原生載入流程替換 3D 場景之記憶體內 Binary STL File */
  file: File
  /** 翻轉後 Binary STL 位元組資料 */
  stlBytes: Uint8Array
  /** 執行翻轉法線當下的原始模型快照（供「還原修補前模型」使用） */
  snapshot: MeshStlSnapshot
  triangleCount: number
}

export interface HoleRepairController {
  /** 取得目前載入模型的實際總表面積（mm^2，供步驟 1 即時估算網格精度） */
  getSurfaceAreaMm2(): number
  /** 步驟 1：以實際表面積推算網格邊長執行空間分群降面，並回傳記憶體內 Binary STL 與降面前快照 */
  runSurfaceAreaDecimate(
    targetFaces: number,
    stem: string,
    origFileName: string,
  ): DecimateExecutionOutput
  /** 掃描目前模型的開放破洞並在 3D 畫布繪製橘紅色線框覆蓋層 */
  scanHoles(): { total: number; loops: HoleLoopSummary[] }
  /** 隱藏／清除 3D 破洞邊界線框覆蓋層 */
  clearHoleOverlay(): void
  /** 清除模式 B 筆刷選區 */
  clearBrushSelection(): void
  /** 模式 A：執行自動啃邊補洞並回傳記憶體內 Binary STL 與修補前快照 */
  runAutoRepair(stem: string, origFileName: string): HoleRepairExecutionOutput
  /** 模式 B：執行筆刷抹除並平滑重鋪，回傳記憶體內 Binary STL 與修補前快照 */
  runBrushRepair(stem: string, origFileName: string): HoleRepairExecutionOutput
  /** 抹除特徵（消孔／削凸起）：執行四段自動巨集（刪選區→啃邊1圈→自動補洞→局部Taubin平滑） */
  runTakeoffRepair(stem: string, origFileName: string): HoleRepairExecutionOutput
  /** 模式 C（局部平滑筆刷）：復原上一筆平滑筆劃 */
  undoSmoothStroke(): boolean
  /** 模式 C（局部平滑筆刷）：將即時預覽平滑結果轉為 Binary STL 並回傳寫回所需資料 */
  applySmoothResult(stem: string, origFileName: string): SmoothApplyOutput
  /** 模式 C（局部平滑筆刷）：取消放棄平滑預覽並還原原網格顯示 */
  cancelSmoothSession(): void
  /** 多邊形裁切：依 2D 螢幕多邊形計算即將切除的三角形並顯示紅色高亮預覽 */
  previewPolygonCrop(
    polygon: ReadonlyArray<ScreenPoint2D>,
    viewportWidth: number,
    viewportHeight: number,
  ): number
  /** 多邊形裁切：重新依目前裁切方向／穿透設定計算既有閉合多邊形選區 */
  refreshPolygonCropPreview(): number
  /** 多邊形裁切：清除多邊形與 3D 紅色高亮預覽 */
  clearPolygonCrop(): void
  /** 多邊形裁切：執行裁切（可選自動清孤島與自動封口）並回傳 Binary STL 與快照 */
  executePolygonCrop(autoCap: boolean, stem: string, origFileName: string): CropExecutionOutput
  /** 一鍵翻轉全部三角面繞序與法線，回傳記憶體內 Binary STL 與翻轉前快照 */
  flipNormals(stem: string, origFileName: string): FlipNormalsExecutionOutput
}

let activeController: HoleRepairController | null = null
/** 修補前原始模型快照（留存於模組記憶體，不放進 Zustand 序列化避免大型 TypedArray 觸發多餘比較） */
let beforeRepairSnapshot: MeshStlSnapshot | null = null
/** 步驟 1 修補復原堆疊（供 Ctrl+Z 一步退回使用，最多保留 8 筆） */
const repairUndoStack: MeshStlSnapshot[] = []
const MAX_REPAIR_UNDO_STACK = 8
/** 步驟 1 降面前原始模型快照（專屬「還原降面前模型」按鈕使用） */
let beforeDecimateSnapshot: MeshStlSnapshot | null = null
/** 最近一次修補完成的 Binary STL（供「匯出修補後 STL」按鈕直接輸出） */
let lastRepairedStl: { fileName: string; stlBytes: Uint8Array } | null = null
/** 內部替換掃描旗標：區分「修補／還原替換模型」與「使用者外部匯入新檔案」 */
let internalSwapDepth = 0

export function registerHoleRepairController(ctrl: HoleRepairController | null): void {
  activeController = ctrl
}

export function getHoleRepairController(): HoleRepairController | null {
  return activeController
}

export function getBeforeRepairSnapshot(): MeshStlSnapshot | null {
  return beforeRepairSnapshot
}

export function pushRepairUndoSnapshot(snap: MeshStlSnapshot): void {
  repairUndoStack.push(snap)
  if (repairUndoStack.length > MAX_REPAIR_UNDO_STACK) {
    repairUndoStack.shift()
  }
}

export function popRepairUndoSnapshot(): MeshStlSnapshot | null {
  return repairUndoStack.pop() ?? null
}

export function getRepairUndoCount(): number {
  return repairUndoStack.length
}

export function setBeforeRepairSnapshot(
  snap: MeshStlSnapshot | null,
  kind: 'repair' | 'smooth' = 'repair',
): void {
  beforeRepairSnapshot = snap
  useWizardHoleRepair
    .getState()
    .setSnapshotFlags(
      beforeRepairSnapshot !== null,
      lastRepairedStl !== null,
      beforeRepairSnapshot !== null ? kind : null,
    )
}

export function getBeforeDecimateSnapshot(): MeshStlSnapshot | null {
  return beforeDecimateSnapshot
}

export function setBeforeDecimateSnapshot(snap: MeshStlSnapshot | null): void {
  beforeDecimateSnapshot = snap
  useWizardHoleRepair.getState().setDecimateSnapshotFlag(beforeDecimateSnapshot !== null)
}

export function getLastRepairedStl(): { fileName: string; stlBytes: Uint8Array } | null {
  return lastRepairedStl
}

export function setLastRepairedStl(file: { fileName: string; stlBytes: Uint8Array } | null): void {
  lastRepairedStl = file
  useWizardHoleRepair.getState().setSnapshotFlags(beforeRepairSnapshot !== null, lastRepairedStl !== null)
}

export function beginInternalScanSwap(): void {
  internalSwapDepth++
}

export function endInternalScanSwap(): void {
  internalSwapDepth = Math.max(0, internalSwapDepth - 1)
}

export function isInternalScanSwap(): boolean {
  return internalSwapDepth > 0
}

interface WizardHoleRepairState {
  /** 步驟 1「智慧破洞修補」折疊區塊是否展開 */
  panelOpen: boolean
  /** 目前修補模式：模式 A（自動啃邊補洞）或 模式 B（筆刷抹除重鋪） */
  mode: HoleRepairMode
  /** 模式 A：啃邊圈數（0 ～ 4，預設 1） */
  erodeRings: number
  /** 模式 A：最大補洞尺寸（單位 mm，預設 60） */
  maxHoleDiameterMm: number
  /** 曲面平滑過渡開關（預設開啟） */
  smoothFill: boolean
  /** 是否已完成破洞掃描 */
  scanned: boolean
  /** 偵測到的開放破洞清單摘要 */
  holeLoops: HoleLoopSummary[]
  /** 破洞邊界 3D 線框覆蓋層是否顯示中 */
  overlayVisible: boolean
  /** 模式 B：3D 抹除筆刷工具狀態（關閉 / 球形筆刷 / 魔棒選面 / 橡皮擦） */
  brushTool: HoleBrushTool
  /** 模式 B：筆刷半徑（單位 mm，預設 8） */
  brushRadiusMm: number
  /** 模式 B：魔棒相鄰面夾角容差（5° ～ 60°，預設 20°） */
  wandAngleDeg: number
  /** 模式 B：筆刷已標記三角形數量 */
  brushSelectedCount: number
  /** 抹除特徵（消孔／削凸起）：3D 球體筆刷半徑（單位 mm，預設 4.0） */
  takeoffRadiusMm: number
  /** 模式 C（局部平滑筆刷）：筆刷半徑（2 ～ 30 mm，預設 8） */
  smoothRadiusMm: number
  /** 模式 C（局部平滑筆刷）：平滑強度（10% ～ 100%，預設 40%） */
  smoothStrength: number
  /** 模式 C（局部平滑筆刷）：防縮水模式（Taubin λ=0.5, μ=-0.53，預設開啟） */
  smoothTaubin: boolean
  /** 模式 C（局部平滑筆刷）：可復原筆劃數 */
  smoothUndoCount: number
  /** 模式 C（局部平滑筆刷）：鎖定的開放邊界頂點數 */
  smoothLockedCount: number
  /** 多邊形裁切：裁切方向（預設刪除框內） */
  cropDirection: PolygonCropDirection
  /** 多邊形裁切：穿透選取開關（預設開啟） */
  cropSelectThrough: boolean
  /** 多邊形裁切：裁切後自動清除懸浮碎渣（預設開啟） */
  cropRemoveIslands: boolean
  /** 多邊形裁切：預計切除的三角形數 */
  cropSelectedCount: number
  /** 多邊形裁切：目前多邊形是否已閉合 */
  cropPolygonClosed: boolean
  /** 多邊形裁切：重畫選區請求計數器（供覆蓋層清空草稿） */
  cropResetNonce: number
  /** 是否持有修補／平滑前原始快照（控制「還原修補／平滑前模型」按鈕） */
  hasSnapshot: boolean
  /** 最近一次快照來源類型（用於顯示「還原平滑前模型」或「還原修補前模型」） */
  snapshotKind: 'repair' | 'smooth' | null
  /** 是否持有修補／平滑後 STL（控制「匯出修補後 STL」按鈕） */
  hasRepairedStl: boolean
  /** 是否持有步驟 1 降面前原始快照（控制「還原降面前模型」按鈕） */
  hasDecimateSnapshot: boolean
  /** 目前載入模型的實際總表面積（mm^2，供步驟 1 即時估算網格精度） */
  meshSurfaceAreaMm2: number

  setPanelOpen: (open: boolean) => void
  setMode: (mode: HoleRepairMode) => void
  setErodeRings: (rings: number) => void
  setMaxHoleDiameterMm: (mm: number) => void
  setSmoothFill: (on: boolean) => void
  setScanResult: (loops: HoleLoopSummary[], overlayVisible: boolean) => void
  clearScanResult: () => void
  setBrushTool: (tool: HoleBrushTool) => void
  setBrushRadiusMm: (mm: number) => void
  setWandAngleDeg: (deg: number) => void
  setBrushSelectedCount: (count: number) => void
  setTakeoffRadiusMm: (mm: number) => void
  setSmoothRadiusMm: (mm: number) => void
  setSmoothStrength: (pct: number) => void
  setSmoothTaubin: (on: boolean) => void
  setSmoothSessionInfo: (undoCount: number, lockedCount?: number) => void
  setCropDirection: (dir: PolygonCropDirection) => void
  setCropSelectThrough: (on: boolean) => void
  setCropRemoveIslands: (on: boolean) => void
  setCropPreviewState: (selectedCount: number, closed: boolean) => void
  requestCropReset: () => void
  setSnapshotFlags: (hasSnapshot: boolean, hasRepairedStl: boolean, kind?: 'repair' | 'smooth' | null) => void
  setDecimateSnapshotFlag: (hasDecimateSnapshot: boolean) => void
  setMeshSurfaceAreaMm2: (meshSurfaceAreaMm2: number) => void
  resetTransientState: () => void
  resetAllForNewFile: () => void
}

export const useWizardHoleRepair = create<WizardHoleRepairState>((set) => ({
  panelOpen: true,
  mode: 'auto',
  erodeRings: 1,
  maxHoleDiameterMm: 60,
  smoothFill: true,
  scanned: false,
  holeLoops: [],
  overlayVisible: false,
  brushTool: 'off',
  brushRadiusMm: 8,
  wandAngleDeg: 20,
  brushSelectedCount: 0,
  takeoffRadiusMm: 4,
  smoothRadiusMm: 8,
  smoothStrength: 40,
  smoothTaubin: true,
  smoothUndoCount: 0,
  smoothLockedCount: 0,
  cropDirection: 'delete-inside',
  cropSelectThrough: true,
  cropRemoveIslands: true,
  cropSelectedCount: 0,
  cropPolygonClosed: false,
  cropResetNonce: 0,
  hasSnapshot: false,
  snapshotKind: null,
  hasRepairedStl: false,
  hasDecimateSnapshot: false,
  meshSurfaceAreaMm2: 0,

  setPanelOpen: (panelOpen) =>
    set((s) => ({
      panelOpen,
      brushTool: panelOpen ? s.brushTool : 'off',
      overlayVisible: panelOpen ? s.overlayVisible : false,
      mode: !panelOpen && (s.mode === 'smooth' || s.mode === 'crop' || s.mode === 'takeoff') ? 'auto' : s.mode,
      cropSelectedCount: panelOpen ? s.cropSelectedCount : 0,
      cropPolygonClosed: panelOpen ? s.cropPolygonClosed : false,
    })),
  setMode: (mode) =>
    set((s) => ({
      mode,
      brushTool: mode === 'brush' ? s.brushTool : 'off',
      cropSelectedCount: mode === 'crop' ? s.cropSelectedCount : 0,
      cropPolygonClosed: mode === 'crop' ? s.cropPolygonClosed : false,
    })),
  setErodeRings: (erodeRings) =>
    set({ erodeRings: Math.max(0, Math.min(4, Math.round(erodeRings))) }),
  setMaxHoleDiameterMm: (maxHoleDiameterMm) =>
    set({
      maxHoleDiameterMm: Math.max(1, Number.isFinite(maxHoleDiameterMm) ? maxHoleDiameterMm : 60),
    }),
  setSmoothFill: (smoothFill) => set({ smoothFill }),
  setScanResult: (holeLoops, overlayVisible) =>
    set({ scanned: true, holeLoops, overlayVisible }),
  clearScanResult: () =>
    set({ scanned: false, holeLoops: [], overlayVisible: false }),
  setBrushTool: (brushTool) => set({ brushTool }),
  setBrushRadiusMm: (brushRadiusMm) =>
    set({ brushRadiusMm: Math.max(0.5, Number.isFinite(brushRadiusMm) ? brushRadiusMm : 8) }),
  setWandAngleDeg: (wandAngleDeg) =>
    set({ wandAngleDeg: Math.max(5, Math.min(60, Math.round(Number.isFinite(wandAngleDeg) ? wandAngleDeg : 20))) }),
  setBrushSelectedCount: (brushSelectedCount) => set({ brushSelectedCount }),
  setTakeoffRadiusMm: (takeoffRadiusMm) =>
    set({ takeoffRadiusMm: Math.max(0.5, Number.isFinite(takeoffRadiusMm) ? takeoffRadiusMm : 4) }),
  setSmoothRadiusMm: (smoothRadiusMm) =>
    set({ smoothRadiusMm: Math.max(2, Math.min(30, Number.isFinite(smoothRadiusMm) ? smoothRadiusMm : 8)) }),
  setSmoothStrength: (smoothStrength) =>
    set({ smoothStrength: Math.max(10, Math.min(100, Math.round(Number.isFinite(smoothStrength) ? smoothStrength : 40))) }),
  setSmoothTaubin: (smoothTaubin) => set({ smoothTaubin }),
  setSmoothSessionInfo: (smoothUndoCount, lockedCount) =>
    set((s) => ({
      smoothUndoCount,
      smoothLockedCount: lockedCount !== undefined ? lockedCount : s.smoothLockedCount,
    })),
  setCropDirection: (cropDirection) => set({ cropDirection }),
  setCropSelectThrough: (cropSelectThrough) => set({ cropSelectThrough }),
  setCropRemoveIslands: (cropRemoveIslands) => set({ cropRemoveIslands }),
  setCropPreviewState: (cropSelectedCount, cropPolygonClosed) =>
    set({ cropSelectedCount, cropPolygonClosed }),
  requestCropReset: () =>
    set((s) => ({
      cropSelectedCount: 0,
      cropPolygonClosed: false,
      cropResetNonce: s.cropResetNonce + 1,
    })),
  setSnapshotFlags: (hasSnapshot, hasRepairedStl, kind) =>
    set((s) => ({
      hasSnapshot,
      hasRepairedStl,
      snapshotKind: kind !== undefined ? kind : hasSnapshot ? s.snapshotKind : null,
    })),
  setDecimateSnapshotFlag: (hasDecimateSnapshot) => set({ hasDecimateSnapshot }),
  setMeshSurfaceAreaMm2: (meshSurfaceAreaMm2) => set({ meshSurfaceAreaMm2 }),
  resetTransientState: () =>
    set((s) => ({
      scanned: false,
      holeLoops: [],
      overlayVisible: false,
      brushTool: 'off',
      brushSelectedCount: 0,
  takeoffRadiusMm: 4,
      smoothUndoCount: 0,
      smoothLockedCount: 0,
      cropSelectedCount: 0,
      cropPolygonClosed: false,
      cropResetNonce: s.cropResetNonce + 1,
    })),
  resetAllForNewFile: () => {
    beforeRepairSnapshot = null
    beforeDecimateSnapshot = null
    lastRepairedStl = null
    repairUndoStack.length = 0
    set((s) => ({
      scanned: false,
      holeLoops: [],
      overlayVisible: false,
      brushTool: 'off',
      brushSelectedCount: 0,
  takeoffRadiusMm: 4,
      smoothUndoCount: 0,
      smoothLockedCount: 0,
      cropSelectedCount: 0,
      cropPolygonClosed: false,
      cropResetNonce: s.cropResetNonce + 1,
      hasSnapshot: false,
      snapshotKind: null,
      hasRepairedStl: false,
      hasDecimateSnapshot: false,
    }))
  },
}))
