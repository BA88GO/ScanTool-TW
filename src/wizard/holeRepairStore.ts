// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 1「智慧破洞修補」前端狀態 Store 與 3D 覆蓋層控制橋接

import { create } from 'zustand'

export type HoleRepairMode = 'auto' | 'brush' | 'smooth'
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

export interface HoleRepairController {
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
  /** 模式 C（局部平滑筆刷）：復原上一筆平滑筆劃 */
  undoSmoothStroke(): boolean
  /** 模式 C（局部平滑筆刷）：將即時預覽平滑結果轉為 Binary STL 並回傳寫回所需資料 */
  applySmoothResult(stem: string, origFileName: string): SmoothApplyOutput
  /** 模式 C（局部平滑筆刷）：取消放棄平滑預覽並還原原網格顯示 */
  cancelSmoothSession(): void
}

let activeController: HoleRepairController | null = null
/** 修補前原始模型快照（留存於模組記憶體，不放進 Zustand 序列化避免大型 TypedArray 觸發多餘比較） */
let beforeRepairSnapshot: MeshStlSnapshot | null = null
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
  /** 是否持有修補／平滑前原始快照（控制「還原修補／平滑前模型」按鈕） */
  hasSnapshot: boolean
  /** 最近一次快照來源類型（用於顯示「還原平滑前模型」或「還原修補前模型」） */
  snapshotKind: 'repair' | 'smooth' | null
  /** 是否持有修補／平滑後 STL（控制「匯出修補後 STL」按鈕） */
  hasRepairedStl: boolean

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
  setSmoothRadiusMm: (mm: number) => void
  setSmoothStrength: (pct: number) => void
  setSmoothTaubin: (on: boolean) => void
  setSmoothSessionInfo: (undoCount: number, lockedCount?: number) => void
  setSnapshotFlags: (hasSnapshot: boolean, hasRepairedStl: boolean, kind?: 'repair' | 'smooth' | null) => void
  resetTransientState: () => void
  resetAllForNewFile: () => void
}

export const useWizardHoleRepair = create<WizardHoleRepairState>((set) => ({
  panelOpen: false,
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
  smoothRadiusMm: 8,
  smoothStrength: 40,
  smoothTaubin: true,
  smoothUndoCount: 0,
  smoothLockedCount: 0,
  hasSnapshot: false,
  snapshotKind: null,
  hasRepairedStl: false,

  setPanelOpen: (panelOpen) =>
    set((s) => ({
      panelOpen,
      brushTool: panelOpen ? s.brushTool : 'off',
      overlayVisible: panelOpen ? s.overlayVisible : false,
      mode: !panelOpen && s.mode === 'smooth' ? 'auto' : s.mode,
    })),
  setMode: (mode) =>
    set((s) => ({
      mode,
      brushTool: mode === 'brush' ? s.brushTool : 'off',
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
  setSnapshotFlags: (hasSnapshot, hasRepairedStl, kind) =>
    set((s) => ({
      hasSnapshot,
      hasRepairedStl,
      snapshotKind: kind !== undefined ? kind : hasSnapshot ? s.snapshotKind : null,
    })),
  resetTransientState: () =>
    set({
      scanned: false,
      holeLoops: [],
      overlayVisible: false,
      brushTool: 'off',
      brushSelectedCount: 0,
      smoothUndoCount: 0,
      smoothLockedCount: 0,
    }),
  resetAllForNewFile: () => {
    beforeRepairSnapshot = null
    lastRepairedStl = null
    set({
      scanned: false,
      holeLoops: [],
      overlayVisible: false,
      brushTool: 'off',
      brushSelectedCount: 0,
      smoothUndoCount: 0,
      smoothLockedCount: 0,
      hasSnapshot: false,
      snapshotKind: null,
      hasRepairedStl: false,
    })
  },
}))
