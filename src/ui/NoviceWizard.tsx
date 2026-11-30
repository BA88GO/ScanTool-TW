// SPDX-License-Identifier: AGPL-3.0-only
// 新手模式左側「四步引導精靈」面板：
// 步驟 1：匯入與面數監測／一鍵最佳化降面
// 步驟 2：一鍵自動擺正與底面種子平面修正
// 步驟 3：多剖面管理清單（最大外輪廓 Shadow section、Z 軸滑桿與數值即時預覽、
//         連續新增多層水平剖面、獨立 2D 細修畫布入口、顯示／隱藏／刪除管理）
// 步驟 4：匯出擺正後 STL 與單一多圖層 1:1 DXF（合併所有已勾選與細修之剖面）

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { manualRigid } from '../core/alignment'
import type { Rigid } from '../core/deviation/rigid'
import { SCAN_ACCEPT } from '../core/formats'
import { cutSummary } from '../core/section/slice'
import { isShadow } from '../state/sectionModel'
import { sectionDraftReady, useStore } from '../state/store'
import { useFlat } from '../state/flatStore'
import { usePrefs } from '../state/prefsStore'
import { useShell, type Workspace } from '../state/shellStore'
import { plugins } from '../plugins/registry'
import { listCommands, runCommand } from '../commands/registry'
import { useCommandActivity } from '../commands/activity'
import { exportStem, saveBuilt, textBytes } from '../app/exports'
import { useLength } from '../app/useUnits'
import { typedFigure, useFieldUnits } from './NumberField'
import {
  buildDxfLayerName,
  rawSectionSegmentCount,
  sectionAxisInfo,
  type Section2DData,
  type SectionAxis,
} from '../wizard/sectionGeometry'
import { buildMultiLayerDxf, type DxfLayerInput } from '../wizard/dxfWriter'
import { buildMultiLayerIges, type IgesLayerInput } from '../wizard/igesWriter'
import { resolveSection2D, useWizardSections } from '../wizard/wizardSectionStore'
import { SectionEditorModal } from '../wizard/SectionEditorModal'
import { getPatchController, useWizardPatch, type PatchBrushTool, type Step3Mode } from '../wizard/patchStore'
import { useWizardFlattenBottom } from '../wizard/flattenBottomStore'
import { getRotateController, useWizardRotate } from '../wizard/rotateGizmoStore'
import {
  beginInternalScanSwap,
  endInternalScanSwap,
  getBeforeRepairSnapshot,
  getHoleRepairController,
  getLastRepairedStl,
  isInternalScanSwap,
  setBeforeRepairSnapshot,
  setLastRepairedStl,
  useWizardHoleRepair,
  type HoleBrushTool,
  type HoleRepairMode,
} from '../wizard/holeRepairStore'

/** 超過此三角面數時提示新手進行一鍵瘦身 */
const HIGH_TRI_THRESHOLD = 300_000
/** 步驟 1 預設情境降面目標三角面數（CAD 逆向推薦：15 萬面） */
const DEFAULT_REDUCE_TRIANGLES = 150_000
/** 步驟 1 情境降面檔位預設表 */
const REDUCE_PRESETS = [
  {
    id: 'light',
    label: '極速輕量',
    sub: '5 萬面',
    target: 50_000,
    tooltip: '適合快速預覽與單純切外輪廓',
  },
  {
    id: 'cad',
    label: 'CAD 逆向推薦',
    sub: '15 萬面',
    target: 150_000,
    tooltip: '兼顧結構精度與 Shapr3D 流暢度',
  },
  {
    id: 'detail',
    label: '外觀細節保留',
    sub: '40 萬面',
    target: 400_000,
    tooltip: '保留浮雕字體與細微紋路',
  },
] as const

type OriginPreset = 'bottom-center' | 'bbox-center' | 'min-corner'

const ORIGIN_PRESETS: readonly {
  id: OriginPreset
  label: string
  recommended?: boolean
  tooltip: string
}[] = [
  {
    id: 'bottom-center',
    label: '底面中心',
    recommended: true,
    tooltip: '預設推薦：X/Y 置中於 0，模型最低點貼齊 Z = 0',
  },
  {
    id: 'bbox-center',
    label: '包圍盒中心',
    tooltip: 'X/Y/Z 幾何中心對齊 (0, 0, 0)',
  },
  {
    id: 'min-corner',
    label: '最小角歸零',
    tooltip: '模型包圍盒最小角對齊 (0, 0, 0)，全模型落在第一象限正座標',
  },
]

/** 精靈面板展開／收合狀態持久化鍵名 */
const WIZARD_OPEN_KEY = 'scantool.wizardopen'

const readWizardOpen = (): boolean => {
  try {
    return localStorage.getItem(WIZARD_OPEN_KEY) !== '0'
  } catch {
    return true
  }
}

const writeWizardOpen = (open: boolean): void => {
  try {
    localStorage.setItem(WIZARD_OPEN_KEY, open ? '1' : '0')
  } catch {
    // 忽略儲存空間受限錯誤
  }
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

export interface AxisBounds3D {
  x: { min: number; max: number }
  y: { min: number; max: number }
  z: { min: number; max: number }
}

const AXIS_ACROSS: Record<SectionAxis, 'XY' | 'YZ' | 'XZ'> = {
  Z: 'XY',
  X: 'YZ',
  Y: 'XZ',
}

const AXIS_DRAFT_REF: Record<SectionAxis, 'x' | 'y' | 'z'> = {
  X: 'x',
  Y: 'y',
  Z: 'z',
}

export interface NoviceWizardProps {
  /** 是否處於「點選底面重新對齊」等待點選狀態 */
  pickingBaseFace: boolean
  /** 正在透過種子平面執行對齊中 */
  realigningBase: boolean
  /** 目前載入模型在世界座標下的 X / Y / Z 三軸上下界（單位 mm） */
  scanBounds: AxisBounds3D | null
  /** 套用手動移動／旋轉變換（與原版「按數值移動 / 旋轉」完全相同入口，含 Undo） */
  onApplyManual: (m: Rigid) => Promise<boolean | void> | void
  onOpenScan: (file: File) => void
  /** 以記憶體內毫米單位 Binary STL 直接替換目前掃描網格（供智慧破洞修補／還原使用） */
  onReplaceScan: (file: File) => Promise<void>
  onStartPickBaseFace: () => void
  onCancelPickBaseFace: () => void
  onStartHorizontalSection: () => void
  onEditSection: (id: number) => void
  onDeleteSection: (id: number) => void
  onConfirmSection: () => void
  onCancelSection: () => void
  onExportStl: () => void
  onExportDxf: () => void
}

export function NoviceWizard({
  pickingBaseFace,
  realigningBase,
  scanBounds,
  onApplyManual,
  onOpenScan,
  onReplaceScan,
  onStartPickBaseFace,
  onCancelPickBaseFace,
  onDeleteSection,
  onConfirmSection,
  onCancelSection,
  onExportStl,
  onExportDxf,
}: NoviceWizardProps) {
  const [open, setOpen] = useState(readWizardOpen)
  const [running, setRunning] = useState<'reduce' | 'repair' | 'restore' | 'align' | 'origin' | 'rotate' | 'shadow' | 'addSlice' | 'fit' | null>(null)
  const [note, setNote] = useState<{ step: 1 | 2 | 3 | 4; text: string; kind: 'ok' | 'err' } | null>(null)
  /** 步驟 1 降面目標三角面數（預設 CAD 逆向推薦 15 萬面） */
  const [reduceTarget, setReduceTarget] = useState<number>(DEFAULT_REDUCE_TRIANGLES)
  /** 步驟 3 切片軸向（預設 Z 軸水平切） */
  const [sliceAxis, setSliceAxis] = useState<SectionAxis>('Z')
  /** 陰影輪廓預留間隙，內部統一以 mm 儲存（預設 1 mm） */
  const [playMm, setPlayMm] = useState(1)
  /** 步驟 3 目前選定軸向的剖面位置（單位 mm） */
  const [sliceOffsetMm, setSliceOffsetMm] = useState(0)

  const playInputRef = useRef<HTMLInputElement>(null)
  const sliceOffsetInputRef = useRef<HTMLInputElement>(null)
  const patchClearanceInputRef = useRef<HTMLInputElement>(null)
  const patchThicknessInputRef = useRef<HTMLInputElement>(null)
  const holeMaxDiaInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const stepRefs = useRef<Record<1 | 2 | 3 | 4, HTMLElement | null>>({ 1: null, 2: null, 3: null, 4: null })
  const pendingStepRef = useRef<1 | 2 | 3 | 4 | null>(null)

  const fileName = useStore((s) => s.fileName)
  const triangleCount = useStore((s) => s.triangleCount)
  const modelCenter = useStore((s) => s.modelCenter)
  const modelSize = useStore((s) => s.modelSize)
  const storeBusy = useStore((s) => s.busy)
  const working = useStore((s) => s.working)
  const appliedAlignment = useStore((s) => s.appliedAlignment)
  const sections = useStore((s) => s.sections)
  const sectionDraft = useStore((s) => s.sectionDraft)
  const setSectionDraftOffset = useStore((s) => s.setSectionDraftOffset)
  const toggleSectionVisible = useStore((s) => s.toggleSectionVisible)

  const editedById = useWizardSections((s) => s.editedById)
  const uncheckedIds = useWizardSections((s) => s.uncheckedIds)
  const editingSectionId = useWizardSections((s) => s.editingSectionId)
  const openEditor = useWizardSections((s) => s.openEditor)
  const closeEditor = useWizardSections((s) => s.closeEditor)
  const saveEdited = useWizardSections((s) => s.saveEdited)
  const toggleChecked = useWizardSections((s) => s.toggleChecked)
  const setAllChecked = useWizardSections((s) => s.setAllChecked)
  const pruneMissing = useWizardSections((s) => s.pruneMissing)
  const resetWizardSections = useWizardSections((s) => s.resetAll)

  // 步驟 3「3D 局部貼合塊（模組 3）」狀態
  const step3Mode = useWizardPatch((s) => s.step3Mode)
  const patchBrushTool = useWizardPatch((s) => s.brushTool)
  const patchBrushRadiusMm = useWizardPatch((s) => s.brushRadiusMm)
  const patchWandAngleDeg = useWizardPatch((s) => s.wandAngleDeg)
  const patchSmoothIterations = useWizardPatch((s) => s.smoothIterations)
  const patchClearanceMm = useWizardPatch((s) => s.clearanceMm)
  const patchThicknessMm = useWizardPatch((s) => s.thicknessMm)
  const patchExtrudeMode = useWizardPatch((s) => s.extrudeMode)
  const patchSurfaceResolution = useWizardPatch((s) => s.surfaceResolution)
  const patchSelectedCount = useWizardPatch((s) => s.selectedCount)
  const patchPreviewStats = useWizardPatch((s) => s.previewStats)
  const patchPreviewVisible = useWizardPatch((s) => s.previewVisible)
  const setStep3Mode = useWizardPatch((s) => s.setStep3Mode)
  const setPatchBrushTool = useWizardPatch((s) => s.setBrushTool)
  const setPatchBrushRadiusMm = useWizardPatch((s) => s.setBrushRadiusMm)
  const setPatchWandAngleDeg = useWizardPatch((s) => s.setWandAngleDeg)
  const setPatchSmoothIterations = useWizardPatch((s) => s.setSmoothIterations)
  const setPatchClearanceMm = useWizardPatch((s) => s.setClearanceMm)
  const setPatchThicknessMm = useWizardPatch((s) => s.setThicknessMm)
  const setPatchExtrudeMode = useWizardPatch((s) => s.setExtrudeMode)
  const setPatchSurfaceResolution = useWizardPatch((s) => s.setSurfaceResolution)
  const resetPatchSelection = useWizardPatch((s) => s.resetSelectionState)

  // 步驟 2 點面放平底面（貼平 Z=0）狀態
  const flattenActive = useWizardFlattenBottom((s) => s.active)
  const flattenCommitting = useWizardFlattenBottom((s) => s.committing)
  const flattenFeedback = useWizardFlattenBottom((s) => s.feedback)

  // 步驟 2 互動式 3D 旋轉控制器狀態
  const rotateActive = useWizardRotate((s) => s.active)
  const rotateCommitting = useWizardRotate((s) => s.committing)

  // 步驟 1「智慧破洞修補與局部平滑」狀態
  const holePanelOpen = useWizardHoleRepair((s) => s.panelOpen)
  const holeMode = useWizardHoleRepair((s) => s.mode)
  const holeErodeRings = useWizardHoleRepair((s) => s.erodeRings)
  const holeMaxDiaMm = useWizardHoleRepair((s) => s.maxHoleDiameterMm)
  const holeSmoothFill = useWizardHoleRepair((s) => s.smoothFill)
  const holeScanned = useWizardHoleRepair((s) => s.scanned)
  const holeLoops = useWizardHoleRepair((s) => s.holeLoops)
  const holeBrushTool = useWizardHoleRepair((s) => s.brushTool)
  const holeBrushRadiusMm = useWizardHoleRepair((s) => s.brushRadiusMm)
  const holeWandAngleDeg = useWizardHoleRepair((s) => s.wandAngleDeg)
  const holeBrushSelectedCount = useWizardHoleRepair((s) => s.brushSelectedCount)
  const smoothRadiusMm = useWizardHoleRepair((s) => s.smoothRadiusMm)
  const smoothStrength = useWizardHoleRepair((s) => s.smoothStrength)
  const smoothTaubin = useWizardHoleRepair((s) => s.smoothTaubin)
  const smoothUndoCount = useWizardHoleRepair((s) => s.smoothUndoCount)
  const smoothLockedCount = useWizardHoleRepair((s) => s.smoothLockedCount)
  const holeHasSnapshot = useWizardHoleRepair((s) => s.hasSnapshot)
  const holeSnapshotKind = useWizardHoleRepair((s) => s.snapshotKind)
  const holeHasRepairedStl = useWizardHoleRepair((s) => s.hasRepairedStl)
  const setHolePanelOpen = useWizardHoleRepair((s) => s.setPanelOpen)
  const setHoleMode = useWizardHoleRepair((s) => s.setMode)
  const setHoleErodeRings = useWizardHoleRepair((s) => s.setErodeRings)
  const setHoleMaxDiaMm = useWizardHoleRepair((s) => s.setMaxHoleDiameterMm)
  const setHoleSmoothFill = useWizardHoleRepair((s) => s.setSmoothFill)
  const setHoleBrushTool = useWizardHoleRepair((s) => s.setBrushTool)
  const setHoleBrushRadiusMm = useWizardHoleRepair((s) => s.setBrushRadiusMm)
  const setHoleWandAngleDeg = useWizardHoleRepair((s) => s.setWandAngleDeg)
  const setSmoothRadiusMm = useWizardHoleRepair((s) => s.setSmoothRadiusMm)
  const setSmoothStrength = useWizardHoleRepair((s) => s.setSmoothStrength)
  const setSmoothTaubin = useWizardHoleRepair((s) => s.setSmoothTaubin)
  const resetHoleTransient = useWizardHoleRepair((s) => s.resetTransientState)
  const resetHoleAllForNewFile = useWizardHoleRepair((s) => s.resetAllForNewFile)

  const flatSubject = useFlat((s) => s.subject)
  const commandBusy = useCommandActivity((s) => s.running !== null)

  const len = useLength()
  const fieldU = useFieldUnits('length', undefined)

  const hasScan = Boolean(fileName) && triangleCount > 0
  const highPoly = hasScan && triangleCount > HIGH_TRI_THRESHOLD
  const busy =
    storeBusy ||
    working !== null ||
    commandBusy ||
    running !== null ||
    realigningBase ||
    flattenCommitting ||
    rotateCommitting

  // 目前選定軸向的有效上下界（優先取實際 mesh boundingBox，退回 modelCenter ± modelSize）
  const axisRange = useMemo(() => {
    if (!hasScan) return { min: 0, max: 100 }
    const key = sliceAxis.toLowerCase() as 'x' | 'y' | 'z'
    const b = scanBounds?.[key]
    if (b && b.max > b.min + 1e-4) {
      return b
    }
    const idx = sliceAxis === 'X' ? 0 : sliceAxis === 'Y' ? 1 : 2
    const span = Math.max(modelSize, 1)
    return { min: modelCenter[idx] - span, max: modelCenter[idx] + span }
  }, [hasScan, scanBounds, sliceAxis, modelCenter, modelSize])

  // 元件卸載（例如切換至進階後處理）時關閉 2D 剖面細修彈窗，不殘留任何覆蓋層與鍵盤監聽
  useEffect(() => {
    return () => {
      if (useWizardSections.getState().editingSectionId !== null) {
        useWizardSections.getState().closeEditor()
      }
    }
  }, [])

  // 切換新掃描檔時清除舊提示、2D 細修暫存、3D 貼合塊選區與破洞修補暫存
  useEffect(() => {
    resetWizardSections()
    resetPatchSelection()
    getPatchController()?.clearSelection()
    useWizardFlattenBottom.getState().exit()
    useWizardFlattenBottom.getState().clearFeedback()
    if (isInternalScanSwap()) {
      resetHoleTransient()
    } else {
      setNote(null)
      setReduceTarget(DEFAULT_REDUCE_TRIANGLES)
      resetHoleAllForNewFile()
      getHoleRepairController()?.clearHoleOverlay()
      getHoleRepairController()?.clearBrushSelection()
    }
  }, [fileName, resetWizardSections, resetPatchSelection, resetHoleTransient, resetHoleAllForNewFile])

  // 同步「點面放平底面」圖層操作結果至步驟 2 訊息列
  useEffect(() => {
    if (!flattenFeedback) return
    setNote({ step: 2, kind: flattenFeedback.kind, text: flattenFeedback.text })
  }, [flattenFeedback])

  // 模型載入、重新擺正或切換切片軸向後，自動將預設切面位置置於該軸正中央
  useEffect(() => {
    if (!hasScan) return
    setSliceOffsetMm(round3((axisRange.min + axisRange.max) / 2))
  }, [fileName, appliedAlignment, hasScan, sliceAxis, axisRange.min, axisRange.max])

  // 同步清理已刪除剖面的細修資料與勾選狀態
  const sectionIdKey = sections.map((s) => s.id).join(',')
  useEffect(() => {
    const ids = sectionIdKey === '' ? [] : sectionIdKey.split(',').map(Number)
    pruneMissing(ids)
  }, [sectionIdKey, pruneMissing])

  // 目前選定軸向的剖面草稿狀態（供 3D 畫面即時預覽與雙向同步位置）
  const activeDraftRef = AXIS_DRAFT_REF[sliceAxis]
  const activeDraft =
    sectionDraft && !isShadow(sectionDraft) && sectionDraft.ref === activeDraftRef ? sectionDraft : null
  const activeDraftReady = sectionDraftReady(activeDraft)
  const activeDraftChains = activeDraft?.cut ? cutSummary(activeDraft.cut).chains : 0

  // 若使用者在 3D 視口拖曳綠色箭頭或點擊模型表面移動切面，同步更新滑桿與輸入框數值
  useEffect(() => {
    if (activeDraft && Number.isFinite(activeDraft.offset)) {
      setSliceOffsetMm(round3(activeDraft.offset))
    }
  }, [activeDraft?.offset])

  // 檢查外掛指令與工作區是否可用（不直接 import plugins/，遵守外掛邊界）
  const available = listCommands()
  const hasMeshReduce = available.some((c) => c.name === 'mesh.reduce')
  const hasMeshWorkspace = plugins().some((p) => p.workspace?.id === 'mesh')

  /** 關閉步驟 2 點面放平底面模式 */
  const cancelFlattenBottom = () => {
    if (useWizardFlattenBottom.getState().active) {
      useWizardFlattenBottom.getState().exit()
    }
  }

  /** 關閉步驟 2 互動旋轉模式（還原預覽，不改動底層狀態） */
  const cancelInteractiveRotate = () => {
    if (useWizardRotate.getState().active) {
      getRotateController()?.cancelPreview()
      useWizardRotate.getState().exit()
    }
  }

  /** 關閉步驟 1 局部平滑筆刷預覽（卸載預覽網格並還原原網格顯示） */
  const cancelSmoothBrush = () => {
    if (useWizardHoleRepair.getState().mode === 'smooth') {
      getHoleRepairController()?.cancelSmoothSession()
      setHoleMode('auto')
    }
  }

  /** 由步驟 4 快捷入口切換至「進階後處理」並開啟對應工作區分頁（完整保留已載入與已擺正模型狀態） */
  const handleEnterPostProcess = (targetWorkspace: Workspace) => {
    if (pickingBaseFace) onCancelPickBaseFace()
    cancelFlattenBottom()
    cancelInteractiveRotate()
    cancelSmoothBrush()
    setPatchBrushTool('off')
    setHoleBrushTool('off')
    getHoleRepairController()?.clearHoleOverlay()
    usePrefs.getState().setNoviceMode(false)
    useShell.getState().setWorkspace(targetWorkspace)
  }

  // 已勾選且具備幾何資料的剖面清單（供步驟 4 多圖層 DXF 匯出）
  const checkedSections = useMemo(
    () => sections.filter((sec) => !uncheckedIds[sec.id] && Boolean(sec.cut)),
    [sections, uncheckedIds],
  )
  const allChecked = sections.length > 0 && sections.every((sec) => !uncheckedIds[sec.id])
  const canExportMultiDxf = hasScan && !busy && checkedSections.length > 0
  const canExportSingleDxf = hasScan && !busy && (sectionDraftReady(sectionDraft) || sections.length > 0)

  const toggleOpen = () => {
    const next = !open
    setOpen(next)
    writeWizardOpen(next)
  }

  const openAtStep = (step: 1 | 2 | 3 | 4) => {
    pendingStepRef.current = step
    if (!open) {
      setOpen(true)
      writeWizardOpen(true)
    } else {
      stepRefs.current[step]?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      pendingStepRef.current = null
    }
  }

  useEffect(() => {
    if (!open || pendingStepRef.current === null) return
    const target = pendingStepRef.current
    pendingStepRef.current = null
    requestAnimationFrame(() => {
      stepRefs.current[target]?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }, [open])

  useEffect(() => {
    const onJump = (e: Event) => {
      const step = (e as CustomEvent<number>).detail
      if (step === 1 || step === 2 || step === 3 || step === 4) {
        pendingStepRef.current = step
        setOpen((wasOpen) => {
          if (wasOpen) {
            requestAnimationFrame(() => {
              stepRefs.current[step]?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              pendingStepRef.current = null
            })
            return true
          }
          writeWizardOpen(true)
          return true
        })
      }
    }
    window.addEventListener('scantool:wizard-jump', onJump)
    return () => window.removeEventListener('scantool:wizard-jump', onJump)
  }, [])

  /** 執行需要乾淨編輯狀態的指令前，先關閉尚未送出的草稿框 */
  const closeOpenEditors = () => {
    if (pickingBaseFace) onCancelPickBaseFace()
    cancelFlattenBottom()
    cancelInteractiveRotate()
    cancelSmoothBrush()
    setPatchBrushTool('off')
    setHoleBrushTool('off')
    const s = useStore.getState()
    if (s.draft) s.cancelDraft()
    if (s.dimDraft) s.cancelDimension()
    if (s.alignDraft) s.cancelAlignment()
    if (s.scaleDraft) s.cancelScale()
    if (s.sectionDraft) onCancelSection()
    const f = useFlat.getState()
    if (f.draft) f.cancelDraft()
    if (f.dimDraft) f.cancelDimDraft()
    if (f.tool.kind === 'calibrate') f.cancelCalibration()
    else if (f.tool.kind === 'datum') f.cancelDatum()
    else if (f.tool.kind === 'count') f.cancelCount()
    else if (f.tool.kind === 'note') f.cancelNote()
  }

  /** 確保不重名的剖面顯示名稱 */
  const uniqueSectionName = (base: string): string => {
    const existing = new Set(useStore.getState().sections.map((s) => s.name))
    if (!existing.has(base)) return base
    let n = 2
    while (existing.has(`${base} (${n})`)) n++
    return `${base} (${n})`
  }

  /** 步驟 1：依選定情境檔位或滑桿目標面數執行保留銳邊降面並套用至全工作區 */
  const handleOneClickReduce = async (targetTriangles = reduceTarget) => {
    if (!hasScan || busy) return
    if (triangleCount <= targetTriangles) {
      setNote({
        step: 1,
        kind: 'ok',
        text: `目前模型為 ${triangleCount.toLocaleString('en-US')} 面，已低於目標 ${targetTriangles.toLocaleString('en-US')} 面，無需降面。`,
      })
      return
    }
    setNote(null)
    setRunning('reduce')
    try {
      closeOpenEditors()
      await runCommand('mesh.reduce', { maxTriangles: targetTriangles })
      await runCommand('mesh.apply_reduced', {})
      await runCommand('mesh.use_edited', {})
      const after = useStore.getState().triangleCount
      setNote({
        step: 1,
        kind: 'ok',
        text: `降面完成，目前為 ${after.toLocaleString('en-US')} 面（已套用至全工作區）。`,
      })
    } catch (e) {
      setNote({ step: 1, kind: 'err', text: `降面失敗：${errText(e)}` })
    } finally {
      setRunning(null)
    }
  }

  /** 同步讀取步驟 1 破洞修補數值輸入框尚未 blur 的最新數值 */
  const flushHoleMaxDiaInput = () => {
    if (holeMaxDiaInputRef.current) {
      const typed = typedFigure(holeMaxDiaInputRef.current)
      if (typed !== null) setHoleMaxDiaMm(Math.max(1, round3(fieldU.read(typed))))
    }
  }

  /** 步驟 1（智慧破洞修補）：展開／收合折疊區塊 */
  const handleToggleHolePanel = () => {
    const next = !holePanelOpen
    if (!next) {
      getHoleRepairController()?.cancelSmoothSession()
      getHoleRepairController()?.clearHoleOverlay()
    }
    setHolePanelOpen(next)
  }

  /** 步驟 1（智慧破洞修補）：切換模式 A（自動啃邊補洞）、模式 B（筆刷抹除重鋪）或模式 C（局部平滑筆刷） */
  const handleSelectHoleMode = (nextMode: HoleRepairMode) => {
    if (nextMode === holeMode) return
    setNote(null)
    if (holeMode === 'smooth' && nextMode !== 'smooth') {
      getHoleRepairController()?.cancelSmoothSession()
    }
    if (nextMode === 'smooth') {
      if (pickingBaseFace) onCancelPickBaseFace()
      cancelFlattenBottom()
      cancelInteractiveRotate()
      setPatchBrushTool('off')
      const s = useStore.getState()
      if (s.sectionDraft) onCancelSection()
      useShell.getState().setWorkspace('elements')
    }
    setHoleMode(nextMode)
  }

  /** 步驟 1（模式 C 局部平滑筆刷）：復原上一筆平滑筆劃 */
  const handleUndoSmoothStroke = () => {
    if (busy) return
    setNote(null)
    const ok = getHoleRepairController()?.undoSmoothStroke()
    if (!ok) {
      setNote({ step: 1, kind: 'err', text: '沒有可復原的平滑筆劃。' })
    }
  }

  /** 步驟 1（模式 C 局部平滑筆刷）：取消放棄平滑預覽並還原原網格顯示 */
  const handleCancelSmoothBrush = () => {
    if (busy) return
    setNote(null)
    getHoleRepairController()?.cancelSmoothSession()
    setHoleMode('auto')
    setNote({ step: 1, kind: 'ok', text: '已取消本次局部平滑預覽並還原原始網格顯示。' })
  }

  /** 步驟 1（模式 C 局部平滑筆刷）：將平滑後的預覽網格轉為 Binary STL 寫回主場景並保留快照 */
  const handleApplySmoothResult = async () => {
    if (!hasScan || busy) return
    const ctrl = getHoleRepairController()
    if (!ctrl) {
      setNote({ step: 1, kind: 'err', text: '3D 視口圖層尚未就緒，請稍候再試。' })
      return
    }
    setNote(null)
    setRunning('repair')
    try {
      const origName = fileName ?? 'scan.stl'
      await new Promise<void>((resolve) => setTimeout(resolve, 16))
      const out = ctrl.applySmoothResult(exportStem(), origName)
      setBeforeRepairSnapshot(out.snapshot, 'smooth')
      setLastRepairedStl({ fileName: out.file.name, stlBytes: out.stlBytes })

      beginInternalScanSwap()
      try {
        await onReplaceScan(out.file)
      } finally {
        endInternalScanSwap()
      }
      setHoleMode('auto')
      setNote({
        step: 1,
        kind: 'ok',
        text: `已套用局部平滑結果（共 ${out.strokeCount} 筆平滑，${out.triangleCount.toLocaleString('en-US')} 面），可隨時點擊「還原平滑前模型」回復。`,
      })
    } catch (e) {
      setNote({ step: 1, kind: 'err', text: `套用平滑結果失敗：${errText(e)}` })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 1（模式 A）：掃描破洞並於 3D 畫布繪製橘紅色線框覆蓋層 */
  const handleScanHoles = () => {
    if (!hasScan || busy) return
    setNote(null)
    const ctrl = getHoleRepairController()
    if (!ctrl) {
      setNote({ step: 1, kind: 'err', text: '3D 視口圖層尚未就緒，請稍候再試。' })
      return
    }
    try {
      const res = ctrl.scanHoles()
      if (res.total === 0) {
        setNote({ step: 1, kind: 'ok', text: '未偵測到開放破洞，目前模型邊界已完全封閉。' })
      } else {
        const fillable = res.loops.filter((lp) => lp.diameterMm <= holeMaxDiaMm).length
        setNote({
          step: 1,
          kind: 'ok',
          text: `偵測到 ${res.total} 個開放破洞（符合最大補洞尺寸：${fillable} 個），已於 3D 畫面以橘紅色線框標示。`,
        })
      }
    } catch (e) {
      setNote({ step: 1, kind: 'err', text: `破洞掃描失敗：${errText(e)}` })
    }
  }

  /** 步驟 1（模式 B）：切換 3D 抹除筆刷（塗抹／橡皮擦） */
  const handleToggleHoleBrush = (target: Exclude<HoleBrushTool, 'off'>) => {
    if (!hasScan || busy) return
    setNote(null)
    if (holeBrushTool === target) {
      setHoleBrushTool('off')
      return
    }
    if (pickingBaseFace) onCancelPickBaseFace()
    cancelFlattenBottom()
    cancelInteractiveRotate()
    setPatchBrushTool('off')
    const s = useStore.getState()
    if (s.sectionDraft) onCancelSection()
    useShell.getState().setWorkspace('elements')
    setHoleBrushTool(target)
  }

  /** 步驟 1（模式 B）：清除抹除筆刷選區 */
  const handleClearHoleBrush = () => {
    setNote(null)
    getHoleRepairController()?.clearBrushSelection()
  }

  /** 步驟 1（模式 A / B 共用）：套用修補結果至 3D 場景並保存修補前快照 */
  const applyRepairOutput = async (
    kind: 'auto' | 'brush',
    runFn: () => ReturnType<NonNullable<ReturnType<typeof getHoleRepairController>>['runAutoRepair']>,
  ) => {
    if (!hasScan || busy) return
    setNote(null)
    flushHoleMaxDiaInput()
    setRunning('repair')
    try {
      closeOpenEditors()
      // 讓 UI 先繪製進度狀態再執行同步幾何修補
      await new Promise<void>((resolve) => setTimeout(resolve, 16))
      const out = runFn()
      if (out.filledLoops === 0 && out.removedTriangles === 0) {
        setNote({
          step: 1,
          kind: 'ok',
          text:
            kind === 'auto'
              ? out.skippedLargeLoops > 0
                ? `目前 ${out.skippedLargeLoops} 個開放口皆超過最大補洞尺寸設定，未自動封死。`
                : '模型無需修補的開放破洞。'
              : '未產生可重鋪的開放破洞邊界，請擴大筆刷塗抹範圍。',
        })
        return
      }

      if (getBeforeRepairSnapshot() === null) {
        setBeforeRepairSnapshot(out.snapshot)
      }
      setLastRepairedStl({ fileName: out.file.name, stlBytes: out.stlBytes })

      beginInternalScanSwap()
      try {
        await onReplaceScan(out.file)
      } finally {
        endInternalScanSwap()
      }

      const skippedNote =
        out.skippedLargeLoops > 0
          ? `；已保留 ${out.skippedLargeLoops} 個大開口不封死`
          : ''
      setNote({
        step: 1,
        kind: 'ok',
        text: `${kind === 'auto' ? '自動啃邊補洞' : '筆刷抹除重鋪'}完成：修補 ${out.filledLoops} 處（清除 ${out.removedTriangles.toLocaleString('en-US')} 面、重鋪 ${out.addedTriangles.toLocaleString('en-US')} 面，現共 ${out.triangleCount.toLocaleString('en-US')} 面${skippedNote}）。`,
      })
    } catch (e) {
      setNote({
        step: 1,
        kind: 'err',
        text: `${kind === 'auto' ? '自動啃邊補洞' : '筆刷抹除重鋪'}失敗：${errText(e)}`,
      })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 1（模式 A）：一鍵啃邊並補洞 */
  const handleAutoHoleRepair = () => {
    const ctrl = getHoleRepairController()
    if (!ctrl) {
      setNote({ step: 1, kind: 'err', text: '3D 視口圖層尚未就緒，請稍候再試。' })
      return
    }
    const origName = fileName ?? 'scan.stl'
    void applyRepairOutput('auto', () => ctrl.runAutoRepair(exportStem(), origName))
  }

  /** 步驟 1（模式 B）：抹除並平滑重鋪 */
  const handleBrushHoleRepair = () => {
    const ctrl = getHoleRepairController()
    if (!ctrl) {
      setNote({ step: 1, kind: 'err', text: '3D 視口圖層尚未就緒，請稍候再試。' })
      return
    }
    const origName = fileName ?? 'scan.stl'
    void applyRepairOutput('brush', () => ctrl.runBrushRepair(exportStem(), origName))
  }

  /** 步驟 1：還原修補前原始模型快照 */
  const handleRestoreBeforeRepair = async () => {
    if (busy) return
    const snap = getBeforeRepairSnapshot()
    if (!snap) return
    setNote(null)
    setRunning('restore')
    try {
      closeOpenEditors()
      const file = new File([snap.stlBytes.slice().buffer], snap.fileName, {
        type: 'application/octet-stream',
      })
      beginInternalScanSwap()
      try {
        await onReplaceScan(file)
      } finally {
        endInternalScanSwap()
      }
      setBeforeRepairSnapshot(null)
      setLastRepairedStl(null)
      setNote({
        step: 1,
        kind: 'ok',
        text: `已還原修補前模型（${snap.fileName}）。`,
      })
    } catch (e) {
      setNote({ step: 1, kind: 'err', text: `還原失敗：${errText(e)}` })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 1：直接匯出修補後 Binary STL */
  const handleExportRepairedStl = () => {
    const rep = getLastRepairedStl()
    if (!rep) return
    setNote(null)
    saveBuilt({
      name: rep.fileName,
      mimeType: 'application/octet-stream',
      bytes: rep.stlBytes,
      status: `已匯出修補後 STL：${rep.fileName}。`,
    })
    setNote({
      step: 1,
      kind: 'ok',
      text: `已匯出修補後 STL：${rep.fileName}。`,
    })
  }

  /** 步驟 2：一鍵自動擺正零件（呼叫現有 align.auto） */
  const handleAutoAlign = async () => {
    if (!hasScan || busy) return
    setNote(null)
    setRunning('align')
    try {
      closeOpenEditors()
      await runCommand('align.auto', {})
      setNote({ step: 2, kind: 'ok', text: '已完成自動擺正。若底面不夠平，可點擊下方按鈕手動點選底面。' })
    } catch (e) {
      setNote({ step: 2, kind: 'err', text: `自動擺正失敗：${errText(e)}` })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 2：切換「點面放平底面（貼平 Z=0）」選面模式 */
  const handleToggleFlattenBottom = () => {
    if (!hasScan || busy) return
    setNote(null)
    if (flattenActive) {
      cancelFlattenBottom()
      return
    }
    closeOpenEditors()
    useShell.getState().setWorkspace('elements')
    useWizardFlattenBottom.getState().enter()
  }

  /** 步驟 2：原點快速歸位（底面中心 / 包圍盒中心 / 最小角歸零），統一透過原版 onApplyManual 寫入 */
  const handleAlignOrigin = async (preset: OriginPreset) => {
    if (!hasScan || busy) return
    setNote(null)
    if (!scanBounds) {
      setNote({ step: 2, kind: 'err', text: '模型包圍盒尚未就緒，請稍候再試。' })
      return
    }
    const cx = (scanBounds.x.min + scanBounds.x.max) / 2
    const cy = (scanBounds.y.min + scanBounds.y.max) / 2
    const cz = (scanBounds.z.min + scanBounds.z.max) / 2

    let tx = 0
    let ty = 0
    let tz = 0
    let label = ''
    if (preset === 'bottom-center') {
      tx = -cx
      ty = -cy
      tz = -scanBounds.z.min
      label = '底面中心'
    } else if (preset === 'bbox-center') {
      tx = -cx
      ty = -cy
      tz = -cz
      label = '包圍盒中心'
    } else {
      tx = -scanBounds.x.min
      ty = -scanBounds.y.min
      tz = -scanBounds.z.min
      label = '最小角歸零'
    }

    if (Math.hypot(tx, ty, tz) < 1e-4) {
      setNote({ step: 2, kind: 'ok', text: `模型目前已經對齊「${label}」原點位置。` })
      return
    }

    setRunning('origin')
    try {
      closeOpenEditors()
      await onApplyManual(manualRigid([tx, ty, tz], [0, 0, 0]))
      setNote({
        step: 2,
        kind: 'ok',
        text: `已將座標原點歸位至「${label}」（支援 Ctrl+Z 復原）。`,
      })
    } catch (e) {
      setNote({ step: 2, kind: 'err', text: `原點歸位失敗：${errText(e)}` })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 2：切換互動式 3D 旋轉微調（Shapr3D 圓環） */
  const handleToggleInteractiveRotate = () => {
    if (!hasScan || busy) return
    setNote(null)
    if (rotateActive) {
      cancelInteractiveRotate()
      return
    }
    closeOpenEditors()
    useShell.getState().setWorkspace('elements')
    useWizardRotate.getState().enter()
  }

  /** 步驟 2：套用姿態翻轉或精細角度旋轉（直接呼叫原版手動旋轉入口，同步 3D／Worker／Undo） */
  const handleApplyRotation = async (axis: SectionAxis, deg: number) => {
    if (!hasScan || busy || !Number.isFinite(deg) || Math.abs(deg) < 1e-6) return
    setNote(null)
    setRunning('rotate')
    try {
      closeOpenEditors()
      const rx = axis === 'X' ? deg : 0
      const ry = axis === 'Y' ? deg : 0
      const rz = axis === 'Z' ? deg : 0
      await onApplyManual(manualRigid([0, 0, 0], [rx, ry, rz]))
      const sign = deg > 0 ? '+' : ''
      setNote({
        step: 2,
        kind: 'ok',
        text: `已繞 ${axis} 軸旋轉 ${sign}${Number(deg.toFixed(1))}°（支援 Ctrl+Z 復原）。`,
      })
    } catch (e) {
      setNote({ step: 2, kind: 'err', text: `旋轉失敗：${errText(e)}` })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 3：切換切片軸向（同步更新 3D 預覽切面至該軸中央） */
  const handleSelectSliceAxis = (nextAxis: SectionAxis) => {
    if (nextAxis === sliceAxis) return
    setSliceAxis(nextAxis)
    if (!hasScan) return
    const key = nextAxis.toLowerCase() as 'x' | 'y' | 'z'
    const b = scanBounds?.[key]
    const idx = nextAxis === 'X' ? 0 : nextAxis === 'Y' ? 1 : 2
    const span = Math.max(modelSize, 1)
    const mid =
      b && b.max > b.min + 1e-4 ? round3((b.min + b.max) / 2) : round3(modelCenter[idx] + span * 0)
    setSliceOffsetMm(mid)
    const s = useStore.getState()
    if (s.sectionDraft && !isShadow(s.sectionDraft)) {
      s.setSectionDraftRef(AXIS_DRAFT_REF[nextAxis])
      s.setSectionDraftOffset(mid)
    }
  }

  /** 步驟 3A：建立 Shadow section（最大外輪廓／陰影輪廓，依目前選定軸向投影） */
  const handleCreateShadow = async () => {
    if (!hasScan || busy) return
    setNote(null)
    setRunning('shadow')
    try {
      let currentPlay = playMm
      if (playInputRef.current) {
        const typed = typedFigure(playInputRef.current)
        if (typed !== null) {
          currentPlay = fieldU.read(typed)
          setPlayMm(currentPlay)
        }
      }
      closeOpenEditors()
      const baseName = sliceAxis === 'Z' ? '最大外輪廓' : `最大外輪廓 (${sliceAxis}軸)`
      const name = uniqueSectionName(baseName)
      const res = (await runCommand('section.cut', {
        across: AXIS_ACROSS[sliceAxis],
        kind: 'shadow',
        play: currentPlay,
        name,
      })) as { section?: { name?: string } } | undefined
      const label = res?.section?.name ?? name
      setNote({
        step: 3,
        kind: 'ok',
        text: `已加入 ${label}（${sliceAxis} 軸投影，預留間隙 ${len.fmt(currentPlay, 2)}）。`,
      })
    } catch (e) {
      setNote({ step: 3, kind: 'err', text: `建立外輪廓失敗：${errText(e)}` })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 3B：調整切片滑桿或數值時，即時在 3D 視口預覽切面位置 */
  const previewSliceAt = (offsetMm: number) => {
    if (!hasScan || busy) return
    const nextOff = round3(offsetMm)
    setSliceOffsetMm(nextOff)
    if (pickingBaseFace) onCancelPickBaseFace()
    cancelFlattenBottom()
    cancelInteractiveRotate()
    const s = useStore.getState()
    const cur = s.sectionDraft
    const targetRef = AXIS_DRAFT_REF[sliceAxis]
    if (cur && !isShadow(cur) && cur.ref === targetRef) {
      setSectionDraftOffset(nextOff)
      return
    }
    if (s.draft) s.cancelDraft()
    if (s.dimDraft) s.cancelDimension()
    if (s.alignDraft) s.cancelAlignment()
    if (s.scaleDraft) s.cancelScale()
    useShell.getState().setWorkspace('elements')
    s.startSection()
    s.setSectionDraftKind('cut')
    s.setSectionDraftRef(targetRef)
    s.setSectionDraftOffset(nextOff)
  }

  /** 步驟 3B：新增目前軸向與位置的剖面至下方多剖面管理清單 */
  const handleAddAxisSection = async () => {
    if (!hasScan || busy) return
    setNote(null)
    setRunning('addSlice')
    try {
      let targetOffset = sliceOffsetMm
      if (sliceOffsetInputRef.current) {
        const typed = typedFigure(sliceOffsetInputRef.current)
        if (typed !== null) {
          targetOffset = round3(fieldU.read(typed))
          setSliceOffsetMm(targetOffset)
        }
      }
      const secName = uniqueSectionName(`${sliceAxis} = ${len.fmt(targetOffset, 1)}`)
      const curDraft = useStore.getState().sectionDraft
      const targetRef = AXIS_DRAFT_REF[sliceAxis]

      // 若 3D 預覽切面已在目標軸向與位置且切割完成，直接改名並確認寫入清單，零重複計算
      if (
        curDraft &&
        !isShadow(curDraft) &&
        curDraft.ref === targetRef &&
        sectionDraftReady(curDraft) &&
        Math.abs(curDraft.offset - targetOffset) < 1e-3
      ) {
        useStore.getState().setSectionDraftName(secName)
        onConfirmSection()
        setNote({
          step: 3,
          kind: 'ok',
          text: `已新增剖面 ${secName}，可繼續調整位置或切換軸向堆疊下一層。`,
        })
        return
      }

      closeOpenEditors()
      await runCommand('section.cut', {
        across: AXIS_ACROSS[sliceAxis],
        offset: targetOffset,
        kind: 'cut',
        name: secName,
      })
      setNote({
        step: 3,
        kind: 'ok',
        text: `已新增剖面 ${secName}，可繼續調整位置或切換軸向堆疊下一層。`,
      })
    } catch (e) {
      setNote({ step: 3, kind: 'err', text: `新增 ${sliceAxis} 軸剖面失敗：${errText(e)}` })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 3：切換「2D 剖面切片」與「3D 局部貼合塊」模式 */
  const handleSelectStep3Mode = (nextMode: Step3Mode) => {
    if (nextMode === step3Mode) return
    setNote(null)
    if (nextMode === 'patch') {
      if (pickingBaseFace) onCancelPickBaseFace()
      cancelFlattenBottom()
      cancelInteractiveRotate()
      if (useStore.getState().sectionDraft) onCancelSection()
      useShell.getState().setWorkspace('elements')
    }
    setStep3Mode(nextMode)
  }

  /** 步驟 3（模組 3）：切換「球形筆刷」／「魔棒選面」／「橡皮擦」（重複點擊同一按鈕可暫停工具） */
  const handleTogglePatchBrush = (target: Exclude<PatchBrushTool, 'off'>) => {
    if (!hasScan || busy) return
    setNote(null)
    if (patchBrushTool === target) {
      setPatchBrushTool('off')
      return
    }
    if (pickingBaseFace) onCancelPickBaseFace()
    cancelFlattenBottom()
    cancelInteractiveRotate()
    cancelSmoothBrush()
    setHoleBrushTool('off')
    const s = useStore.getState()
    if (s.sectionDraft) onCancelSection()
    useShell.getState().setWorkspace('elements')
    setPatchBrushTool(target)
  }

  /** 同步讀取貼合塊數值輸入框尚未 blur 的最新數值 */
  const flushPatchNumericInputs = () => {
    if (patchClearanceInputRef.current) {
      const typed = typedFigure(patchClearanceInputRef.current)
      if (typed !== null) setPatchClearanceMm(round3(fieldU.read(typed)))
    }
    if (patchThicknessInputRef.current) {
      const typed = typedFigure(patchThicknessInputRef.current)
      if (typed !== null) setPatchThicknessMm(Math.max(0.2, round3(fieldU.read(typed))))
    }
  }

  /** 步驟 3（模組 3）：清除已塗抹選區與實體預覽 */
  const handleClearPatchSelection = () => {
    setNote(null)
    getPatchController()?.clearSelection()
  }

  /** 步驟 3（模組 3）：預覽水密貼合實體 */
  const handlePreviewPatch = () => {
    if (!hasScan || busy) return
    setNote(null)
    flushPatchNumericInputs()
    const ctrl = getPatchController()
    if (!ctrl) {
      setNote({ step: 3, kind: 'err', text: '3D 視口圖層尚未就緒，請稍候再試。' })
      return
    }
    try {
      const res = ctrl.previewSolid()
      setNote({
        step: 3,
        kind: 'ok',
        text: `已生成貼合實體預覽：共 ${res.totalTriangles.toLocaleString('en-US')} 面（頂面 ${res.topTriangles.toLocaleString('en-US')} / 底面 ${res.bottomTriangles.toLocaleString('en-US')} / 側壁 ${res.sideTriangles.toLocaleString('en-US')}），${res.watertight ? '100% 封閉水密' : '請擴大選區後重試'}。`,
      })
    } catch (e) {
      setNote({ step: 3, kind: 'err', text: `預覽生成失敗：${errText(e)}` })
    }
  }

  /** 步驟 3（模組 3）：匯出同座標系水密貼合塊 Binary STL */
  const handleExportPatchStl = () => {
    if (!hasScan || busy) return
    setNote(null)
    flushPatchNumericInputs()
    const ctrl = getPatchController()
    if (!ctrl) {
      setNote({ step: 3, kind: 'err', text: '3D 視口圖層尚未就緒，請稍候再試。' })
      return
    }
    try {
      const built = ctrl.exportStl(exportStem())
      saveBuilt(built)
      setNote({
        step: 3,
        kind: 'ok',
        text: `已匯出 ${built.name}（與步驟 2 擺正座標系 1:1 一致，適用切片軟體負零件或 Blender）。`,
      })
    } catch (e) {
      setNote({ step: 3, kind: 'err', text: `匯出貼合塊 STL 失敗：${errText(e)}` })
    }
  }

  /** 步驟 3（模組 3）：匯出 Shapr3D 專用 NURBS 貼合曲面 IGES（Entity 128） */
  const handleExportPatchIges = () => {
    if (!hasScan || busy) return
    setNote(null)
    flushPatchNumericInputs()
    const ctrl = getPatchController()
    if (!ctrl) {
      setNote({ step: 3, kind: 'err', text: '3D 視口圖層尚未就緒，請稍候再試。' })
      return
    }
    try {
      const built = ctrl.exportNurbsIges(exportStem())
      saveBuilt(built)
      setNote({
        step: 3,
        kind: 'ok',
        text: `已匯出 ${built.name}（${patchSurfaceResolution} × ${patchSurfaceResolution} 雙三次 NURBS 曲面，匯入 Shapr3D 後可直接以「分割主體」削出貼合面）。`,
      })
    } catch (e) {
      setNote({ step: 3, kind: 'err', text: `匯出 NURBS 曲面 IGES 失敗：${errText(e)}` })
    }
  }

  /** 步驟 4：匯出單一多圖層 1:1 DXF（合併清單中所有已勾選與細修之剖面，支援 X/Y/Z 三軸圖層命名） */
  const handleExportMultiLayerDxf = () => {
    if (!canExportMultiDxf) return
    setNote(null)
    try {
      const layers: DxfLayerInput[] = []
      for (const sec of checkedSections) {
        const data = resolveSection2D(sec, editedById)
        if (data.entities.length === 0) continue
        const info = sectionAxisInfo(sec)
        const offset = isShadow(sec) ? 0 : info.offset
        layers.push({
          layerName: buildDxfLayerName(sec),
          entities: data.entities,
          axis: info.axis,
          offset,
          z: info.axis === 'Z' ? offset : 0,
        })
      }
      if (layers.length === 0) {
        setNote({ step: 4, kind: 'err', text: '已勾選的剖面目前皆無有效線段，請先確認或重新擷取剖面。' })
        return
      }
      const result = buildMultiLayerDxf(layers)
      const fileNameOut = `${exportStem()}-multilayer.dxf`
      saveBuilt({
        name: fileNameOut,
        mimeType: 'application/dxf',
        bytes: textBytes(result.dxf),
        status: `已匯出多圖層 DXF：${fileNameOut}（${result.layerCount} 個圖層、${result.entityCount} 個圖元）。`,
      })
      setNote({
        step: 4,
        kind: 'ok',
        text: `已匯出 ${fileNameOut}（${result.layerCount} 圖層：${result.layerNames.join('、')}）。`,
      })
    } catch (e) {
      setNote({ step: 4, kind: 'err', text: `多圖層 DXF 匯出失敗：${errText(e)}` })
    }
  }

  /** 步驟 4：匯出 3D 空間剖面 IGES（.igs，支援 X/Y/Z 三軸真實空間定位與 Entity 124 圓弧變換，適用 Shapr3D） */
  const handleExportMultiLayerIges = () => {
    if (!canExportMultiDxf) return
    setNote(null)
    try {
      const layers: IgesLayerInput[] = []
      for (const sec of checkedSections) {
        const data = resolveSection2D(sec, editedById)
        if (data.entities.length === 0) continue
        const info = sectionAxisInfo(sec)
        const offset = isShadow(sec) ? 0 : info.offset
        layers.push({
          layerName: buildDxfLayerName(sec),
          entities: data.entities,
          axis: info.axis,
          offset,
          z: info.axis === 'Z' ? offset : 0,
        })
      }
      if (layers.length === 0) {
        setNote({ step: 4, kind: 'err', text: '已勾選的剖面目前皆無有效線段，請先確認或重新擷取剖面。' })
        return
      }
      const fileNameOut = `${exportStem()}-3d-sections.igs`
      const result = buildMultiLayerIges(layers, fileNameOut)
      saveBuilt({
        name: fileNameOut,
        mimeType: 'model/iges',
        bytes: textBytes(result.iges),
        status: `已匯出 3D 空間剖面 IGES：${fileNameOut}（${result.layerCount} 層、${result.entityCount} 個圖元）。`,
      })
      setNote({
        step: 4,
        kind: 'ok',
        text: `已匯出 ${fileNameOut}（${result.layerCount} 層 3D 線框，共 ${result.entityCount} 個圖元）。`,
      })
    } catch (e) {
      setNote({ step: 4, kind: 'err', text: `3D IGES 匯出失敗：${errText(e)}` })
    }
  }

  /** 保留單一作用中剖面的原版 DXF 匯出 */
  const handleExportSingleDxfClick = () => {
    if (!hasScan || busy) return
    setNote(null)
    const curDraft = useStore.getState().sectionDraft
    if (curDraft && sectionDraftReady(curDraft)) {
      onConfirmSection()
    }
    const s = useStore.getState()
    const f = useFlat.getState()
    if (f.subject.kind !== 'section' && s.sections.length > 0) {
      f.setSubject({ kind: 'section', id: s.sections[s.sections.length - 1].id })
    }
    if (useFlat.getState().subject.kind !== 'section') {
      setNote({ step: 4, kind: 'err', text: '尚未建立任何 2D 輪廓，請先完成步驟 3。' })
      return
    }
    onExportDxf()
  }

  // 正在 2D 細修畫布中編輯的剖面資料
  const editingSection = useMemo(
    () => (editingSectionId !== null ? sections.find((s) => s.id === editingSectionId) ?? null : null),
    [editingSectionId, sections],
  )
  const editingInitialData = useMemo<Section2DData | null>(
    () => (editingSection ? resolveSection2D(editingSection, editedById) : null),
    [editingSection, editedById],
  )

  // 收合狀態：左上角極簡垂直懸浮圓角圖示膠囊列（寬 44px，列出 1～4 步驟按鈕，點擊任一步驟即展開卡片）
  if (!open) {
    const railSteps: {
      num: 1 | 2 | 3 | 4
      title: string
      done: boolean
      warn?: boolean
      icon: ReactNode
    }[] = [
      {
        num: 1,
        title: '步驟 1：匯入與自動瘦身',
        done: hasScan && !highPoly,
        warn: highPoly,
        icon: (
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 2.5L13.5 5.5L8 8.5L2.5 5.5L8 2.5Z" />
            <path d="M2.5 5.5V10.5L8 13.5L13.5 10.5V5.5" />
            <path d="M8 8.5V13.5" />
          </svg>
        ),
      },
      {
        num: 2,
        title: '步驟 2：一鍵擺正與姿態微調',
        done: Boolean(appliedAlignment),
        icon: (
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 2.5V13.5M2.5 8H13.5" />
            <circle cx="8" cy="8" r="2.2" />
          </svg>
        ),
      },
      {
        num: 3,
        title: '步驟 3：多軸剖面切片與 3D 貼合曲面',
        done: sections.length > 0 || patchSelectedCount > 0,
        icon: (
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2.5 5.5L8 3L13.5 5.5L8 8L2.5 5.5Z" />
            <path d="M2.5 8.5L8 11L13.5 8.5" />
            <path d="M2.5 11.5L8 14L13.5 11.5" />
          </svg>
        ),
      },
      {
        num: 4,
        title: '步驟 4：打包匯出（STL / DXF / IGES）',
        done: checkedSections.length > 0,
        icon: (
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 2.5V10.5M5 7.5L8 10.5L11 7.5" />
            <path d="M3 12.5H13" />
          </svg>
        ),
      },
    ]
    return (
      <aside className="wizard-rail" data-test="novice-wizard-rail" aria-label="前處理精靈（已收合）">
        {railSteps.map((st) => (
          <button
            key={st.num}
            type="button"
            className={`wizard-rail-step${st.done ? ' done' : ''}${st.warn ? ' warn' : ''}`}
            data-test={st.num === 1 ? 'wizard-expand' : `wizard-rail-step-${st.num}`}
            onClick={() => openAtStep(st.num)}
            title={`${st.title}（點擊展開）`}
            aria-label={`${st.title}（點擊展開）`}
          >
            {st.icon}
            <span className="wizard-rail-num">{st.num}</span>
          </button>
        ))}
      </aside>
    )
  }

  const shownPlay = fieldU.text(round3(playMm))
  const shownSliceOffset = fieldU.text(round3(sliceOffsetMm))
  const shownPatchClearance = fieldU.text(round3(patchClearanceMm))
  const shownPatchThickness = fieldU.text(round3(patchThicknessMm))
  const shownHoleMaxDia = fieldU.text(round3(holeMaxDiaMm))
  const holeFillableCount = holeLoops.filter((lp) => lp.diameterMm <= holeMaxDiaMm).length
  const patchRadiusMax = Math.max(50, Math.ceil(modelSize * 0.6))
  const sliderVal = clamp(sliceOffsetMm, axisRange.min, axisRange.max)
  const sliderStep = Math.max(0.05, round3((axisRange.max - axisRange.min) / 400))
  const reduceSliderMax = Math.max(
    400_000,
    Math.ceil(Math.min(Math.max(triangleCount, 400_000), 1_000_000) / 10_000) * 10_000,
  )
  const reduceBelowCurrent = hasScan && triangleCount <= reduceTarget
  const matchedOrigin: OriginPreset | null = (() => {
    if (!hasScan || !scanBounds) return null
    const tol = 0.05
    const cx = (scanBounds.x.min + scanBounds.x.max) / 2
    const cy = (scanBounds.y.min + scanBounds.y.max) / 2
    const cz = (scanBounds.z.min + scanBounds.z.max) / 2
    if (Math.abs(cx) < tol && Math.abs(cy) < tol && Math.abs(scanBounds.z.min) < tol) {
      return 'bottom-center'
    }
    if (Math.abs(cx) < tol && Math.abs(cy) < tol && Math.abs(cz) < tol) {
      return 'bbox-center'
    }
    if (
      Math.abs(scanBounds.x.min) < tol &&
      Math.abs(scanBounds.y.min) < tol &&
      Math.abs(scanBounds.z.min) < tol
    ) {
      return 'min-corner'
    }
    return null
  })()

  return (
    <>
      <aside className="wizard" data-test="novice-wizard" aria-label="前處理精靈">
        <div className="wizard-head">
          <div className="wizard-title">
            <b>前處理精靈</b>
            <span>四步引導流程</span>
          </div>
          <button
            type="button"
            className="wizard-collapse"
            data-test="wizard-collapse"
            onClick={toggleOpen}
            title="收合前處理精靈面板"
          >
            收合
          </button>
        </div>

        <div className="wizard-body">
          {/* ================= 步驟 1：匯入與自動瘦身 ================= */}
          <section
            ref={(el) => { stepRefs.current[1] = el }}
            className={hasScan && !highPoly ? 'wstep done' : 'wstep'}
            data-test="wizard-step-1"
          >
            <div className="wstep-head">
              <span className="wstep-num">1</span>
              <span className="wstep-name">匯入與自動瘦身</span>
              {hasScan && !highPoly && <span className="wstep-tag ok">已就緒</span>}
              {highPoly && <span className="wstep-tag warn">建議瘦身</span>}
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept={SCAN_ACCEPT}
              hidden
              data-test="wizard-file-input"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) onOpenScan(f)
              }}
            />

            <div className="wizard-stat">
              <span className="wizard-stat-label">目前模型面數</span>
              <b className={highPoly ? 'warn' : undefined} data-test="wizard-tri-count">
                {hasScan ? `${triangleCount.toLocaleString('en-US')} 面` : '尚未載入'}
              </b>
            </div>

            {!hasScan && (
              <button
                type="button"
                className="primary block"
                data-test="wizard-import-scan"
                disabled={busy}
                title="開啟本機 3D 掃描模型（支援 STL、PLY、OBJ、3MF、GLB、STEP）"
                onClick={() => fileInputRef.current?.click()}
              >
                匯入掃描檔案
              </button>
            )}

            {highPoly && (
              <div className="wizard-alert" data-test="wizard-high-poly-alert">
                <p>
                  面數超過 300,000 面，容易造成操作與剖面計算延遲。建議先選擇下方情境檔位執行瘦身以保留特徵並加速處理。
                </p>
              </div>
            )}

            {hasScan && (
              <div className="wizard-reduce-box" data-test="wizard-reduce-box">
                <div className="wizard-reduce-presets" role="group" aria-label="情境降面檔位">
                  {REDUCE_PRESETS.map((preset) => {
                    const below = triangleCount <= preset.target
                    const active = reduceTarget === preset.target
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={`wizard-preset-pill${active ? ' active' : ''}${below ? ' below' : ''}`}
                        data-test={`wizard-reduce-preset-${preset.id}`}
                        disabled={busy || below}
                        title={below ? `${preset.tooltip}（目前已低於此面數）` : preset.tooltip}
                        onClick={() => setReduceTarget(preset.target)}
                      >
                        <span className="wizard-preset-name">{preset.label}</span>
                        <span className="wizard-preset-sub">{preset.sub}</span>
                      </button>
                    )
                  })}
                </div>

                <div className="wizard-patch-slider-row">
                  <div className="wizard-patch-slider-head">
                    <span>目標三角面數</span>
                    <b data-test="wizard-reduce-target-val">
                      {reduceTarget.toLocaleString('en-US')} 面
                    </b>
                  </div>
                  <input
                    type="range"
                    className="wizard-zslider"
                    data-test="wizard-reduce-slider"
                    disabled={busy}
                    min={10_000}
                    max={reduceSliderMax}
                    step={10_000}
                    value={clamp(reduceTarget, 10_000, reduceSliderMax)}
                    onChange={(e) => setReduceTarget(Number(e.target.value))}
                  />
                </div>

                <button
                  type="button"
                  className={highPoly ? 'primary block' : 'block wizard-subbtn'}
                  data-test="wizard-reduce-btn"
                  disabled={busy || !hasMeshReduce || reduceBelowCurrent}
                  title={
                    reduceBelowCurrent
                      ? '目前已低於此目標面數，無需執行降面'
                      : `自動簡化網格至約 ${reduceTarget.toLocaleString('en-US')} 面並保留銳邊特徵`
                  }
                  onClick={() => void handleOneClickReduce(reduceTarget)}
                >
                  {running === 'reduce' ? (
                    <>
                      <span className="spinner" />
                      正在最佳化降面…
                    </>
                  ) : reduceBelowCurrent ? (
                    '目前已低於目標面數'
                  ) : (
                    `執行降面（目標 ${Math.round(reduceTarget / 10_000)} 萬面）`
                  )}
                </button>
              </div>
            )}

            {hasScan && !highPoly && (
              <p className="wizard-hint">模型三角面數適中，可直接進行擺正或視需求進一步瘦身。</p>
            )}

            {/* 步驟 1 折疊區塊：智慧破洞修補（自動啃邊補洞 ＋ 筆刷抹除重鋪） */}
            {hasScan && (
              <div className="wizard-repair" data-test="wizard-hole-repair">
                <button
                  type="button"
                  className={holePanelOpen ? 'wizard-repair-toggle open' : 'wizard-repair-toggle'}
                  data-test="wizard-hole-repair-toggle"
                  aria-expanded={holePanelOpen}
                  onClick={handleToggleHolePanel}
                >
                  <span className="wizard-repair-toggle-title">智慧破洞修補</span>
                  <span className="wizard-repair-toggle-meta">
                    {holeScanned ? `${holeLoops.length} 處破洞` : holePanelOpen ? '收合' : '展開'}
                  </span>
                </button>

                {holePanelOpen && (
                  <div className="wizard-repair-body" data-test="wizard-hole-repair-body">
                    {highPoly && (
                      <div className="wizard-repair-warn" data-test="wizard-repair-highpoly-warn">
                        目前模型超過 300,000 面，建議先執行上方降面再修補或平滑，以確保流暢度
                      </div>
                    )}

                    {/* 模式切換：自動補洞 ｜ 抹除重鋪 ｜ 局部平滑 */}
                    <div
                      className="wizard-seg3"
                      role="tablist"
                      aria-label="破洞修補與平滑模式"
                      data-test="wizard-repair-mode"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={holeMode === 'auto'}
                        className={holeMode === 'auto' ? 'active' : undefined}
                        data-test="wizard-repair-mode-auto"
                        disabled={busy}
                        onClick={() => handleSelectHoleMode('auto')}
                      >
                        自動補洞
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={holeMode === 'brush'}
                        className={holeMode === 'brush' ? 'active' : undefined}
                        data-test="wizard-repair-mode-brush"
                        disabled={busy}
                        onClick={() => handleSelectHoleMode('brush')}
                      >
                        抹除重鋪
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={holeMode === 'smooth'}
                        className={holeMode === 'smooth' ? 'active' : undefined}
                        data-test="wizard-repair-mode-smooth"
                        disabled={busy}
                        onClick={() => handleSelectHoleMode('smooth')}
                      >
                        局部平滑
                      </button>
                    </div>

                    {holeMode === 'auto' ? (
                      <div className="wizard-patch-card" data-test="wizard-repair-auto-panel">
                        <div className="wizard-repair-scanrow">
                          <span className="wizard-repair-count" data-test="wizard-repair-hole-count">
                            {holeScanned
                              ? `偵測到 ${holeLoops.length} 個開放破洞`
                              : '尚未掃描破洞邊界'}
                          </span>
                          <button
                            type="button"
                            className="wizard-mini-btn"
                            data-test="wizard-repair-scan-btn"
                            disabled={busy}
                            title="偵測模型所有開放邊界並在 3D 畫布以橘紅色線框標示"
                            onClick={handleScanHoles}
                          >
                            掃描破洞
                          </button>
                        </div>

                        {holeScanned && holeLoops.length > 0 && (
                          <p className="wizard-patch-tip">
                            符合最大尺寸限制：{holeFillableCount} 個；超過限制保留開放：{holeLoops.length - holeFillableCount} 個
                          </p>
                        )}

                        <div className="wizard-patch-slider-row">
                          <div className="wizard-patch-slider-head">
                            <span>啃邊圈數（移除毛邊）</span>
                            <b>{holeErodeRings} 圈</b>
                          </div>
                          <input
                            type="range"
                            className="wizard-zslider"
                            data-test="wizard-repair-erode-rings"
                            disabled={busy}
                            min={0}
                            max={4}
                            step={1}
                            value={holeErodeRings}
                            onChange={(e) => setHoleErodeRings(Number(e.target.value))}
                          />
                          <p className="wizard-patch-tip">自動往外刪除捲曲自交的爛邊三角形</p>
                        </div>

                        <label className="wizard-field">
                          <span>最大補洞尺寸（{len.word()}）</span>
                          <input
                            ref={holeMaxDiaInputRef}
                            type="number"
                            min={fieldU.step(1)}
                            step={fieldU.step(5)}
                            data-test="wizard-repair-max-dia"
                            disabled={busy}
                            key={`whd-${shownHoleMaxDia}`}
                            defaultValue={shownHoleMaxDia}
                            title="大於此寬度的底部開放口不自動封死"
                            onBlur={(e) => {
                              const typed = typedFigure(e.target)
                              if (typed !== null) setHoleMaxDiaMm(Math.max(1, round3(fieldU.read(typed))))
                              else e.target.value = shownHoleMaxDia
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') e.currentTarget.blur()
                            }}
                          />
                        </label>
                        <p className="wizard-patch-tip">大於此寬度的底部開放口不自動封死</p>

                        <label className="wizard-repair-switch">
                          <span>曲面平滑過渡</span>
                          <input
                            type="checkbox"
                            data-test="wizard-repair-smooth-auto"
                            disabled={busy}
                            checked={holeSmoothFill}
                            onChange={(e) => setHoleSmoothFill(e.target.checked)}
                          />
                        </label>

                        <button
                          type="button"
                          className="primary block"
                          data-test="wizard-repair-auto-run"
                          disabled={busy}
                          onClick={handleAutoHoleRepair}
                        >
                          {running === 'repair' ? (
                            <>
                              <span className="spinner" />
                              正在啃邊與補洞…
                            </>
                          ) : (
                            '一鍵啃邊並補洞'
                          )}
                        </button>
                      </div>
                    ) : holeMode === 'brush' ? (
                      <div className="wizard-patch-card" data-test="wizard-repair-brush-panel">
                        <div className="wizard-patch-row-head">
                          <span>抹除重鋪選區工具</span>
                          <span className="wizard-patch-count" data-test="wizard-repair-brush-count">
                            已標記 {holeBrushSelectedCount.toLocaleString('en-US')} 面
                          </span>
                        </div>

                        <div
                          className="wizard-patch-tools wizard-patch-tools-3"
                          role="group"
                          aria-label="抹除筆刷與魔棒工具"
                        >
                          <button
                            type="button"
                            className={`wizard-patch-toolbtn${holeBrushTool === 'paint' ? ' active erase' : ''}`}
                            data-test="wizard-repair-brush-paint"
                            disabled={busy}
                            title="左鍵拖曳塗抹標記欲抹除重鋪的爛洞周圍或雜訊瘤，右鍵維持旋轉視角"
                            onClick={() => handleToggleHoleBrush('paint')}
                          >
                            {holeBrushTool === 'paint' ? '球形筆刷中' : '球形筆刷'}
                          </button>
                          <button
                            type="button"
                            className={`wizard-patch-toolbtn${holeBrushTool === 'wand' ? ' active wand' : ''}`}
                            data-test="wizard-repair-brush-wand"
                            disabled={busy}
                            title="左鍵點擊連續面加入選區，Alt + 左鍵減去連續面，遇銳角自動停止"
                            onClick={() => handleToggleHoleBrush('wand')}
                          >
                            {holeBrushTool === 'wand' ? '魔棒中' : '魔棒選面'}
                          </button>
                          <button
                            type="button"
                            className={`wizard-patch-toolbtn${holeBrushTool === 'erase' ? ' active paint' : ''}`}
                            data-test="wizard-repair-brush-erase"
                            disabled={busy}
                            title="左鍵拖曳擦除誤標的區域"
                            onClick={() => handleToggleHoleBrush('erase')}
                          >
                            {holeBrushTool === 'erase' ? '橡皮擦中' : '橡皮擦'}
                          </button>
                        </div>

                        {holeBrushTool === 'wand' ? (
                          <>
                            <p className="wizard-patch-tip">
                              左鍵點擊連續面加入選區 · Alt + 左鍵減去連續面 · 右鍵旋轉 · Esc 結束
                            </p>
                            <div className="wizard-patch-slider-row">
                              <div className="wizard-patch-slider-head">
                                <span>夾角容差</span>
                                <b data-test="wizard-repair-wand-angle-val">{holeWandAngleDeg}°</b>
                              </div>
                              <input
                                type="range"
                                className="wizard-zslider"
                                data-test="wizard-repair-wand-angle"
                                disabled={busy}
                                min={5}
                                max={60}
                                step={1}
                                value={holeWandAngleDeg}
                                onChange={(e) => setHoleWandAngleDeg(Number(e.target.value))}
                              />
                              <p className="wizard-patch-tip">
                                遇大於此夾角之銳角稜線自動停止（防繞背上限 80°）
                              </p>
                            </div>
                          </>
                        ) : (
                          <>
                            {holeBrushTool !== 'off' && (
                              <p className="wizard-patch-tip">
                                左鍵拖曳{holeBrushTool === 'paint' ? '標記欲抹除區域' : '擦除標記'} · 右鍵旋轉 · 滾輪縮放 · Esc 結束
                              </p>
                            )}

                            <div className="wizard-patch-slider-row">
                              <div className="wizard-patch-slider-head">
                                <span>筆刷半徑（{len.word()}）</span>
                                <b>{len.fmt(holeBrushRadiusMm, 1)}</b>
                              </div>
                              <input
                                type="range"
                                className="wizard-zslider"
                                data-test="wizard-repair-brush-radius"
                                disabled={busy}
                                min={1}
                                max={patchRadiusMax}
                                step={0.5}
                                value={clamp(holeBrushRadiusMm, 1, patchRadiusMax)}
                                onChange={(e) => setHoleBrushRadiusMm(Number(e.target.value))}
                              />
                            </div>
                          </>
                        )}

                        <button
                          type="button"
                          className="wizard-mini-btn danger block"
                          data-test="wizard-repair-brush-clear"
                          disabled={busy || holeBrushSelectedCount === 0}
                          onClick={handleClearHoleBrush}
                        >
                          清除選區
                        </button>

                        <label className="wizard-repair-switch">
                          <span>曲面平滑過渡</span>
                          <input
                            type="checkbox"
                            data-test="wizard-repair-smooth-brush"
                            disabled={busy}
                            checked={holeSmoothFill}
                            onChange={(e) => setHoleSmoothFill(e.target.checked)}
                          />
                        </label>

                        <button
                          type="button"
                          className="primary block"
                          data-test="wizard-repair-brush-run"
                          disabled={busy || holeBrushSelectedCount === 0}
                          onClick={handleBrushHoleRepair}
                        >
                          {running === 'repair' ? (
                            <>
                              <span className="spinner" />
                              正在抹除並重鋪…
                            </>
                          ) : (
                            '抹除並平滑重鋪'
                          )}
                        </button>
                      </div>
                    ) : (
                      <div className="wizard-patch-card" data-test="wizard-repair-smooth-panel">
                        <div className="wizard-patch-row-head">
                          <span>局部平滑筆刷（即時預覽）</span>
                          <span className="wizard-patch-count" data-test="wizard-smooth-strokes">
                            已塗抹 {smoothUndoCount} 筆
                          </span>
                        </div>

                        <p className="wizard-patch-tip">
                          左鍵按住拖曳抹平接縫與毛躁顆粒 · 右鍵旋轉 · 滾輪縮放 · 已鎖定 {smoothLockedCount.toLocaleString('en-US')} 個開放邊界頂點
                        </p>

                        <div className="wizard-patch-slider-row">
                          <div className="wizard-patch-slider-head">
                            <span>筆刷半徑（{len.word()}）</span>
                            <b data-test="wizard-smooth-radius-val">{len.fmt(smoothRadiusMm, 1)}</b>
                          </div>
                          <input
                            type="range"
                            className="wizard-zslider"
                            data-test="wizard-smooth-radius"
                            disabled={busy}
                            min={2}
                            max={30}
                            step={0.5}
                            value={clamp(smoothRadiusMm, 2, 30)}
                            onChange={(e) => setSmoothRadiusMm(Number(e.target.value))}
                          />
                        </div>

                        <div className="wizard-patch-slider-row">
                          <div className="wizard-patch-slider-head">
                            <span>平滑強度</span>
                            <b data-test="wizard-smooth-strength-val">{smoothStrength}%</b>
                          </div>
                          <input
                            type="range"
                            className="wizard-zslider"
                            data-test="wizard-smooth-strength"
                            disabled={busy}
                            min={10}
                            max={100}
                            step={5}
                            value={smoothStrength}
                            onChange={(e) => setSmoothStrength(Number(e.target.value))}
                          />
                        </div>

                        <label
                          className="wizard-repair-switch"
                          title="正向拉普拉斯 λ = 0.33 與反向膨脹 μ = -0.34，抹平毛躁顆粒同時維持體積與外徑不內縮"
                        >
                          <span>防縮水模式（Taubin 平滑）</span>
                          <input
                            type="checkbox"
                            data-test="wizard-smooth-taubin"
                            disabled={busy}
                            checked={smoothTaubin}
                            onChange={(e) => setSmoothTaubin(e.target.checked)}
                          />
                        </label>

                        <div className="wizard-smooth-actions">
                          <button
                            type="button"
                            className="wizard-mini-btn"
                            data-test="wizard-smooth-undo"
                            disabled={busy || smoothUndoCount === 0}
                            onClick={handleUndoSmoothStroke}
                          >
                            復原上一筆
                          </button>
                          <button
                            type="button"
                            className="wizard-mini-btn danger"
                            data-test="wizard-smooth-cancel"
                            disabled={busy}
                            onClick={handleCancelSmoothBrush}
                          >
                            取消放棄
                          </button>
                        </div>

                        <button
                          type="button"
                          className="primary block"
                          data-test="wizard-smooth-apply"
                          disabled={busy || smoothUndoCount === 0}
                          onClick={() => void handleApplySmoothResult()}
                        >
                          {running === 'repair' ? (
                            <>
                              <span className="spinner" />
                              正在套用平滑結果…
                            </>
                          ) : (
                            '套用平滑結果'
                          )}
                        </button>
                      </div>
                    )}

                    {/* 套用防呆與匯出按鈕 */}
                    <div className="wizard-repair-footer">
                      <button
                        type="button"
                        className="wizard-mini-btn"
                        data-test="wizard-repair-restore"
                        disabled={busy || !holeHasSnapshot}
                        title="還原至執行修補或局部平滑前的原始模型快照"
                        onClick={() => void handleRestoreBeforeRepair()}
                      >
                        {running === 'restore'
                          ? '還原中…'
                          : holeSnapshotKind === 'smooth'
                            ? '還原平滑前模型'
                            : '還原修補前模型'}
                      </button>
                      <button
                        type="button"
                        className="wizard-mini-btn"
                        data-test="wizard-repair-export-stl"
                        disabled={busy || !holeHasRepairedStl}
                        title="下載目前修補完成的 Binary STL 檔案"
                        onClick={handleExportRepairedStl}
                      >
                        匯出修補後 STL
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {note?.step === 1 && (
              <p className={note.kind === 'err' ? 'wizard-msg err' : 'wizard-msg ok'}>{note.text}</p>
            )}
          </section>

          {/* ================= 步驟 2：一鍵擺正（附防呆修正） ================= */}
          <section
            ref={(el) => { stepRefs.current[2] = el }}
            className={appliedAlignment ? 'wstep done' : 'wstep'}
            data-test="wizard-step-2"
          >
            <div className="wstep-head">
              <span className="wstep-num">2</span>
              <span className="wstep-name">一鍵擺正</span>
              {appliedAlignment && <span className="wstep-tag ok">已擺正</span>}
            </div>

            <button
              type="button"
              className="primary block"
              data-test="wizard-auto-align"
              disabled={!hasScan || busy}
              title="自動偵測模型主軸與底面並對齊世界座標系"
              onClick={() => void handleAutoAlign()}
            >
              {running === 'align' ? (
                <>
                  <span className="spinner" />
                  自動擺正中…
                </>
              ) : (
                '自動擺正零件'
              )}
            </button>

            {/* 步驟 2：點面放平底面（貼平 Z=0）＋ 原點快速歸位（三選一） */}
            <div className="wizard-flatten-box" data-test="wizard-flatten-box">
              <button
                type="button"
                className={flattenActive ? 'block wizard-rot-trigger active' : 'block wizard-rot-trigger'}
                data-test="wizard-flatten-bottom"
                disabled={!hasScan || busy}
                title="點擊模型表面任一平面，自動將該面平均法向轉為底面並貼齊 Z = 0 地板"
                onClick={handleToggleFlattenBottom}
              >
                {flattenCommitting ? (
                  <>
                    <span className="spinner" />
                    正在放平底面並貼齊 Z = 0…
                  </>
                ) : flattenActive ? (
                  '點面放平底面中（點此取消）'
                ) : (
                  '點面放平底面（貼平 Z = 0）'
                )}
              </button>

              <div className="wizard-origin-block" data-test="wizard-origin-box">
                <div className="wizard-origin-head">
                  <span>原點快速歸位</span>
                </div>
                <div className="wizard-origin-row" role="group" aria-label="原點快速歸位">
                  {ORIGIN_PRESETS.map((opt) => {
                    const isMatched = matchedOrigin === opt.id
                    const isRec = Boolean(opt.recommended) && matchedOrigin === null
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className={`wizard-mini-btn wizard-origin-btn${isMatched ? ' active' : ''}${isRec ? ' recommended' : ''}`}
                        data-test={`wizard-origin-${opt.id}`}
                        disabled={!hasScan || busy}
                        title={opt.tooltip}
                        onClick={() => void handleAlignOrigin(opt.id)}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>

            {!pickingBaseFace ? (
              <button
                type="button"
                className="block wizard-subbtn"
                data-test="wizard-pick-base"
                disabled={!hasScan || busy}
                title="於 3D 畫面點擊零件平坦底面，重新擬合基準平面並對齊"
                onClick={() => {
                  setNote(null)
                  cancelFlattenBottom()
                  cancelInteractiveRotate()
                  setPatchBrushTool('off')
                  onStartPickBaseFace()
                }}
              >
                {realigningBase ? (
                  <>
                    <span className="spinner" />
                    正在依底面重新對齊…
                  </>
                ) : (
                  '擺得不夠正？點選底面重新對齊'
                )}
              </button>
            ) : (
              <div className="wizard-pickbox" data-test="wizard-pick-base-active">
                <p>請在右側 3D 畫面中點擊零件的平坦底面，系統將自動擬合種子平面並重跑對齊。</p>
                <button
                  type="button"
                  className="block"
                  data-test="wizard-pick-base-cancel"
                  onClick={onCancelPickBaseFace}
                >
                  取消點選底面
                </button>
              </div>
            )}

            {/* 步驟 2 互動旋轉微調（3D 圓環）＋ 90° 快捷翻面 */}
            <div className="wizard-rotbox" data-test="wizard-rotate-box">
              <button
                type="button"
                className={rotateActive ? 'block wizard-rot-trigger active' : 'block wizard-rot-trigger'}
                data-test="wizard-interactive-rotate"
                disabled={!hasScan || busy}
                title="於 3D 畫面顯示三軸旋轉圓環，拖曳或輸入角度精細微調模型姿態"
                onClick={handleToggleInteractiveRotate}
              >
                {rotateActive ? '互動旋轉微調中（點此取消）' : '互動旋轉微調（3D 圓環）'}
              </button>

              <div className="wizard-rot-90row" aria-label="快捷 90 度翻面">
                {(['X', 'Y', 'Z'] as const).map((ax) => (
                  <button
                    key={ax}
                    type="button"
                    className="wizard-mini-btn"
                    data-test={`wizard-rot90-${ax.toLowerCase()}`}
                    disabled={!hasScan || busy}
                    onClick={() => void handleApplyRotation(ax, 90)}
                    title={`繞 ${ax} 軸快速翻面 90°`}
                  >
                    {ax} 90°
                  </button>
                ))}
              </div>
            </div>

            {note?.step === 2 && (
              <p className={note.kind === 'err' ? 'wizard-msg err' : 'wizard-msg ok'}>{note.text}</p>
            )}
          </section>

          {/* ================= 步驟 3：2D 剖面切片 / 3D 局部貼合塊 ================= */}
          <section
            ref={(el) => { stepRefs.current[3] = el }}
            className={sections.length > 0 || patchSelectedCount > 0 ? 'wstep done' : 'wstep'}
            data-test="wizard-step-3"
          >
            <div className="wstep-head">
              <span className="wstep-num">3</span>
              <span className="wstep-name">
                {step3Mode === 'patch' ? '3D 局部貼合塊' : '多剖面管理清單'}
              </span>
              {step3Mode === 'slice' && sections.length > 0 && (
                <span className="wstep-tag ok">{sections.length} 層</span>
              )}
              {step3Mode === 'patch' && patchSelectedCount > 0 && (
                <span className="wstep-tag ok">{patchSelectedCount.toLocaleString('en-US')} 面</span>
              )}
            </div>

            {/* 步驟 3 模式切換：2D 剖面切片 ｜ 3D 局部貼合塊 */}
            <div
              className="wizard-seg2 wizard-step3-mode"
              role="tablist"
              aria-label="步驟 3 擷取模式"
              data-test="wizard-step3-mode"
            >
              <button
                type="button"
                role="tab"
                aria-selected={step3Mode === 'slice'}
                className={step3Mode === 'slice' ? 'active' : undefined}
                data-test="wizard-mode-slice"
                title="沿 X、Y、Z 軸建立多層剖面與投影外輪廓，可進行 2D 細修與匯出"
                onClick={() => handleSelectStep3Mode('slice')}
              >
                2D 剖面切片
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={step3Mode === 'patch'}
                className={step3Mode === 'patch' ? 'active' : undefined}
                data-test="wizard-mode-patch"
                title="以 3D 筆刷塗抹選取局部曲面，匯出貼合實體 STL 或 NURBS 曲面 IGES"
                onClick={() => handleSelectStep3Mode('patch')}
              >
                3D 局部貼合塊
              </button>
            </div>

            {step3Mode === 'slice' ? (
              <>
                {/* 切片軸向三態選擇器 */}
                <div className="wizard-seg3 wizard-axis-tabs" role="group" aria-label="切片軸向" data-test="wizard-slice-axis">
              <button
                type="button"
                className={sliceAxis === 'Z' ? 'active' : undefined}
                data-test="wizard-axis-z"
                disabled={!hasScan || busy}
                onClick={() => handleSelectSliceAxis('Z')}
              >
                Z 軸（水平切）
              </button>
              <button
                type="button"
                className={sliceAxis === 'X' ? 'active' : undefined}
                data-test="wizard-axis-x"
                disabled={!hasScan || busy}
                onClick={() => handleSelectSliceAxis('X')}
              >
                X 軸（左右切）
              </button>
              <button
                type="button"
                className={sliceAxis === 'Y' ? 'active' : undefined}
                data-test="wizard-axis-y"
                disabled={!hasScan || busy}
                onClick={() => handleSelectSliceAxis('Y')}
              >
                Y 軸（前後切）
              </button>
            </div>

            {/* 任務 A：最大外輪廓（Shadow section） */}
            <div className="wizard-task">
              <label className="wizard-field">
                <span>預留間隙（{len.word()}）</span>
                <input
                  ref={playInputRef}
                  type="number"
                  step={fieldU.step(0.5)}
                  data-test="wizard-shadow-play"
                  disabled={!hasScan || busy}
                  key={`wplay-${shownPlay}`}
                  defaultValue={shownPlay}
                  title="正值為預留寬鬆間隙（適合泡棉／收納盒），負值為緊配"
                  onBlur={(e) => {
                    const typed = typedFigure(e.target)
                    if (typed !== null) setPlayMm(fieldU.read(typed))
                    else e.target.value = shownPlay
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                />
              </label>
              <button
                type="button"
                className="block"
                data-test="wizard-shadow-btn"
                disabled={!hasScan || busy}
                title="沿目前軸向投影模型最大外輪廓，並套用上方預留間隙"
                onClick={() => void handleCreateShadow()}
              >
                {running === 'shadow' ? (
                  <>
                    <span className="spinner" />
                    計算最大外輪廓…
                  </>
                ) : (
                  `抓最大外輪廓（${sliceAxis} 軸投影）`
                )}
              </button>
            </div>

            <div className="wizard-sep" />

            {/* 任務 B：多向剖面（X/Y/Z 滑桿 + 數值輸入 + 即時預覽 + 新增） */}
            <div className="wizard-task">
              <div className="wizard-slicebox" data-test="wizard-horizontal-controls">
                <div className="wizard-slice-head">
                  <span>
                    {sliceAxis} 軸剖面位置（{len.word()}）
                  </span>
                  {activeDraft && (
                    <button
                      type="button"
                      className="wizard-linkbtn"
                      data-test="wizard-horizontal-cancel"
                      onClick={onCancelSection}
                    >
                      隱藏預覽
                    </button>
                  )}
                </div>

                <div className="wizard-zrow">
                  <input
                    type="range"
                    className="wizard-zslider"
                    data-test="wizard-horizontal-slider"
                    disabled={!hasScan || busy}
                    min={axisRange.min}
                    max={axisRange.max}
                    step={sliderStep}
                    value={sliderVal}
                    onChange={(e) => previewSliceAt(Number(e.target.value))}
                  />
                  <input
                    ref={sliceOffsetInputRef}
                    type="number"
                    className="wizard-znum"
                    step={fieldU.step(0.5)}
                    data-test="wizard-horizontal-z"
                    disabled={!hasScan || busy}
                    key={`ws-${sliceAxis}-${shownSliceOffset}`}
                    defaultValue={shownSliceOffset}
                    title="輸入位置或拖曳滑桿即時預覽切面位置"
                    onBlur={(e) => {
                      const typed = typedFigure(e.target)
                      if (typed !== null) {
                        previewSliceAt(fieldU.read(typed))
                      } else {
                        e.target.value = shownSliceOffset
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                    }}
                  />
                </div>

                <div className="wizard-zbounds">
                  <span>
                    {sliceAxis} 範圍：{hasScan ? `${len.fmt(axisRange.min, 1)} ~ ${len.fmt(axisRange.max, 1)}` : '尚未載入'}
                  </span>
                </div>

                {activeDraft && (
                  <p className="wizard-hint">
                    {activeDraft.status === 'slicing'
                      ? '正在即時計算切面預覽…'
                      : activeDraftReady
                        ? `即時預覽：已切出 ${activeDraftChains} 條輪廓`
                        : `此位置未切到模型，請調整 ${sliceAxis} 軸位置。`}
                  </p>
                )}

                <button
                  type="button"
                  className="primary block"
                  data-test="wizard-add-section-btn"
                  disabled={!hasScan || busy}
                  title="將目前預覽位置的剖面加入下方管理清單"
                  onClick={() => void handleAddAxisSection()}
                >
                  {running === 'addSlice' ? (
                    <>
                      <span className="spinner" />
                      正在擷取此位置剖面…
                    </>
                  ) : (
                    `＋ 新增此 ${sliceAxis} 軸剖面`
                  )}
                </button>
              </div>
            </div>

            {/* 已建立剖面清單 */}
            <div className="wizard-seclist-wrap" data-test="wizard-section-list">
              <div className="wizard-seclist-head">
                <span>已建立剖面清單（{sections.length}）</span>
                {sections.length > 1 && (
                  <button
                    type="button"
                    className="wizard-linkbtn"
                    data-test="wizard-sections-toggle-all"
                    onClick={() => setAllChecked(sections.map((s) => s.id), !allChecked)}
                  >
                    {allChecked ? '全取消' : '全選'}
                  </button>
                )}
              </div>

              {sections.length === 0 ? (
                <p className="wizard-hint">尚未建立剖面。請抓取最大外輪廓，或拖曳 Z 軸高度新增多個水平剖面。</p>
              ) : (
                <ul className="wizard-seclist">
                  {sections.map((sec) => {
                    const checked = !uncheckedIds[sec.id]
                    const savedEdit = editedById[sec.id]
                    const isEdited = Boolean(savedEdit?.edited && savedEdit.sourceCutKey === (sec.cutKey ?? ''))
                    const segCount = isEdited ? savedEdit.entities.length : rawSectionSegmentCount(sec)
                    const layerTag = buildDxfLayerName(sec)
                    const isActiveFlat = flatSubject.kind === 'section' && flatSubject.id === sec.id

                    return (
                      <li
                        key={sec.id}
                        className={`wizard-secrow${!sec.visible ? ' muted' : ''}${isActiveFlat ? ' active' : ''}`}
                        data-test={`wizard-sec-row-${sec.id}`}
                      >
                        <div className="wizard-secrow-top">
                          <label className="wizard-sec-check" title="勾選納入步驟 4 多層剖面匯出（DXF / IGES）">
                            <input
                              type="checkbox"
                              checked={checked}
                              data-test={`wizard-sec-check-${sec.id}`}
                              onChange={() => toggleChecked(sec.id)}
                            />
                            <span className="wizard-sec-dot" style={{ background: sec.color }} />
                            <span className="wizard-sec-name" title={sec.name}>
                              {sec.name}
                            </span>
                          </label>
                          {isEdited && <span className="wizard-sec-tag">已細修</span>}
                        </div>

                        <div className="wizard-secrow-meta">
                          <span>{sec.cut ? `${segCount} 線段` : '計算中…'}</span>
                          <span className="wizard-sec-layer" title={`DXF 圖層：${layerTag}`}>
                            {layerTag}
                          </span>
                        </div>

                        <div className="wizard-secrow-actions">
                          <button
                            type="button"
                            className="wizard-mini-btn"
                            data-test={`wizard-sec-vis-${sec.id}`}
                            onClick={() => toggleSectionVisible(sec.id)}
                            title={sec.visible ? '於 3D 畫面隱藏此剖面' : '於 3D 畫面顯示此剖面'}
                          >
                            {sec.visible ? '隱藏' : '顯示'}
                          </button>
                          <button
                            type="button"
                            className="wizard-mini-btn accent"
                            data-test={`wizard-sec-edit-${sec.id}`}
                            disabled={!sec.cut || busy}
                            onClick={() => openEditor(sec.id)}
                            title="開啟 2D 剖面細修畫布，清除雜訊、補線、簡化與智慧歸整標準孔"
                          >
                            細修
                          </button>
                          <button
                            type="button"
                            className="wizard-mini-btn danger"
                            data-test={`wizard-sec-del-${sec.id}`}
                            disabled={busy}
                            onClick={() => onDeleteSection(sec.id)}
                            title="刪除此剖面"
                          >
                            刪除
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
              </>
            ) : (
              <div className="wizard-patch" data-test="wizard-patch-panel">
                {/* 筆刷模式開關與選區資訊 */}
                <div className="wizard-patch-card">
                  <div className="wizard-patch-row-head">
                    <span>3D 曲面筆刷</span>
                    <span className="wizard-patch-count" data-test="wizard-patch-count">
                      已選取 {patchSelectedCount.toLocaleString('en-US')} 面
                    </span>
                  </div>

                  <div
                    className="wizard-patch-tools wizard-patch-tools-3"
                    role="group"
                    aria-label="筆刷與魔棒模式"
                  >
                    <button
                      type="button"
                      className={`wizard-patch-toolbtn${patchBrushTool === 'paint' ? ' active paint' : ''}`}
                      data-test="wizard-patch-paint"
                      disabled={!hasScan || busy}
                      title="左鍵於 3D 模型表面拖曳塗抹選取貼合區域，右鍵可旋轉視角"
                      onClick={() => handleTogglePatchBrush('paint')}
                    >
                      {patchBrushTool === 'paint' ? '球形筆刷中' : '球形筆刷'}
                    </button>
                    <button
                      type="button"
                      className={`wizard-patch-toolbtn${patchBrushTool === 'wand' ? ' active wand' : ''}`}
                      data-test="wizard-patch-wand"
                      disabled={!hasScan || busy}
                      title="左鍵點擊連續面加入選區，Alt + 左鍵減去連續面，遇銳角稜線自動停止"
                      onClick={() => handleTogglePatchBrush('wand')}
                    >
                      {patchBrushTool === 'wand' ? '魔棒中' : '魔棒選面'}
                    </button>
                    <button
                      type="button"
                      className={`wizard-patch-toolbtn${patchBrushTool === 'erase' ? ' active erase' : ''}`}
                      data-test="wizard-patch-erase"
                      disabled={!hasScan || busy}
                      title="左鍵於 3D 模型表面拖曳擦除已選取的區域"
                      onClick={() => handleTogglePatchBrush('erase')}
                    >
                      {patchBrushTool === 'erase' ? '橡皮擦中' : '橡皮擦'}
                    </button>
                  </div>

                  {patchBrushTool === 'wand' ? (
                    <>
                      <p className="wizard-patch-tip">
                        左鍵點擊連續面加入選區 · Alt + 左鍵減去連續面 · 右鍵旋轉 · Esc 結束
                      </p>
                      <div className="wizard-patch-slider-row">
                        <div className="wizard-patch-slider-head">
                          <span>夾角容差</span>
                          <b data-test="wizard-patch-wand-angle-val">{patchWandAngleDeg}°</b>
                        </div>
                        <input
                          type="range"
                          className="wizard-zslider"
                          data-test="wizard-patch-wand-angle"
                          disabled={!hasScan || busy}
                          min={5}
                          max={60}
                          step={1}
                          value={patchWandAngleDeg}
                          onChange={(e) => setPatchWandAngleDeg(Number(e.target.value))}
                        />
                        <p className="wizard-patch-tip">
                          遇大於此夾角之銳角稜線自動停止（防繞背上限 80°）
                        </p>
                      </div>
                    </>
                  ) : (
                    <>
                      {patchBrushTool !== 'off' && (
                        <p className="wizard-patch-tip">
                          左鍵拖曳{patchBrushTool === 'paint' ? '塗抹選取' : '擦除選區'} · 右鍵／Shift+左鍵調整視角 · 滾輪縮放 · Esc 結束
                        </p>
                      )}

                      <div className="wizard-patch-slider-row">
                        <div className="wizard-patch-slider-head">
                          <span>筆刷半徑（{len.word()}）</span>
                          <b>{len.fmt(patchBrushRadiusMm, 1)}</b>
                        </div>
                        <input
                          type="range"
                          className="wizard-zslider"
                          data-test="wizard-patch-radius"
                          disabled={!hasScan || busy}
                          min={1}
                          max={patchRadiusMax}
                          step={0.5}
                          value={clamp(patchBrushRadiusMm, 1, patchRadiusMax)}
                          onChange={(e) => setPatchBrushRadiusMm(Number(e.target.value))}
                        />
                      </div>
                    </>
                  )}

                  <button
                    type="button"
                    className="wizard-mini-btn danger block"
                    data-test="wizard-patch-clear"
                    disabled={!hasScan || busy || patchSelectedCount === 0}
                    onClick={handleClearPatchSelection}
                  >
                    清除選區
                  </button>
                </div>

                {/* 平滑與實體公差參數 */}
                <div className="wizard-patch-card">
                  <div className="wizard-patch-slider-row">
                    <div className="wizard-patch-slider-head">
                      <span>平滑強度</span>
                      <b>{patchSmoothIterations} 次</b>
                    </div>
                    <input
                      type="range"
                      className="wizard-zslider"
                      data-test="wizard-patch-smooth"
                      disabled={!hasScan || busy}
                      min={0}
                      max={5}
                      step={1}
                      value={patchSmoothIterations}
                      onChange={(e) => setPatchSmoothIterations(Number(e.target.value))}
                    />
                    <p className="wizard-patch-tip">保留銳邊建議設為 0～1</p>
                  </div>

                  <label className="wizard-field">
                    <span>裝配間隙外擴（{len.word()}）</span>
                    <input
                      ref={patchClearanceInputRef}
                      type="number"
                      step={fieldU.step(0.05)}
                      data-test="wizard-patch-clearance"
                      disabled={!hasScan || busy}
                      key={`wpc-${shownPatchClearance}`}
                      defaultValue={shownPatchClearance}
                      title="沿法向量向外微幅偏移貼合面，預留 3D 列印裝配餘隙"
                      onBlur={(e) => {
                        const typed = typedFigure(e.target)
                        if (typed !== null) setPatchClearanceMm(round3(fieldU.read(typed)))
                        else e.target.value = shownPatchClearance
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                      }}
                    />
                  </label>

                  <label className="wizard-field">
                    <span>實體加厚厚度（{len.word()}）</span>
                    <input
                      ref={patchThicknessInputRef}
                      type="number"
                      min={fieldU.step(0.2)}
                      step={fieldU.step(0.5)}
                      data-test="wizard-patch-thickness"
                      disabled={!hasScan || busy}
                      key={`wpt-${shownPatchThickness}`}
                      defaultValue={shownPatchThickness}
                      title="由貼合面向內加厚形成封閉水密實體的最小厚度"
                      onBlur={(e) => {
                        const typed = typedFigure(e.target)
                        if (typed !== null) setPatchThicknessMm(Math.max(0.2, round3(fieldU.read(typed))))
                        else e.target.value = shownPatchThickness
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                      }}
                    />
                  </label>
                </div>

                {/* 生成方向選擇 */}
                <div className="wizard-patch-card">
                  <div className="wizard-patch-row-head">
                    <span>生成方向</span>
                  </div>
                  <div className="wizard-patch-dirgroup" role="radiogroup" aria-label="實體生成方向">
                    <label
                      className={`wizard-patch-dir${patchExtrudeMode === 'average-normal' ? ' active' : ''}`}
                      data-test="wizard-patch-dir-avg"
                    >
                      <input
                        type="radio"
                        name="wizard-patch-extrude-mode"
                        checked={patchExtrudeMode === 'average-normal'}
                        disabled={!hasScan || busy}
                        onChange={() => setPatchExtrudeMode('average-normal')}
                      />
                      <div>
                        <b>沿曲面平均法向</b>
                        <span>平底厚塊，推薦做布林差集</span>
                      </div>
                    </label>
                    <label
                      className={`wizard-patch-dir${patchExtrudeMode === 'vertex-normal' ? ' active' : ''}`}
                      data-test="wizard-patch-dir-vtx"
                    >
                      <input
                        type="radio"
                        name="wizard-patch-extrude-mode"
                        checked={patchExtrudeMode === 'vertex-normal'}
                        disabled={!hasScan || busy}
                        onChange={() => setPatchExtrudeMode('vertex-normal')}
                      />
                      <div>
                        <b>沿各點法向</b>
                        <span>等厚曲面殼</span>
                      </div>
                    </label>
                  </div>
                </div>

                {/* NURBS 曲面細緻度（Shapr3D IGES Entity 128） */}
                <div className="wizard-patch-card">
                  <div className="wizard-patch-row-head">
                    <span>NURBS 曲面細緻度</span>
                    <span className="wizard-patch-count">
                      {patchSurfaceResolution} × {patchSurfaceResolution}
                    </span>
                  </div>
                  <div
                    className="wizard-seg3"
                    role="group"
                    aria-label="NURBS 曲面細緻度"
                    data-test="wizard-patch-surface-res"
                  >
                    {(
                      [
                        [32, '粗糙 32 × 32'],
                        [48, '標準 48 × 48'],
                        [64, '精細 64 × 64'],
                      ] as const
                    ).map(([resVal, label]) => (
                      <button
                        key={resVal}
                        type="button"
                        className={patchSurfaceResolution === resVal ? 'active' : undefined}
                        data-test={`wizard-patch-res-${resVal}`}
                        disabled={!hasScan || busy}
                        onClick={() => setPatchSurfaceResolution(resVal)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 實體預覽摘要（若已生成） */}
                {patchPreviewVisible && patchPreviewStats && (
                  <div className="wizard-patch-summary" data-test="wizard-patch-summary">
                    <div className="wizard-patch-row-head">
                      <span>
                        預覽實體：{patchPreviewStats.totalTriangles.toLocaleString('en-US')} 面
                      </span>
                      <button
                        type="button"
                        className="wizard-linkbtn"
                        data-test="wizard-patch-hide-preview"
                        onClick={() => getPatchController()?.hidePreview()}
                      >
                        隱藏預覽
                      </button>
                    </div>
                    <p
                      className={patchPreviewStats.singleClosedManifold ? 'wizard-msg ok' : 'wizard-msg err'}
                      data-test="wizard-patch-manifold-status"
                    >
                      {patchPreviewStats.singleClosedManifold
                        ? `單一封閉流形：水密檢查通過（外圈迴路 ${patchPreviewStats.boundaryLoops} 條）`
                        : '拓樸警告：非單一封閉流形，建議重新塗抹或調整選區'}
                    </p>
                  </div>
                )}

                {/* 主動作按鈕 */}
                <div className="wizard-patch-actions">
                  <button
                    type="button"
                    className="block"
                    data-test="wizard-patch-preview-btn"
                    disabled={!hasScan || busy || patchSelectedCount === 0}
                    title="於 3D 畫面即時預覽生成的水密貼合實體"
                    onClick={handlePreviewPatch}
                  >
                    預覽貼合實體
                  </button>
                  <button
                    type="button"
                    className="primary block"
                    data-test="wizard-patch-export-iges-btn"
                    disabled={!hasScan || busy || patchSelectedCount === 0}
                    title="將選取曲面擬合為平滑 NURBS 曲面並匯出 IGES，適合匯入 Shapr3D 分割主體"
                    onClick={handleExportPatchIges}
                  >
                    匯出 NURBS 曲面 IGES（適用 Shapr3D 分割主體）
                  </button>
                  <button
                    type="button"
                    className="block"
                    data-test="wizard-patch-export-btn"
                    disabled={!hasScan || busy || patchSelectedCount === 0}
                    title="將選取曲面加厚為封閉水密實體並匯出 STL，與擺正座標系 1:1 一致"
                    onClick={handleExportPatchStl}
                  >
                    匯出貼合塊 STL（適用切片軟體負零件 / Blender）
                  </button>
                </div>
              </div>
            )}

            {note?.step === 3 && (
              <p className={note.kind === 'err' ? 'wizard-msg err' : 'wizard-msg ok'}>{note.text}</p>
            )}
          </section>

          {/* ================= 步驟 4：打包匯出 ================= */}
          <section
            ref={(el) => { stepRefs.current[4] = el }}
            className="wstep"
            data-test="wizard-step-4"
          >
            <div className="wstep-head">
              <span className="wstep-num">4</span>
              <span className="wstep-name">打包匯出</span>
            </div>

            <button
              type="button"
              className="primary block"
              data-test="wizard-export-multilayer-dxf"
              disabled={!canExportMultiDxf}
              title={
                canExportMultiDxf
                  ? '將已勾選剖面合併匯出為單一多圖層 1:1 DXF（保留各層 Z 高度，單位為毫米）'
                  : '請先在步驟 3 建立並勾選至少一個剖面'
              }
              onClick={handleExportMultiLayerDxf}
            >
              匯出多圖層 1:1 DXF（已選 {checkedSections.length} 層）
            </button>

            <button
              type="button"
              className="primary block"
              data-test="wizard-export-multilayer-iges"
              disabled={!canExportMultiDxf}
              title={
                canExportMultiDxf
                  ? '將已勾選剖面匯出為 3D 空間線框 IGES，保留三軸真實空間位置（適用 Shapr3D）'
                  : '請先在步驟 3 建立並勾選至少一個剖面'
              }
              onClick={handleExportMultiLayerIges}
            >
              匯出 3D 空間剖面（IGES / 適用 Shapr3D）
            </button>

            <button
              type="button"
              className="block"
              data-test="wizard-export-stl"
              disabled={!hasScan || busy}
              title="匯出目前擺正與降面後的 3D 掃描模型（STL / 3MF）"
              onClick={onExportStl}
            >
              匯出擺正後的 STL
            </button>

            <button
              type="button"
              className="block wizard-subbtn"
              data-test="wizard-export-dxf"
              disabled={!canExportSingleDxf}
              title="僅匯出目前單一 2D 檢視剖面（含 2D 量測標註）"
              onClick={handleExportSingleDxfClick}
            >
              僅匯出單層 2D 量測 DXF
            </button>

            {!canExportMultiDxf && hasScan && (
              <p className="wizard-hint">
                完成步驟 3 建立並勾選剖面後，即可一鍵匯出多圖層 DXF（直接支援 Shapr3D、Fusion 360、SolidWorks、LightBurn）。
              </p>
            )}

            {note?.step === 4 && (
              <p className={note.kind === 'err' ? 'wizard-msg err' : 'wizard-msg ok'}>{note.text}</p>
            )}

            <div className="wizard-postproc" data-test="wizard-postproc-entry">
              <div className="wizard-postproc-head">需要進階後處理？</div>
              <div className="wizard-postproc-grid">
                <button
                  type="button"
                  className="wizard-postproc-btn"
                  data-test="wizard-goto-mesh"
                  disabled={!hasMeshWorkspace}
                  title="切換至進階後處理並開啟「網格工具」工作區"
                  onClick={() => handleEnterPostProcess('mesh')}
                >
                  網格修復工具
                </button>
                <button
                  type="button"
                  className="wizard-postproc-btn"
                  data-test="wizard-goto-elements"
                  title="切換至進階後處理並開啟「3D 測量」工作區"
                  onClick={() => handleEnterPostProcess('elements')}
                >
                  3D 幾何量測
                </button>
                <button
                  type="button"
                  className="wizard-postproc-btn"
                  data-test="wizard-goto-deviation"
                  title="切換至進階後處理並開啟「表面偏差」工作區"
                  onClick={() => handleEnterPostProcess('deviation')}
                >
                  表面偏差比對
                </button>
              </div>
            </div>
          </section>
        </div>
      </aside>

      {editingSection &&
        editingInitialData &&
        createPortal(
          <SectionEditorModal
            section={editingSection}
            initialData={editingInitialData}
            onApply={(updated) => {
              saveEdited(editingSection.id, updated)
              closeEditor()
              setNote({
                step: 3,
                kind: 'ok',
                text: `已套用 ${editingSection.name} 細修結果（共 ${updated.entities.length} 個 2D 圖元）。`,
              })
            }}
            onClose={closeEditor}
          />,
          document.body,
        )}
    </>
  )
}
