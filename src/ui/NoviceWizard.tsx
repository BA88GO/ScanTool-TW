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
import { runCommand } from '../commands/registry'
import { useCommandActivity } from '../commands/activity'
import { exportStem, saveBuilt, textBytes } from '../app/exports'
import { useLength } from '../app/useUnits'
import { displaySectionName, t as tStatic, useT } from '../i18n'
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
import { BatchSlicePanel } from '../wizard/BatchSlicePanel'
import { InfoTooltip } from '../wizard/InfoTooltip'
import {
  WizardStepBar,
  resolveWizardTopBanner,
  type WizardStep,
  type WizardStepItem,
} from '../wizard/WizardStepBar'
import { getPatchController, useWizardPatch, type PatchBrushTool, type Step3Mode } from '../wizard/patchStore'
import { useWizardFlattenBottom } from '../wizard/flattenBottomStore'
import { getRotateController, useWizardRotate } from '../wizard/rotateGizmoStore'
import { useWizardSplitCompare } from '../wizard/splitCompareStore'
import {
  beginInternalScanSwap,
  endInternalScanSwap,
  getBeforeDecimateSnapshot,
  getBeforeRepairSnapshot,
  getHoleRepairController,
  getLastRepairedStl,
  getRepairUndoCount,
  isInternalScanSwap,
  popRepairUndoSnapshot,
  pushRepairUndoSnapshot,
  setBeforeDecimateSnapshot,
  setBeforeRepairSnapshot,
  setLastRepairedStl,
  useWizardHoleRepair,
  type HoleBrushTool,
  type HoleRepairMode,
} from '../wizard/holeRepairStore'
import { estimateDecimateCellSize } from '../wizard/meshDecimate'

/** 超過此三角面數時提示新手進行一鍵瘦身 */
const HIGH_TRI_THRESHOLD = 300_000
/** 步驟 1 預設情境降面目標三角面數（CAD 逆向推薦：15 萬面） */
const DEFAULT_REDUCE_TRIANGLES = 150_000
/** 步驟 1 情境降面檔位預設表 */
const REDUCE_PRESETS = [
  {
    id: 'light',
    labelKey: 'coord.wiz.presetLightLabel',
    subKey: 'coord.wiz.presetLightSub',
    target: 50_000,
    tooltipKey: 'coord.wiz.presetLightTip',
  },
  {
    id: 'cad',
    labelKey: 'coord.wiz.presetCadLabel',
    subKey: 'coord.wiz.presetCadSub',
    target: 150_000,
    tooltipKey: 'coord.wiz.presetCadTip',
  },
  {
    id: 'detail',
    labelKey: 'coord.wiz.presetDetailLabel',
    subKey: 'coord.wiz.presetDetailSub',
    target: 400_000,
    tooltipKey: 'coord.wiz.presetDetailTip',
  },
] as const

type OriginPreset = 'bottom-center' | 'bbox-center' | 'min-corner'

const ORIGIN_PRESETS: readonly {
  id: OriginPreset
  labelKey: string
  recommended?: boolean
  tooltipKey: string
}[] = [
  {
    id: 'bottom-center',
    labelKey: 'coord.wiz.originBottomLabel',
    recommended: true,
    tooltipKey: 'coord.wiz.originBottomTip',
  },
  {
    id: 'bbox-center',
    labelKey: 'coord.wiz.originBboxLabel',
    tooltipKey: 'coord.wiz.originBboxTip',
  },
  {
    id: 'min-corner',
    labelKey: 'coord.wiz.originMinLabel',
    tooltipKey: 'coord.wiz.originMinTip',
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
const round1 = (v: number): number => {
  const r = Math.round(v * 10) / 10
  return Object.is(r, -0) ? 0 : r
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

/** 預設收合的「進階參數微調」極簡摺疊區塊 */
function AdvancedParams({
  label,
  testId,
  children,
}: {
  label?: string
  testId?: string
  children: ReactNode
}) {
  const { t } = useT()
  const [expanded, setExpanded] = useState(false)
  return (
    <div className="wizard-adv" data-test={testId}>
      <button
        type="button"
        className={expanded ? 'wizard-adv-toggle open' : 'wizard-adv-toggle'}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span>{label ?? t('coord.wiz.advOptions')}</span>
        <span className="wizard-adv-caret" aria-hidden="true">
          {expanded ? t('coord.common.collapse') : t('coord.common.expand')}
        </span>
      </button>
      {expanded && <div className="wizard-adv-body">{children}</div>}
    </div>
  )
}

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
  onCancelPickBaseFace,
  onDeleteSection,
  onConfirmSection,
  onCancelSection,
  onExportStl,
  onExportDxf,
}: NoviceWizardProps) {
  const [open, setOpen] = useState(readWizardOpen)
  const [activeStep, setActiveStep] = useState<WizardStep>(1)
  const [step1Acted, setStep1Acted] = useState(false)
  const [step2Acted, setStep2Acted] = useState(false)
  const [step4Exported, setStep4Exported] = useState(false)
  const [running, setRunning] = useState<'reduce' | 'repair' | 'restore' | 'align' | 'origin' | 'rotate' | 'shadow' | 'addSlice' | 'batchSlice' | 'fit' | null>(null)
  const [note, setNote] = useState<{ step: 1 | 2 | 3 | 4; text: string; kind: 'ok' | 'err' } | null>(null)
  /** 步驟 1 降面目標三角面數（預設 CAD 逆向推薦 15 萬面） */
  const { lang, t } = useT()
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
  const wizardBodyRef = useRef<HTMLDivElement>(null)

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
  const hiddenEditedIds = useWizardSections((s) => s.hiddenEditedIds)
  const uncheckedIds = useWizardSections((s) => s.uncheckedIds)
  const editingSectionId = useWizardSections((s) => s.editingSectionId)
  const openEditor = useWizardSections((s) => s.openEditor)
  const closeEditor = useWizardSections((s) => s.closeEditor)
  const saveEdited = useWizardSections((s) => s.saveEdited)
  const toggleEditedVisible = useWizardSections((s) => s.toggleEditedVisible)
  const toggleChecked = useWizardSections((s) => s.toggleChecked)
  const setAllChecked = useWizardSections((s) => s.setAllChecked)
  const pruneMissing = useWizardSections((s) => s.pruneMissing)
  const resetWizardSections = useWizardSections((s) => s.resetAll)
  const exportCurveMode = useWizardSections((s) => s.exportCurveMode)
  const splineToleranceMm = useWizardSections((s) => s.splineToleranceMm)
  const sharpToleranceMm = useWizardSections((s) => s.sharpToleranceMm)
  const setExportCurveMode = useWizardSections((s) => s.setExportCurveMode)
  const setSplineToleranceMm = useWizardSections((s) => s.setSplineToleranceMm)
  const setSharpToleranceMm = useWizardSections((s) => s.setSharpToleranceMm)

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
  const patchNurbsDiag = useWizardPatch((s) => s.nurbsDiagnostics)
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
  const holeTakeoffRadiusMm = useWizardHoleRepair((s) => s.takeoffRadiusMm)
  const holeWandAngleDeg = useWizardHoleRepair((s) => s.wandAngleDeg)
  const holeBrushSelectedCount = useWizardHoleRepair((s) => s.brushSelectedCount)
  const smoothRadiusMm = useWizardHoleRepair((s) => s.smoothRadiusMm)
  const smoothStrength = useWizardHoleRepair((s) => s.smoothStrength)
  const smoothTaubin = useWizardHoleRepair((s) => s.smoothTaubin)
  const smoothUndoCount = useWizardHoleRepair((s) => s.smoothUndoCount)
  const smoothLockedCount = useWizardHoleRepair((s) => s.smoothLockedCount)
  const cropDirection = useWizardHoleRepair((s) => s.cropDirection)
  const cropSelectThrough = useWizardHoleRepair((s) => s.cropSelectThrough)
  const cropRemoveIslands = useWizardHoleRepair((s) => s.cropRemoveIslands)
  const cropSelectedCount = useWizardHoleRepair((s) => s.cropSelectedCount)
  const cropPolygonClosed = useWizardHoleRepair((s) => s.cropPolygonClosed)
  const holeHasSnapshot = useWizardHoleRepair((s) => s.hasSnapshot)
  const holeSnapshotKind = useWizardHoleRepair((s) => s.snapshotKind)
  const holeHasRepairedStl = useWizardHoleRepair((s) => s.hasRepairedStl)
  const hasDecimateSnapshot = useWizardHoleRepair((s) => s.hasDecimateSnapshot)
  const meshSurfaceAreaMm2 = useWizardHoleRepair((s) => s.meshSurfaceAreaMm2)
  const setHoleMode = useWizardHoleRepair((s) => s.setMode)
  const setHoleErodeRings = useWizardHoleRepair((s) => s.setErodeRings)
  const setHoleMaxDiaMm = useWizardHoleRepair((s) => s.setMaxHoleDiameterMm)
  const setHoleSmoothFill = useWizardHoleRepair((s) => s.setSmoothFill)
  const setHoleBrushTool = useWizardHoleRepair((s) => s.setBrushTool)
  const setHoleBrushRadiusMm = useWizardHoleRepair((s) => s.setBrushRadiusMm)
  const setHoleTakeoffRadiusMm = useWizardHoleRepair((s) => s.setTakeoffRadiusMm)
  const setHoleWandAngleDeg = useWizardHoleRepair((s) => s.setWandAngleDeg)
  const setSmoothRadiusMm = useWizardHoleRepair((s) => s.setSmoothRadiusMm)
  const setSmoothStrength = useWizardHoleRepair((s) => s.setSmoothStrength)
  const setSmoothTaubin = useWizardHoleRepair((s) => s.setSmoothTaubin)
  const setCropDirection = useWizardHoleRepair((s) => s.setCropDirection)
  const setCropSelectThrough = useWizardHoleRepair((s) => s.setCropSelectThrough)
  const setCropRemoveIslands = useWizardHoleRepair((s) => s.setCropRemoveIslands)
  const requestCropReset = useWizardHoleRepair((s) => s.requestCropReset)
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

  // 同步目前精靈步驟至分割對比 Store，供視口底部工具列判斷顯示時機
  useEffect(() => {
    useWizardSplitCompare.getState().setWizardStep(activeStep)
  }, [activeStep])

  // 元件卸載（例如切換至進階後處理）時關閉 2D 剖面細修彈窗與分割對比，不殘留任何覆蓋層與鍵盤監聽
  useEffect(() => {
    return () => {
      if (useWizardSections.getState().editingSectionId !== null) {
        useWizardSections.getState().closeEditor()
      }
      if (useWizardSplitCompare.getState().active) {
        useWizardSplitCompare.getState().reset()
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
      setStep1Acted(false)
      setStep2Acted(false)
      setStep4Exported(false)
      setReduceTarget(DEFAULT_REDUCE_TRIANGLES)
      resetHoleAllForNewFile()
      getHoleRepairController()?.clearHoleOverlay()
      getHoleRepairController()?.clearBrushSelection()
    }
  }, [fileName, resetWizardSections, resetPatchSelection, resetHoleTransient, resetHoleAllForNewFile])

  // 模型載入或面數變動當下立即計算並快取實際總表面積，讓步驟 1 滑桿即時顯示預估細節精度
  useEffect(() => {
    if (!hasScan) {
      useWizardHoleRepair.getState().setMeshSurfaceAreaMm2(0)
      return
    }
    const sync = () => {
      const area = getHoleRepairController()?.getSurfaceAreaMm2() ?? 0
      return area > 0
    }
    if (sync()) return
    const rafId = window.requestAnimationFrame(() => {
      sync()
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [hasScan, fileName, triangleCount])

  // 同步「點面放平底面」圖層操作結果至步驟 2 訊息列
  useEffect(() => {
    if (!flattenFeedback) return
    if (flattenFeedback.kind === 'ok') setStep2Acted(true)
    setNote({ step: 2, kind: flattenFeedback.kind, text: flattenFeedback.text })
  }, [flattenFeedback])

  // 模型載入、重新擺正或切換切片軸向後，自動將預設切面位置置於該軸正中央
  useEffect(() => {
    if (!hasScan) return
    setSliceOffsetMm(round1((axisRange.min + axisRange.max) / 2))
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

  // 檢查外掛工作區是否可用（不直接 import plugins/，遵守外掛邊界）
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

  /** 切換步驟、開啟步驟 2 旋轉／放平或離開精靈前，統一安全退出所有 3D 互動工具並清空頂部浮動提示條 */
  const exitInteractive3DModes = (opts?: { keepTakeoff?: boolean }) => {
    if (pickingBaseFace) onCancelPickBaseFace()
    cancelFlattenBottom()
    cancelInteractiveRotate()
    const holeState = useWizardHoleRepair.getState()
    if (holeState.mode === 'smooth') {
      getHoleRepairController()?.cancelSmoothSession()
      holeState.setMode('auto')
    } else if (holeState.mode === 'takeoff' && !opts?.keepTakeoff) {
      getHoleRepairController()?.clearBrushSelection()
      holeState.setMode('auto')
    } else if (holeState.mode === 'crop') {
      getHoleRepairController()?.clearPolygonCrop()
      holeState.setMode('auto')
    }
    if (useWizardHoleRepair.getState().brushTool !== 'off') {
      useWizardHoleRepair.getState().setBrushTool('off')
    }
    getHoleRepairController()?.clearHoleOverlay()
    if (useWizardPatch.getState().brushTool !== 'off') {
      useWizardPatch.getState().setBrushTool('off')
    }
    getPatchController()?.hidePreview()
    if (useWizardSplitCompare.getState().active) {
      useWizardSplitCompare.getState().reset()
    }
    if (useStore.getState().sectionDraft) onCancelSection()
  }

  /** 由步驟 4 快捷入口切換至「進階後處理」並開啟對應工作區分頁（完整保留已載入與已擺正模型狀態） */
  const handleEnterPostProcess = (targetWorkspace: Workspace) => {
    exitInteractive3DModes()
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

  /** 統一步驟切換入口（中上方膠囊列、左側底部上下步、收合側列與頂部匯出跳轉皆經由此處） */
  const goToStep = (step: WizardStep, opts?: { expand?: boolean }) => {
    if (step !== activeStep) {
      if (activeStep === 3) flushPatchNumericInputs()
      exitInteractive3DModes()
      setActiveStep(step)
      requestAnimationFrame(() => {
        wizardBodyRef.current?.scrollTo({ top: 0 })
      })
    }
    if (opts?.expand && !open) {
      setOpen(true)
      writeWizardOpen(true)
    }
  }

  const goToStepRef = useRef(goToStep)
  goToStepRef.current = goToStep

  useEffect(() => {
    const onJump = (e: Event) => {
      const step = (e as CustomEvent<number>).detail
      if (step === 1 || step === 2 || step === 3 || step === 4) {
        goToStepRef.current(step, { expand: true })
      }
    }
    window.addEventListener('scantool:wizard-jump', onJump)
    return () => window.removeEventListener('scantool:wizard-jump', onJump)
  }, [])

  /** 執行需要乾淨編輯狀態的指令前，先安全退出所有 3D 互動工具並關閉尚未送出的草稿框 */
  const closeOpenEditors = (opts?: { keepTakeoff?: boolean }) => {
    exitInteractive3DModes(opts)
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

  /** 步驟 1：以實際總表面積推算網格邊長執行降面，並保存降面前快照供一鍵還原 */
  const handleOneClickReduce = async (targetTriangles = reduceTarget) => {
    if (!hasScan || busy) return
    if (triangleCount <= targetTriangles) {
      setNote({
        step: 1,
        kind: 'ok',
        text: t('coord.wiz.msgAlreadyBelow', {
          cur: triangleCount.toLocaleString('en-US'),
          target: targetTriangles.toLocaleString('en-US'),
        }),
      })
      return
    }
    const ctrl = getHoleRepairController()
    if (!ctrl) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgViewportNotReady') })
      return
    }
    setNote(null)
    setRunning('reduce')
    try {
      closeOpenEditors()
      const out = ctrl.runSurfaceAreaDecimate(
        targetTriangles,
        exportStem(fileName ?? undefined),
        fileName || 'scan.stl',
      )
      if (!getBeforeDecimateSnapshot()) {
        setBeforeDecimateSnapshot(out.snapshot)
      }
      beginInternalScanSwap()
      try {
        await onReplaceScan(out.file)
      } finally {
        endInternalScanSwap()
      }
      setStep1Acted(true)
      const after = useStore.getState().triangleCount
      setNote({
        step: 1,
        kind: 'ok',
        // units-ok: 步驟 1 降面細節精度固定以 mm 顯示
        text: t('coord.wiz.msgReduceDone', {
          after: after.toLocaleString('en-US'),
          cell: out.cellSize.toFixed(2),
        }),
      })
    } catch (e) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgReduceFail', { err: errText(e) }) })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 1：一鍵還原降面前模型 */
  const handleRestoreBeforeDecimate = async () => {
    const snap = getBeforeDecimateSnapshot()
    if (!snap || busy) return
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
      setBeforeDecimateSnapshot(null)
      const after = useStore.getState().triangleCount
      setNote({
        step: 1,
        kind: 'ok',
        text: t('coord.wiz.msgRestoreDecimateDone', { after: after.toLocaleString('en-US') }),
      })
    } catch (e) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgRestoreFail', { err: errText(e) }) })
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

  /** 步驟 1（智慧破洞修補）：切換自動補洞、多邊形裁切、抹除重鋪或局部平滑 */
  const handleSelectHoleMode = (nextMode: HoleRepairMode) => {
    if (nextMode === holeMode) return
    setNote(null)
    if (holeMode === 'smooth' && nextMode !== 'smooth') {
      getHoleRepairController()?.cancelSmoothSession()
    }
    if (holeMode === 'crop' && nextMode !== 'crop') {
      getHoleRepairController()?.clearPolygonCrop()
    }
    if (holeMode === 'takeoff' && nextMode !== 'takeoff') {
      getHoleRepairController()?.clearBrushSelection()
    }
    if (nextMode === 'smooth' || nextMode === 'crop' || nextMode === 'takeoff') {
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

  /** 步驟 1（多邊形裁切）：清除目前多邊形與預覽高亮 */
  const handleResetPolygonCrop = () => {
    if (busy) return
    setNote(null)
    getHoleRepairController()?.clearPolygonCrop()
    requestCropReset()
  }

  /** 步驟 1（多邊形裁切）：執行裁切（可選自動清孤島與自動封口） */
  const handleExecutePolygonCrop = async (autoCap: boolean) => {
    if (!hasScan || busy) return
    const ctrl = getHoleRepairController()
    if (!ctrl) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgLayerNotReady') })
      return
    }
    if (cropSelectedCount <= 0) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgCropNeedPoly') })
      return
    }
    setNote(null)
    setRunning('repair')
    try {
      const origName = fileName ?? 'scan.stl'
      await new Promise<void>((resolve) => setTimeout(resolve, 16))
      const out = ctrl.executePolygonCrop(autoCap, exportStem(), origName)
      setBeforeRepairSnapshot(out.snapshot, 'repair')
      setLastRepairedStl({ fileName: out.file.name, stlBytes: out.stlBytes })

      beginInternalScanSwap()
      try {
        await onReplaceScan(out.file)
      } finally {
        endInternalScanSwap()
      }
      requestCropReset()
      setStep1Acted(true)
      const islandPart =
        out.removedIslands > 0 ? t('coord.wiz.msgCropIslands', { count: out.removedIslands }) : ''
      const capPart = autoCap
        ? t('coord.wiz.msgCropCap', { loops: out.filledLoops, added: out.addedTriangles })
        : t('coord.wiz.msgCropOpen')
      setNote({
        step: 1,
        kind: 'ok',
        text: t('coord.wiz.msgCropDone', {
          removed: out.removedTriangles.toLocaleString('en-US'),
          islandPart,
          capPart,
          remain: out.triangleCount.toLocaleString('en-US'),
        }),
      })
    } catch (e) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgCropFail', { err: errText(e) }) })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 1（模式 C 局部平滑筆刷）：復原上一筆平滑筆劃 */
  const handleUndoSmoothStroke = () => {
    if (busy) return
    setNote(null)
    const ok = getHoleRepairController()?.undoSmoothStroke()
    if (!ok) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgSmoothNoUndo') })
    }
  }

  /** 步驟 1（模式 C 局部平滑筆刷）：取消放棄平滑預覽並還原原網格顯示 */
  const handleCancelSmoothBrush = () => {
    if (busy) return
    setNote(null)
    getHoleRepairController()?.cancelSmoothSession()
    setHoleMode('auto')
    setNote({ step: 1, kind: 'ok', text: t('coord.wiz.msgSmoothCanceled') })
  }

  /** 步驟 1（模式 C 局部平滑筆刷）：將平滑後的預覽網格轉為 Binary STL 寫回主場景並保留快照 */
  const handleApplySmoothResult = async () => {
    if (!hasScan || busy) return
    const ctrl = getHoleRepairController()
    if (!ctrl) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgLayerNotReady') })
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
      setStep1Acted(true)
      setHoleMode('auto')
      setNote({
        step: 1,
        kind: 'ok',
        text: t('coord.wiz.msgSmoothApplied', {
          strokes: out.strokeCount,
          tris: out.triangleCount.toLocaleString('en-US'),
        }),
      })
    } catch (e) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgSmoothFail', { err: errText(e) }) })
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
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgLayerNotReady') })
      return
    }
    try {
      const res = ctrl.scanHoles()
      if (res.total === 0) {
        setNote({ step: 1, kind: 'ok', text: t('coord.wiz.msgScanHolesNone') })
      } else {
        const fillable = res.loops.filter((lp) => lp.diameterMm <= holeMaxDiaMm).length
        setNote({
          step: 1,
          kind: 'ok',
          text: t('coord.wiz.msgScanHolesFound', { total: res.total, fillable }),
        })
      }
    } catch (e) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgScanHolesFail', { err: errText(e) }) })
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
                ? t('coord.wiz.msgRepairAllLarge', { count: out.skippedLargeLoops })
                : t('coord.wiz.msgRepairNoHoles')
              : t('coord.wiz.msgBrushNoBoundary'),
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
      setStep1Acted(true)

      const skippedNote =
        out.skippedLargeLoops > 0
          ? t('coord.wiz.msgRepairSkippedLarge', { count: out.skippedLargeLoops })
          : ''
      const modeName = kind === 'auto' ? t('coord.wiz.modeAutoRepairName') : t('coord.wiz.modeBrushRepairName')
      setNote({
        step: 1,
        kind: 'ok',
        text: t('coord.wiz.msgRepairDone', {
          mode: modeName,
          loops: out.filledLoops,
          removed: out.removedTriangles.toLocaleString('en-US'),
          added: out.addedTriangles.toLocaleString('en-US'),
          total: out.triangleCount.toLocaleString('en-US'),
          skippedNote,
        }),
      })
    } catch (e) {
      const modeName = kind === 'auto' ? t('coord.wiz.modeAutoRepairName') : t('coord.wiz.modeBrushRepairName')
      setNote({
        step: 1,
        kind: 'err',
        text: t('coord.wiz.msgRepairFail', { mode: modeName, err: errText(e) }),
      })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 1（模式 A）：一鍵啃邊並補洞 */
  const handleAutoHoleRepair = () => {
    const ctrl = getHoleRepairController()
    if (!ctrl) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgLayerNotReady') })
      return
    }
    const origName = fileName ?? 'scan.stl'
    void applyRepairOutput('auto', () => ctrl.runAutoRepair(exportStem(), origName))
  }

  /** 步驟 1（模式 B）：抹除並平滑重鋪 */
  const handleBrushHoleRepair = () => {
    const ctrl = getHoleRepairController()
    if (!ctrl) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgLayerNotReady') })
      return
    }
    const origName = fileName ?? 'scan.stl'
    void applyRepairOutput('brush', () => ctrl.runBrushRepair(exportStem(), origName))
  }

  /** 步驟 1（抹除特徵 Take off）：一鍵執行刪選區→啃邊 1 圈→自動補洞→局部 Taubin 平滑 */
  const handleTakeoffEraseAndFill = async () => {
    if (!hasScan || busy) return
    const ctrl = getHoleRepairController()
    if (!ctrl) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgLayerNotReady') })
      return
    }
    setNote(null)
    setRunning('repair')
    try {
      // 保留目前抹除特徵的 3D 筆刷選區與模式，避免在 runTakeoffRepair 讀取前被清空
      closeOpenEditors({ keepTakeoff: true })
      await new Promise<void>((resolve) => setTimeout(resolve, 16))
      const origName = fileName ?? 'scan.stl'
      const out = ctrl.runTakeoffRepair(exportStem(), origName)
      if (out.filledLoops === 0 && out.removedTriangles === 0) {
        setNote({
          step: 1,
          kind: 'err',
          text: t('coord.wiz.msgTakeoffNoBoundary'),
        })
        return
      }

      pushRepairUndoSnapshot(out.snapshot)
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
      setStep1Acted(true)
      setNote({
        step: 1,
        kind: 'ok',
        text: t('coord.wiz.msgTakeoffDone'),
      })
    } catch (e) {
      setNote({
        step: 1,
        kind: 'err',
        text: t('coord.wiz.msgTakeoffFail', { err: errText(e) }),
      })
    } finally {
      setRunning(null)
    }
  }

  // 步驟 1 監聽 Ctrl+Z / Cmd+Z，一步退回最近一次「抹除特徵」修補
  useEffect(() => {
    if (!hasScan || activeStep !== 1 || holeMode === 'smooth') return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
      if (e.key.toLowerCase() !== 'z') return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (busy || getRepairUndoCount() === 0) return
      const snap = popRepairUndoSnapshot()
      if (!snap) return
      e.preventDefault()
      e.stopPropagation()
      void (async () => {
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
          setNote({
            step: 1,
            kind: 'ok',
            text: tStatic('coord.wiz.msgTakeoffUndoDone'),
          })
        } catch (err) {
          setNote({
            step: 1,
            kind: 'err',
            text: tStatic('coord.wiz.msgUndoFail', { err: errText(err) }),
          })
        } finally {
          setRunning(null)
        }
      })()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [hasScan, activeStep, holeMode, busy, onReplaceScan])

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
        text: t('coord.wiz.msgRestoreRepairDone', { name: snap.fileName }),
      })
    } catch (e) {
      setNote({ step: 1, kind: 'err', text: t('coord.wiz.msgRestoreFail', { err: errText(e) }) })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 1：直接匯出修補後 Binary STL */
  const handleExportRepairedStl = () => {
    const rep = getLastRepairedStl()
    if (!rep) return
    setNote(null)
    const msg = t('coord.wiz.msgExportRepairedStl', { name: rep.fileName })
    saveBuilt({
      name: rep.fileName,
      mimeType: 'application/octet-stream',
      bytes: rep.stlBytes,
      status: msg,
    })
    setStep4Exported(true)
    setNote({
      step: 1,
      kind: 'ok',
      text: msg,
    })
  }

  /** 步驟 1：一鍵翻轉全部三角面法線（呼叫原版網格工具 mesh.flip_normals + mesh.use_edited，不重置相機視角） */
  const handleFlipNormals = async () => {
    if (!hasScan || busy) return
    setNote(null)
    setRunning('repair')
    try {
      closeOpenEditors()
      await runCommand('mesh.flip_normals', {})
      await runCommand('mesh.use_edited', {})
      const msg = t('coord.wiz.msgFlippedNormals')
      useStore.getState().setStatus(msg)
      setNote({ step: 1, kind: 'ok', text: msg })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setNote({ step: 1, kind: 'err', text: msg })
    } finally {
      setRunning(null)
    }
  }

  /** 步驟 2：一鍵自動擺正零件（呼叫現有 align.auto） */
  const handleAutoAlign = async () => {
    if (!hasScan || busy) return
    setNote(null)
    setRunning('align')
    try {
      closeOpenEditors()
      await runCommand('align.auto', {})
      setStep2Acted(true)
      setNote({ step: 2, kind: 'ok', text: t('coord.wiz.msgAutoAlignDone') })
    } catch (e) {
      setNote({ step: 2, kind: 'err', text: t('coord.wiz.msgAutoAlignFail', { err: errText(e) }) })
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
      setNote({ step: 2, kind: 'err', text: t('coord.wiz.msgBoundsNotReady') })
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
      label = t('coord.wiz.originBottomName')
    } else if (preset === 'bbox-center') {
      tx = -cx
      ty = -cy
      tz = -cz
      label = t('coord.wiz.originBboxName')
    } else {
      tx = -scanBounds.x.min
      ty = -scanBounds.y.min
      tz = -scanBounds.z.min
      label = t('coord.wiz.originMinName')
    }

    if (Math.hypot(tx, ty, tz) < 1e-4) {
      setStep2Acted(true)
      setNote({ step: 2, kind: 'ok', text: t('coord.wiz.msgOriginAlready', { label }) })
      return
    }

    setRunning('origin')
    try {
      closeOpenEditors()
      await onApplyManual(manualRigid([tx, ty, tz], [0, 0, 0]))
      setStep2Acted(true)
      setNote({
        step: 2,
        kind: 'ok',
        text: t('coord.wiz.msgOriginDone', { label }),
      })
    } catch (e) {
      setNote({ step: 2, kind: 'err', text: t('coord.wiz.msgOriginFail', { err: errText(e) }) })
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
      setStep2Acted(true)
      const sign = deg > 0 ? '+' : ''
      setNote({
        step: 2,
        kind: 'ok',
        text: t('coord.wiz.msgRotDone', { axis, angle: `${sign}${Number(deg.toFixed(1))}` }),
      })
    } catch (e) {
      setNote({ step: 2, kind: 'err', text: t('coord.wiz.msgRotFail', { err: errText(e) }) })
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
      b && b.max > b.min + 1e-4 ? round1((b.min + b.max) / 2) : round1(modelCenter[idx] + span * 0)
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
      const baseName =
        sliceAxis === 'Z'
          ? t('common.shadowOutline')
          : t('coord.wiz.shadowOutlineAxis', { axis: sliceAxis })
      const name = uniqueSectionName(baseName)
      const res = (await runCommand('section.cut', {
        across: AXIS_ACROSS[sliceAxis],
        kind: 'shadow',
        play: currentPlay,
        name,
      })) as { section?: { name?: string } } | undefined
      const label = displaySectionName(res?.section?.name ?? name, lang)
      setNote({
        step: 3,
        kind: 'ok',
        text: t('coord.wiz.msgShadowAdded', {
          label,
          axis: sliceAxis,
          play: len.fmt(currentPlay, 2),
        }),
      })
    } catch (e) {
      setNote({ step: 3, kind: 'err', text: t('coord.wiz.msgShadowFail', { err: errText(e) }) })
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
          text: t('coord.wiz.msgSliceAdded', { name: secName }),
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
        text: t('coord.wiz.msgSliceAdded', { name: secName }),
      })
    } catch (e) {
      setNote({
        step: 3,
        kind: 'err',
        text: t('coord.wiz.msgSliceFail', { axis: sliceAxis, err: errText(e) }),
      })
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
      setNote({ step: 3, kind: 'err', text: t('coord.wiz.msgLayerNotReady') })
      return
    }
    try {
      const res = ctrl.previewSolid()
      setNote({
        step: 3,
        kind: 'ok',
        text: t('coord.wiz.msgPatchPreviewDone', {
          total: res.totalTriangles.toLocaleString('en-US'),
          top: res.topTriangles.toLocaleString('en-US'),
          bottom: res.bottomTriangles.toLocaleString('en-US'),
          side: res.sideTriangles.toLocaleString('en-US'),
          status: res.watertight
            ? t('coord.wiz.msgPatchWatertightOk')
            : t('coord.wiz.msgPatchWatertightRetry'),
        }),
      })
    } catch (e) {
      setNote({ step: 3, kind: 'err', text: t('coord.wiz.msgPatchPreviewFail', { err: errText(e) }) })
    }
  }

  /** 步驟 4（模組 3）：匯出同座標系水密貼合塊 Binary STL */
  const handleExportPatchStl = () => {
    if (!hasScan || busy) return
    setNote(null)
    flushPatchNumericInputs()
    const ctrl = getPatchController()
    if (!ctrl) {
      setNote({ step: 4, kind: 'err', text: t('coord.wiz.msgLayerNotReady') })
      return
    }
    try {
      const built = ctrl.exportStl(exportStem())
      saveBuilt(built)
      setStep4Exported(true)
      setNote({
        step: 4,
        kind: 'ok',
        text: t('coord.wiz.msgPatchStlDone', { name: built.name }),
      })
    } catch (e) {
      setNote({ step: 4, kind: 'err', text: t('coord.wiz.msgPatchStlFail', { err: errText(e) }) })
    }
  }

  /** 步驟 4（模組 3）：匯出 Shapr3D 專用 NURBS 貼合曲面 IGES（Entity 128） */
  const handleExportPatchIges = () => {
    if (!hasScan || busy) return
    setNote(null)
    flushPatchNumericInputs()
    const ctrl = getPatchController()
    if (!ctrl) {
      setNote({ step: 4, kind: 'err', text: t('coord.wiz.msgLayerNotReady') })
      return
    }
    try {
      const built = ctrl.exportNurbsIges(exportStem())
      saveBuilt(built)
      setStep4Exported(true)
      setNote({
        step: 4,
        kind: 'ok',
        text: t('coord.wiz.msgPatchIgesDone', {
          name: built.name,
          res: patchSurfaceResolution,
        }),
      })
    } catch (e) {
      setNote({ step: 4, kind: 'err', text: t('coord.wiz.msgPatchIgesFail', { err: errText(e) }) })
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
        setNote({ step: 4, kind: 'err', text: t('coord.wiz.msgNoValidExportSegs') })
        return
      }
      const result = buildMultiLayerDxf(layers, {
        curveMode: exportCurveMode,
        splineToleranceMm,
        sharpToleranceMm,
      })
      const fileNameOut = `${exportStem()}-multilayer.dxf`
      const modeDesc =
        exportCurveMode === 'spline'
          ? t('coord.wiz.dxfModeSpline', {
              count: result.splineCount,
              tol: len.fmt(splineToleranceMm, 2),
            })
          : exportCurveMode === 'sharp'
            ? sharpToleranceMm <= 0
              ? t('coord.wiz.dxfModeSharpRaw', { count: result.simplifiedLineCount })
              : t('coord.wiz.dxfModeSharpSimplified', {
                  raw: result.rawLineCount,
                  simplified: result.simplifiedLineCount,
                })
            : t('coord.wiz.dxfModeRaw')
      saveBuilt({
        name: fileNameOut,
        mimeType: 'application/dxf',
        bytes: textBytes(result.dxf),
        status: t('coord.wiz.msgMultiDxfStatus', {
          name: fileNameOut,
          layers: result.layerCount,
          entities: result.entityCount,
          modeDesc,
        }),
      })
      setStep4Exported(true)
      setNote({
        step: 4,
        kind: 'ok',
        text: t('coord.wiz.msgMultiDxfNote', {
          name: fileNameOut,
          layers: result.layerCount,
          modeDesc,
          layerNames: result.layerNames.join(t('coord.common.listSep')),
        }),
      })
    } catch (e) {
      setNote({ step: 4, kind: 'err', text: t('coord.wiz.msgMultiDxfFail', { err: errText(e) }) })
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
        setNote({ step: 4, kind: 'err', text: t('coord.wiz.msgNoValidExportSegs') })
        return
      }
      const fileNameOut = `${exportStem()}-3d-sections.igs`
      const result = buildMultiLayerIges(layers, fileNameOut, {
        curveMode: exportCurveMode,
        splineToleranceMm,
        sharpToleranceMm,
      })
      const okMsg =
        exportCurveMode === 'spline'
          ? t('coord.wiz.msgIgesSpline', {
              layers: result.layerCount,
              splines: result.splineCount,
            })
          : exportCurveMode === 'sharp'
            ? t('coord.wiz.msgIgesSharp', {
                layers: result.layerCount,
                raw: result.rawLineCount,
                simplified: result.simplifiedLineCount,
              })
            : t('coord.wiz.msgIgesRaw', {
                layers: result.layerCount,
                entities: result.entityCount,
              })
      saveBuilt({
        name: fileNameOut,
        mimeType: 'model/iges',
        bytes: textBytes(result.iges),
        status: okMsg,
      })
      setStep4Exported(true)
      setNote({
        step: 4,
        kind: 'ok',
        text: okMsg,
      })
    } catch (e) {
      setNote({ step: 4, kind: 'err', text: t('coord.wiz.msgIgesFail', { err: errText(e) }) })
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
      setNote({ step: 4, kind: 'err', text: t('coord.wiz.msgNo2dContour') })
      return
    }
    setStep4Exported(true)
    onExportDxf()
  }

  /** 步驟 4：匯出擺正後 STL 並記錄已匯出狀態 */
  const handleExportStlClick = () => {
    if (!hasScan || busy) return
    setStep4Exported(true)
    onExportStl()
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

  // 智慧亮綠燈完成判定（與中上方四步驟膠囊列及收合側列共用）
  const holeFillableCount = holeLoops.filter((lp) => lp.diameterMm <= holeMaxDiaMm).length
  const step1Done =
    hasScan &&
    (step1Acted || holeHasRepairedStl || (!highPoly && (!holeScanned || holeFillableCount === 0)))
  const step1Warn = hasScan && !step1Done && (highPoly || (holeScanned && holeFillableCount > 0))
  const step2Done = hasScan && (Boolean(appliedAlignment) || step2Acted)
  const step3Done = hasScan && (sections.length > 0 || patchSelectedCount > 0)
  const step4Done = hasScan && step4Exported

  const wizardSteps: readonly WizardStepItem[] = [
    { num: 1, label: t('coord.wiz.ui_001'), done: step1Done, warn: step1Warn },
    { num: 2, label: t('coord.wiz.ui_002'), done: step2Done },
    { num: 3, label: t('coord.wiz.ui_003'), done: step3Done },
    { num: 4, label: t('coord.wiz.ui_004'), done: step4Done },
  ]

  const topBanner = resolveWizardTopBanner({
    lang,
    flattenActive,
    flattenCommitting,
    onCancelFlatten: cancelFlattenBottom,
    pickingBaseFace,
    onCancelPickBaseFace,
    holePanelOpen,
    holeMode,
    holeBrushTool,
    onExitPolygonCrop: () => {
      getHoleRepairController()?.clearPolygonCrop()
      setHoleMode('auto')
    },
    onCancelSmooth: cancelSmoothBrush,
    onExitTakeoff: () => {
      getHoleRepairController()?.clearBrushSelection()
      setHoleMode('auto')
    },
    onStopHoleBrush: () => setHoleBrushTool('off'),
    step3Mode,
    patchBrushTool,
    onStopPatchBrush: () => setPatchBrushTool('off'),
  })

  // 收合狀態：畫布中上方四步驟膠囊列保持可見，左上角顯示極簡展開／步驟膠囊列
  if (!open) {
    const railSteps: {
      num: WizardStep
      title: string
      done: boolean
      warn?: boolean
      icon: ReactNode
    }[] = [
      {
        num: 1,
        title: t('coord.wiz.ui_005'),
        done: step1Done,
        warn: step1Warn,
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
        title: t('coord.wiz.ui_006'),
        done: step2Done,
        icon: (
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 2.5V13.5M2.5 8H13.5" />
            <circle cx="8" cy="8" r="2.2" />
          </svg>
        ),
      },
      {
        num: 3,
        title: t('coord.wiz.ui_007'),
        done: step3Done,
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
        title: t('coord.wiz.ui_008'),
        done: step4Done,
        icon: (
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 2.5V10.5M5 7.5L8 10.5L11 7.5" />
            <path d="M3 12.5H13" />
          </svg>
        ),
      },
    ]
    return (
      <>
        <WizardStepBar
          steps={wizardSteps}
          activeStep={activeStep}
          onSelectStep={(step) => goToStep(step, { expand: true })}
          banner={topBanner}
        />
        <aside className="wizard-rail" data-test="novice-wizard-rail" aria-label={t('coord.wiz.ui_009')}>
          {railSteps.map((st) => (
            <button
              key={st.num}
              type="button"
              className={`wizard-rail-step${st.num === activeStep ? ' active' : ''}${st.done ? ' done' : ''}${!st.done && st.warn ? ' warn' : ''}`}
              data-test={st.num === 1 ? 'wizard-expand' : `wizard-rail-step-${st.num}`}
              onClick={() => goToStep(st.num, { expand: true })}
              title={t('coord.wiz.ui_010', { v0: st.title })}
              aria-label={t('coord.wiz.ui_010', { v0: st.title })}
            >
              {st.icon}
              <span className="wizard-rail-num">{st.num}</span>
            </button>
          ))}
        </aside>
      </>
    )
  }

  const shownPlay = fieldU.text(round3(playMm))
  const shownSliceOffset = fieldU.text(round3(sliceOffsetMm))
  const shownPatchClearance = fieldU.text(round3(patchClearanceMm))
  const shownPatchThickness = fieldU.text(round3(patchThicknessMm))
  const shownHoleMaxDia = fieldU.text(round3(holeMaxDiaMm))
  const patchRadiusMax = Math.max(50, Math.ceil(modelSize * 0.6))
  const sliderMin = round1(axisRange.min)
  const sliderMax = round1(axisRange.max)
  const sliderVal = clamp(sliceOffsetMm, sliderMin, sliderMax)
  const handleNudgeSlice = (deltaMm: number) => {
    if (!hasScan || busy) return
    const raw = round3(sliceOffsetMm + deltaMm)
    const clamped = clamp(raw, axisRange.min, axisRange.max)
    previewSliceAt(clamped === raw ? raw : round1(clamped))
  }
  const reduceSliderMax = Math.max(
    50_000,
    Math.min(1_000_000, Math.floor((triangleCount * 0.8) / 10_000) * 10_000),
  )
  const effectiveReduceTarget = clamp(reduceTarget, 10_000, reduceSliderMax)
  const estimatedCellSizeMm =
    hasScan && meshSurfaceAreaMm2 > 0
      ? estimateDecimateCellSize(meshSurfaceAreaMm2, effectiveReduceTarget)
      : 0
  const reduceBelowCurrent = hasScan && triangleCount <= effectiveReduceTarget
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
      <WizardStepBar
        steps={wizardSteps}
        activeStep={activeStep}
        onSelectStep={(step) => goToStep(step)}
        banner={topBanner}
      />

      <aside className="wizard" data-test="novice-wizard" aria-label={t('coord.wiz.ui_011')}>
        <div className="wizard-head">
          <div className="wizard-title">
            <b>{t('coord.wiz.ui_012')}</b>
            <span>{t('coord.wiz.ui_013', { v0: activeStep })}</span>
          </div>
          <button
            type="button"
            className="wizard-collapse"
            data-test="wizard-collapse"
            onClick={toggleOpen}
            title={t('coord.wiz.ui_014')}
          >
            {t('coord.wiz.ui_015')}
          </button>
        </div>

        <div className="wizard-body" ref={wizardBodyRef}>
          {/* ================= 步驟 1：瘦身修補 ================= */}
          {activeStep === 1 && (
          <section
            className={step1Done ? 'wstep single done' : 'wstep single'}
            data-test="wizard-step-1"
          >
            <div className="wstep-head">
              <span className="wstep-num">1</span>
              <span className="wstep-name">{t('coord.wiz.ui_016')}</span>
              {hasScan && !highPoly && <span className="wstep-tag ok">{t('coord.wiz.ui_017')}</span>}
              {highPoly && <span className="wstep-tag warn">{t('coord.wiz.ui_018')}</span>}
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
              <span className="wizard-stat-label">{t('coord.wiz.ui_019')}</span>
              <b className={highPoly ? 'warn' : undefined} data-test="wizard-tri-count">
                {hasScan
                  ? t('coord.wiz.ui_020', { v0: triangleCount.toLocaleString('en-US') })
                  : t('coord.wiz.ui_021')}
              </b>
            </div>

            {!hasScan && (
              <button
                type="button"
                className="primary block"
                data-test="wizard-import-scan"
                disabled={busy}
                title={t('coord.wiz.ui_022')}
                onClick={() => fileInputRef.current?.click()}
              >
                {t('coord.wiz.ui_023')}
              </button>
            )}

            {highPoly && (
              <div className="wizard-alert" data-test="wizard-high-poly-alert">
                <p>
                  {t('coord.wiz.ui_024')}
                </p>
              </div>
            )}

            {hasScan && (
              <div className="wizard-reduce-box" data-test="wizard-reduce-box">
                <div className="wizard-reduce-presets" role="group" aria-label={t('coord.wiz.ui_025')}>
                  {REDUCE_PRESETS.map((preset) => {
                    const below = triangleCount <= preset.target
                    const active = reduceTarget === preset.target
                    const tip = t(preset.tooltipKey)
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={`wizard-preset-pill${active ? ' active' : ''}${below ? ' below' : ''}`}
                        data-test={`wizard-reduce-preset-${preset.id}`}
                        disabled={busy || below}
                        title={below ? t('coord.wiz.presetAlreadyBelow', { tip }) : tip}
                        onClick={() => setReduceTarget(preset.target)}
                      >
                        <span className="wizard-preset-name">{t(preset.labelKey)}</span>
                        <span className="wizard-preset-sub">{t(preset.subKey)}</span>
                      </button>
                    )
                  })}
                </div>

                <div className="wizard-patch-slider-row">
                  <div className="wizard-patch-slider-head">
                    <span>{t('coord.wiz.ui_026')}</span>
                    <b data-test="wizard-reduce-target-val">
                      {t('coord.wiz.ui_020', { v0: effectiveReduceTarget.toLocaleString('en-US') })}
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
                    value={effectiveReduceTarget}
                    onChange={(e) => setReduceTarget(Number(e.target.value))}
                  />
                  {estimatedCellSizeMm > 0 && (
                    <div className="wizard-reduce-precision" data-test="wizard-reduce-precision">
                      {/* units-ok: 預估細節精度依規格固定以 mm 顯示 */}
                      {t('coord.wiz.ui_027', { v0: estimatedCellSizeMm.toFixed(2) })}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className={highPoly ? 'primary block' : 'block wizard-subbtn'}
                  data-test="wizard-reduce-btn"
                  disabled={busy || reduceBelowCurrent}
                  title={
                    reduceBelowCurrent
                      ? t('coord.wiz.ui_028')
                      : t('coord.wiz.ui_029', { v0: effectiveReduceTarget.toLocaleString('en-US') })
                  }
                  onClick={() => void handleOneClickReduce(effectiveReduceTarget)}
                >
                  {running === 'reduce' ? (
                    <>
                      <span className="spinner" />
                      {t('coord.wiz.ui_030')}
                    </>
                  ) : reduceBelowCurrent ? (
                    t('coord.wiz.ui_031')
                  ) : (
                    t('coord.wiz.ui_032', { v0: Math.round(effectiveReduceTarget / 10_000), v1: Math.round(effectiveReduceTarget / 1_000) })
                  )}
                </button>

                {hasDecimateSnapshot && (
                  <button
                    type="button"
                    className="block wizard-subbtn"
                    data-test="wizard-reduce-restore"
                    disabled={busy}
                    onClick={() => void handleRestoreBeforeDecimate()}
                  >
                    {running === 'restore' ? (
                      <>
                        <span className="spinner" />
                        {t('coord.wiz.ui_033')}
                      </>
                    ) : (
                      t('coord.wiz.ui_034')
                    )}
                  </button>
                )}

                <p className="wizard-reduce-skip-hint" data-test="wizard-reduce-skip-hint">
                  {t('coord.wiz.ui_035')}
                </p>
              </div>
            )}

            {hasScan && !highPoly && (
              <p className="wizard-hint">
                {t('coord.wiz.ui_036')}
              </p>
            )}

            {/* 步驟 1：智慧破洞修補（自動啃邊補洞 ＋ 筆刷抹除重鋪 ＋ 局部平滑，預設直接展開） */}
            {hasScan && (
              <div className="wizard-repair" data-test="wizard-hole-repair">
                <div className="wizard-repair-toggle-row">
                  <div className="wizard-patch-row-head" style={{ flex: 1 }}>
                    <span className="wizard-repair-toggle-title">{t('coord.wiz.ui_037')}</span>
                    {holeScanned && (
                      <span className="wizard-repair-toggle-meta">
                        {t('coord.wiz.ui_038', { v0: holeLoops.length })}
                      </span>
                    )}
                  </div>
                  <InfoTooltip
                    text={t('coord.wiz.ui_039')}
                    label={t('coord.wiz.ui_040')}
                  />
                </div>

                <div className="wizard-repair-body" data-test="wizard-hole-repair-body">
                    {highPoly && (
                      <div className="wizard-repair-warn" data-test="wizard-repair-highpoly-warn">
                        {t('coord.wiz.ui_041')}
                      </div>
                    )}

                    {/* 模式切換（2x2 網格）：自動補洞 ｜ 多邊形裁切 ｜ 抹除重鋪 ｜ 局部平滑 */}
                    <div
                      className="wizard-seg2x2"
                      role="tablist"
                      aria-label={t('coord.wiz.ui_042')}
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
                        {t('coord.wiz.ui_043')}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={holeMode === 'crop'}
                        className={holeMode === 'crop' ? 'active' : undefined}
                        data-test="wizard-repair-mode-crop"
                        disabled={busy}
                        onClick={() => handleSelectHoleMode('crop')}
                      >
                        {t('coord.wiz.ui_044')}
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
                        {t('coord.wiz.ui_045')}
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
                        {t('coord.wiz.ui_046')}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={holeMode === 'takeoff'}
                        className={holeMode === 'takeoff' ? 'active' : undefined}
                        style={{ gridColumn: '1 / -1' }}
                        data-test="wizard-repair-mode-takeoff"
                        disabled={busy}
                        onClick={() => handleSelectHoleMode('takeoff')}
                      >
                        {t('coord.wiz.ui_047')}
                      </button>
                    </div>

                    {holeMode === 'takeoff' ? (
                      <div className="wizard-patch-card" data-test="wizard-repair-takeoff-panel">
                        <div className="wizard-patch-row-head">
                          <span className="wizard-title-with-tip">
                            {t('coord.wiz.ui_048')}
                            <InfoTooltip
                              text={t('coord.wiz.ui_049')}
                              label={t('coord.wiz.ui_050')}
                            />
                          </span>
                          <span className="wizard-patch-count" data-test="wizard-repair-takeoff-count">
                            {t('coord.wiz.ui_051', { v0: holeBrushSelectedCount.toLocaleString('en-US') })}
                          </span>
                        </div>

                        <p className="wizard-patch-tip">
                          {t('coord.wiz.ui_052')}
                        </p>

                        <div className="wizard-patch-slider-row">
                          <div className="wizard-patch-slider-head">
                            <span>{t('coord.wiz.ui_053', { v0: len.word() })}</span>
                            <b>{len.fmt(holeTakeoffRadiusMm, 1)}</b>
                          </div>
                          <input
                            type="range"
                            className="wizard-zslider"
                            data-test="wizard-repair-takeoff-radius"
                            disabled={busy}
                            min={0.5}
                            max={patchRadiusMax}
                            step={0.5}
                            value={clamp(holeTakeoffRadiusMm, 0.5, patchRadiusMax)}
                            onChange={(e) => setHoleTakeoffRadiusMm(Number(e.target.value))}
                          />
                          <div className="wizard-slider-ends">
                            <span>{t('coord.wiz.ui_054')}</span>
                            <span>{t('coord.wiz.ui_055')}</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          className="wizard-mini-btn danger block"
                          data-test="wizard-repair-takeoff-clear"
                          disabled={busy || holeBrushSelectedCount === 0}
                          onClick={handleClearHoleBrush}
                        >
                          {t('coord.wiz.ui_056')}
                        </button>

                        <button
                          type="button"
                          className="primary block"
                          data-test="wizard-repair-takeoff-run"
                          disabled={busy || holeBrushSelectedCount === 0}
                          onClick={() => void handleTakeoffEraseAndFill()}
                        >
                          {running === 'repair' ? (
                            <>
                              <span className="spinner" />
                              {t('coord.wiz.ui_057')}
                            </>
                          ) : (
                            t('coord.wiz.ui_058')
                          )}
                        </button>
                      </div>
                    ) : holeMode === 'crop' ? (
                      <div className="wizard-patch-card" data-test="wizard-repair-crop-panel">
                        <div className="wizard-patch-row-head">
                          <span className="wizard-title-with-tip">
                            <span className="wizard-sub-label">{t('coord.wiz.ui_059')}</span>
                            <InfoTooltip
                              text={t('coord.wiz.ui_060')}
                              label={t('coord.wiz.ui_061')}
                            />
                          </span>
                        </div>
                        <div
                          className="wizard-seg2"
                          role="radiogroup"
                          aria-label={t('coord.wiz.ui_062')}
                          data-test="wizard-crop-direction"
                        >
                          <button
                            type="button"
                            role="radio"
                            aria-checked={cropDirection === 'delete-inside'}
                            className={cropDirection === 'delete-inside' ? 'active' : undefined}
                            data-test="wizard-crop-dir-delete"
                            disabled={busy}
                            onClick={() => setCropDirection('delete-inside')}
                          >
                            {t('coord.wiz.ui_063')}
                          </button>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={cropDirection === 'keep-inside'}
                            className={cropDirection === 'keep-inside' ? 'active' : undefined}
                            data-test="wizard-crop-dir-keep"
                            disabled={busy}
                            onClick={() => setCropDirection('keep-inside')}
                          >
                            {t('coord.wiz.ui_064')}
                          </button>
                        </div>

                        <label className="wizard-repair-check">
                          <input
                            type="checkbox"
                            data-test="wizard-crop-through"
                            disabled={busy}
                            checked={cropSelectThrough}
                            onChange={(e) => setCropSelectThrough(e.target.checked)}
                          />
                          <span>{t('coord.wiz.ui_065')}</span>
                        </label>

                        <label className="wizard-repair-check">
                          <input
                            type="checkbox"
                            data-test="wizard-crop-islands"
                            disabled={busy}
                            checked={cropRemoveIslands}
                            onChange={(e) => setCropRemoveIslands(e.target.checked)}
                          />
                          <span>{t('coord.wiz.ui_066')}</span>
                        </label>

                        <div className="wizard-crop-status" data-test="wizard-crop-preview-count">
                          {cropPolygonClosed ? (
                            <span>
                              {t('coord.wiz.ui_067')}{' '}
                              <b>{cropSelectedCount.toLocaleString('en-US')}</b>{' '}
                              {t('coord.wiz.ui_068')}
                            </span>
                          ) : (
                            <span>
                              {t('coord.wiz.ui_069')}
                            </span>
                          )}
                        </div>

                        <div className="wizard-crop-actions">
                          <button
                            type="button"
                            className="primary"
                            data-test="wizard-crop-exec-cap"
                            disabled={busy || cropSelectedCount <= 0}
                            onClick={() => void handleExecutePolygonCrop(true)}
                          >
                            {working === 'repair' ? t('coord.wiz.ui_070') : t('coord.wiz.ui_071')}
                          </button>
                          <button
                            type="button"
                            data-test="wizard-crop-exec-open"
                            disabled={busy || cropSelectedCount <= 0}
                            onClick={() => void handleExecutePolygonCrop(false)}
                          >
                            {t('coord.wiz.ui_072')}
                          </button>
                          <button
                            type="button"
                            className="wizard-mini-btn"
                            data-test="wizard-crop-reset"
                            disabled={busy}
                            onClick={handleResetPolygonCrop}
                          >
                            {t('coord.wiz.ui_073')}
                          </button>
                        </div>
                      </div>
                    ) : holeMode === 'auto' ? (
                      <div className="wizard-patch-card" data-test="wizard-repair-auto-panel">
                        <div className="wizard-patch-row-head">
                          <span className="wizard-title-with-tip">
                            {t('coord.wiz.ui_043')}
                            <InfoTooltip
                              text={t('coord.wiz.ui_074')}
                              label={t('coord.wiz.ui_075')}
                            />
                          </span>
                        </div>
                        <div className="wizard-repair-scanrow">
                          <span className="wizard-repair-count" data-test="wizard-repair-hole-count">
                            {holeScanned
                              ? t('coord.wiz.ui_076', { v0: holeLoops.length })
                              : t('coord.wiz.ui_077')}
                          </span>
                          <button
                            type="button"
                            className="wizard-mini-btn"
                            data-test="wizard-repair-scan-btn"
                            disabled={busy}
                            title={t('coord.wiz.ui_078')}
                            onClick={handleScanHoles}
                          >
                            {t('coord.wiz.ui_079')}
                          </button>
                        </div>

                        {holeScanned && holeLoops.length > 0 && (
                          <p className="wizard-patch-tip">
                            {t('coord.wiz.ui_080', { v0: holeFillableCount, v1: holeLoops.length - holeFillableCount })}
                          </p>
                        )}

                        <AdvancedParams testId="wizard-adv-hole-auto">
                          <div className="wizard-patch-slider-row">
                            <div className="wizard-patch-slider-head">
                              <span>{t('coord.wiz.ui_081')}</span>
                              <b>{t('coord.wiz.ui_082', { v0: holeErodeRings })}</b>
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
                            <div className="wizard-slider-ends">
                              <span>{t('coord.wiz.ui_083')}</span>
                              <span>{t('coord.wiz.ui_084')}</span>
                            </div>
                          </div>

                          <label className="wizard-field">
                            <span>{t('coord.wiz.ui_085', { v0: len.word() })}</span>
                            <input
                              ref={holeMaxDiaInputRef}
                              type="number"
                              min={fieldU.step(1)}
                              step={fieldU.step(5)}
                              data-test="wizard-repair-max-dia"
                              disabled={busy}
                              key={`whd-${shownHoleMaxDia}`}
                              defaultValue={shownHoleMaxDia}
                              title={t('coord.wiz.ui_086')}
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
                          <p className="wizard-patch-tip">
                            {t('coord.wiz.ui_087')}
                          </p>

                          <label className="wizard-repair-switch">
                            <span>{t('coord.wiz.ui_088')}</span>
                            <input
                              type="checkbox"
                              data-test="wizard-repair-smooth-auto"
                              disabled={busy}
                              checked={holeSmoothFill}
                              onChange={(e) => setHoleSmoothFill(e.target.checked)}
                            />
                          </label>
                        </AdvancedParams>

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
                              {t('coord.wiz.ui_089')}
                            </>
                          ) : (
                            t('coord.wiz.ui_090')
                          )}
                        </button>
                      </div>
                    ) : holeMode === 'brush' ? (
                      <div className="wizard-patch-card" data-test="wizard-repair-brush-panel">
                        <div className="wizard-patch-row-head">
                          <span className="wizard-title-with-tip">
                            {t('coord.wiz.ui_091')}
                            <InfoTooltip
                              text={t('coord.wiz.ui_092')}
                              label={t('coord.wiz.ui_093')}
                            />
                          </span>
                          <span className="wizard-patch-count" data-test="wizard-repair-brush-count">
                            {t('coord.wiz.ui_094', { v0: holeBrushSelectedCount.toLocaleString('en-US') })}
                          </span>
                        </div>

                        <div
                          className="wizard-patch-tools wizard-patch-tools-3"
                          role="group"
                          aria-label={t('coord.wiz.ui_095')}
                        >
                          <button
                            type="button"
                            className={`wizard-patch-toolbtn${holeBrushTool === 'paint' ? ' active erase' : ''}`}
                            data-test="wizard-repair-brush-paint"
                            disabled={busy}
                            title={t('coord.wiz.ui_096')}
                            onClick={() => handleToggleHoleBrush('paint')}
                          >
                            {holeBrushTool === 'paint' ? t('coord.wiz.ui_097') : t('coord.wiz.ui_098')}
                          </button>
                          <button
                            type="button"
                            className={`wizard-patch-toolbtn${holeBrushTool === 'wand' ? ' active wand' : ''}`}
                            data-test="wizard-repair-brush-wand"
                            disabled={busy}
                            title={t('coord.wiz.ui_099')}
                            onClick={() => handleToggleHoleBrush('wand')}
                          >
                            {holeBrushTool === 'wand' ? t('coord.wiz.ui_100') : t('coord.wiz.ui_101')}
                          </button>
                          <button
                            type="button"
                            className={`wizard-patch-toolbtn${holeBrushTool === 'erase' ? ' active paint' : ''}`}
                            data-test="wizard-repair-brush-erase"
                            disabled={busy}
                            title={t('coord.wiz.ui_102')}
                            onClick={() => handleToggleHoleBrush('erase')}
                          >
                            {holeBrushTool === 'erase' ? t('coord.wiz.ui_103') : t('coord.wiz.ui_104')}
                          </button>
                        </div>

                        {holeBrushTool === 'wand' ? (
                          <p className="wizard-patch-tip">
                            {t('coord.wiz.ui_105')}
                          </p>
                        ) : (
                          holeBrushTool !== 'off' && (
                            <p className="wizard-patch-tip">
                              {holeBrushTool === 'paint'
                                ? t('coord.wiz.holeBrushPaintTip')
                                : t('coord.wiz.holeBrushEraseTip')}
                            </p>
                          )
                        )}

                        {holeBrushTool !== 'wand' && (
                          <div className="wizard-patch-slider-row">
                            <div className="wizard-patch-slider-head">
                              <span>{t('coord.wiz.ui_053', { v0: len.word() })}</span>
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
                            <div className="wizard-slider-ends">
                              <span>{t('coord.wiz.ui_106')}</span>
                              <span>{t('coord.wiz.ui_107')}</span>
                            </div>
                          </div>
                        )}

                        <AdvancedParams testId="wizard-adv-hole-brush">
                          {holeBrushTool === 'wand' && (
                            <div className="wizard-patch-slider-row">
                              <div className="wizard-patch-slider-head">
                                <span>{t('coord.wiz.ui_108')}</span>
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
                              <div className="wizard-slider-ends">
                                <span>{t('coord.wiz.ui_109')}</span>
                                <span>{t('coord.wiz.ui_110')}</span>
                              </div>
                            </div>
                          )}

                          <label className="wizard-repair-switch">
                            <span>{t('coord.wiz.ui_088')}</span>
                            <input
                              type="checkbox"
                              data-test="wizard-repair-smooth-brush"
                              disabled={busy}
                              checked={holeSmoothFill}
                              onChange={(e) => setHoleSmoothFill(e.target.checked)}
                            />
                          </label>
                        </AdvancedParams>

                        <button
                          type="button"
                          className="wizard-mini-btn danger block"
                          data-test="wizard-repair-brush-clear"
                          disabled={busy || holeBrushSelectedCount === 0}
                          onClick={handleClearHoleBrush}
                        >
                          {t('coord.wiz.ui_056')}
                        </button>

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
                              {t('coord.wiz.ui_111')}
                            </>
                          ) : (
                            t('coord.wiz.ui_112')
                          )}
                        </button>
                      </div>
                    ) : (
                      <div className="wizard-patch-card" data-test="wizard-repair-smooth-panel">
                        <div className="wizard-patch-row-head">
                          <span className="wizard-title-with-tip">
                            {t('coord.wiz.ui_113')}
                            <InfoTooltip
                              text={t('coord.wiz.ui_114')}
                              label={t('coord.wiz.ui_115')}
                            />
                          </span>
                          <span className="wizard-patch-count" data-test="wizard-smooth-strokes">
                            {t('coord.wiz.ui_116', { v0: smoothUndoCount })}
                          </span>
                        </div>

                        <p className="wizard-patch-tip">
                          {t('coord.wiz.ui_117', { v0: smoothLockedCount.toLocaleString('en-US') })}
                        </p>

                        <label
                          className="wizard-repair-switch"
                          title={t('coord.wiz.ui_118')}
                        >
                          <span>{t('coord.wiz.ui_119')}</span>
                          <input
                            type="checkbox"
                            data-test="wizard-smooth-taubin"
                            disabled={busy}
                            checked={smoothTaubin}
                            onChange={(e) => setSmoothTaubin(e.target.checked)}
                          />
                        </label>

                        <div className="wizard-patch-slider-row">
                          <div className="wizard-patch-slider-head">
                            <span>{t('coord.wiz.ui_053', { v0: len.word() })}</span>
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
                          <div className="wizard-slider-ends">
                            <span>{t('coord.wiz.ui_106')}</span>
                            <span>{t('coord.wiz.ui_107')}</span>
                          </div>
                        </div>

                        <AdvancedParams testId="wizard-adv-hole-smooth">
                          <div className="wizard-patch-slider-row">
                            <div className="wizard-patch-slider-head">
                              <span>{t('coord.wiz.ui_120')}</span>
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
                            <div className="wizard-slider-ends">
                              <span>{t('coord.wiz.ui_121')}</span>
                              <span>{t('coord.wiz.ui_122')}</span>
                            </div>
                          </div>
                        </AdvancedParams>

                        <div className="wizard-smooth-actions">
                          <button
                            type="button"
                            className="wizard-mini-btn"
                            data-test="wizard-smooth-undo"
                            disabled={busy || smoothUndoCount === 0}
                            onClick={handleUndoSmoothStroke}
                          >
                            {t('coord.wiz.ui_123')}
                          </button>
                          <button
                            type="button"
                            className="wizard-mini-btn danger"
                            data-test="wizard-smooth-cancel"
                            disabled={busy}
                            onClick={handleCancelSmoothBrush}
                          >
                            {t('coord.wiz.ui_124')}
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
                              {t('coord.wiz.ui_125')}
                            </>
                          ) : (
                            t('coord.wiz.ui_126')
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
                        title={t('coord.wiz.ui_127')}
                        onClick={() => void handleRestoreBeforeRepair()}
                      >
                        {running === 'restore'
                          ? t('coord.wiz.ui_128')
                          : holeSnapshotKind === 'smooth'
                            ? t('coord.wiz.ui_129')
                            : t('coord.wiz.ui_130')}
                      </button>
                      <button
                        type="button"
                        className="wizard-mini-btn"
                        data-test="wizard-repair-export-stl"
                        disabled={busy || !holeHasRepairedStl}
                        title={t('coord.wiz.ui_131')}
                        onClick={handleExportRepairedStl}
                      >
                        {t('coord.wiz.ui_132')}
                      </button>
                      <button
                        type="button"
                        className="wizard-mini-btn"
                        data-test="wizard-repair-flip-normals"
                        disabled={busy}
                        title={t('coord.wiz.flipNormalsTitle')}
                        onClick={() => void handleFlipNormals()}
                      >
                        {t('coord.wiz.flipNormals')}
                      </button>
                    </div>
                  </div>
              </div>
            )}

            {note?.step === 1 && (
              <p className={note.kind === 'err' ? 'wizard-msg err' : 'wizard-msg ok'}>{note.text}</p>
            )}
          </section>
          )}

          {/* ================= 步驟 2：擺正對齊 ================= */}
          {activeStep === 2 && (
          <section
            className={step2Done ? 'wstep single done' : 'wstep single'}
            data-test="wizard-step-2"
          >
            <div className="wstep-head">
              <span className="wstep-num">2</span>
              <span className="wstep-name">{t('coord.wiz.ui_133')}</span>
              {appliedAlignment && <span className="wstep-tag ok">{t('coord.wiz.ui_134')}</span>}
            </div>

            <button
              type="button"
              className="primary block"
              data-test="wizard-auto-align"
              disabled={!hasScan || busy}
              title={t('coord.wiz.ui_135')}
              onClick={() => void handleAutoAlign()}
            >
              {running === 'align' ? (
                <>
                  <span className="spinner" />
                  {t('coord.wiz.ui_136')}
                </>
              ) : (
                t('coord.wiz.ui_137')
              )}
            </button>
            <p className="wizard-patch-tip">
              {t('coord.wiz.ui_138')}
            </p>

            {/* 步驟 2（選用）：手動調整角度（點面放平底面 ＋ 互動旋轉微調 ＋ 90° 快捷翻面） */}
            <div className="wizard-flatten-box" data-test="wizard-flatten-box">
              <div className="wizard-origin-head wizard-title-with-tip">
                <span>{t('coord.wiz.ui_139')}</span>
                <InfoTooltip
                  text={t('coord.wiz.ui_140')}
                  label={t('coord.wiz.ui_141')}
                />
              </div>
              <p className="wizard-patch-tip">
                {t('coord.wiz.ui_142')}
              </p>
              <button
                type="button"
                className={flattenActive ? 'block wizard-rot-trigger active' : 'block wizard-rot-trigger'}
                data-test="wizard-flatten-bottom"
                disabled={!hasScan || busy}
                title={t('coord.wiz.ui_143')}
                onClick={handleToggleFlattenBottom}
              >
                {flattenCommitting ? (
                  <>
                    <span className="spinner" />
                    {t('coord.wiz.ui_144')}
                  </>
                ) : flattenActive ? (
                  t('coord.wiz.ui_145')
                ) : (
                  t('coord.wiz.ui_146')
                )}
              </button>

              <div className="wizard-rotbox" data-test="wizard-rotate-box">
                <button
                  type="button"
                  className={rotateActive ? 'block wizard-rot-trigger active' : 'block wizard-rot-trigger'}
                  data-test="wizard-interactive-rotate"
                  disabled={!hasScan || busy}
                  title={t('coord.wiz.ui_147')}
                  onClick={handleToggleInteractiveRotate}
                >
                  {rotateActive
                    ? t('coord.wiz.ui_148')
                    : t('coord.wiz.ui_149')}
                </button>

                <div className="wizard-rot-90row" aria-label={t('coord.wiz.ui_150')}>
                  {(['X', 'Y', 'Z'] as const).map((ax) => (
                    <button
                      key={ax}
                      type="button"
                      className="wizard-mini-btn"
                      data-test={`wizard-rot90-${ax.toLowerCase()}`}
                      disabled={!hasScan || busy}
                      onClick={() => void handleApplyRotation(ax, 90)}
                      title={t('coord.wiz.ui_151', { v0: ax })}
                    >
                      {ax} 90°
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 步驟 2（選用）：原點位置設定（僅平移，不影響角度） */}
            <div className="wizard-flatten-box" data-test="wizard-origin-box">
              <div className="wizard-origin-head wizard-title-with-tip">
                <span>{t('coord.wiz.ui_152')}</span>
                <InfoTooltip
                  text={t('coord.wiz.ui_153')}
                  label={t('coord.wiz.ui_154')}
                />
              </div>
              <div className="wizard-origin-row" role="group" aria-label={t('coord.wiz.ui_155')}>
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
                      title={t(opt.tooltipKey)}
                      onClick={() => void handleAlignOrigin(opt.id)}
                    >
                      {t(opt.labelKey)}
                    </button>
                  )
                })}
              </div>
              <p className="wizard-patch-tip">
                {(() => {
                  const cur = ORIGIN_PRESETS.find((o) => o.id === matchedOrigin) ?? ORIGIN_PRESETS[0]
                  return t(cur.tooltipKey)
                })()}
              </p>
            </div>

            {note?.step === 2 && (
              <p className={note.kind === 'err' ? 'wizard-msg err' : 'wizard-msg ok'}>{note.text}</p>
            )}
          </section>
          )}

          {/* ================= 步驟 3：切片抓面 ================= */}
          {activeStep === 3 && (
          <section
            className={step3Done ? 'wstep single done' : 'wstep single'}
            data-test="wizard-step-3"
          >
            <div className="wstep-head">
              <span className="wstep-num">3</span>
              <span className="wstep-name">
                {step3Mode === 'patch'
                  ? t('coord.wiz.ui_156')
                  : t('coord.wiz.ui_157')}
              </span>
              {step3Mode === 'slice' && sections.length > 0 && (
                <span className="wstep-tag ok">{t('coord.wiz.ui_158', { v0: sections.length })}</span>
              )}
              {step3Mode === 'patch' && patchSelectedCount > 0 && (
                <span className="wstep-tag ok">
                  {t('coord.wiz.ui_159', { v0: patchSelectedCount.toLocaleString('en-US') })}
                </span>
              )}
            </div>

            {/* 步驟 3 模式切換：2D 剖面切片 ｜ 3D 局部貼合塊 */}
            <div
              className="wizard-seg2 wizard-step3-mode"
              role="tablist"
              aria-label={t('coord.wiz.ui_160')}
              data-test="wizard-step3-mode"
            >
              <button
                type="button"
                role="tab"
                aria-selected={step3Mode === 'slice'}
                className={step3Mode === 'slice' ? 'active' : undefined}
                data-test="wizard-mode-slice"
                title={t('coord.wiz.ui_161')}
                onClick={() => handleSelectStep3Mode('slice')}
              >
                {t('coord.wiz.ui_162')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={step3Mode === 'patch'}
                className={step3Mode === 'patch' ? 'active' : undefined}
                data-test="wizard-mode-patch"
                title={t('coord.wiz.ui_163')}
                onClick={() => handleSelectStep3Mode('patch')}
              >
                {t('coord.wiz.ui_164')}
              </button>
            </div>

            {/* 步驟 3 用途說明欄：依目前選中的模式分頁動態切換 */}
            <div className="wizard-route-guide" data-test="wizard-step3-route-guide">
              <div className="wizard-route-line">
                <span>
                  {step3Mode === 'slice'
                    ? t('coord.wiz.ui_165')
                    : t('coord.wiz.ui_166')}
                </span>
              </div>
            </div>

            {step3Mode === 'slice' ? (
              <>
                {/* 切片軸向三態選擇器 */}
                <div className="wizard-seg3 wizard-axis-tabs" role="group" aria-label={t('coord.wiz.ui_167')} data-test="wizard-slice-axis">
              <button
                type="button"
                className={sliceAxis === 'Z' ? 'active' : undefined}
                data-test="wizard-axis-z"
                disabled={!hasScan || busy}
                onClick={() => handleSelectSliceAxis('Z')}
              >
                {t('coord.wiz.ui_168')}
              </button>
              <button
                type="button"
                className={sliceAxis === 'X' ? 'active' : undefined}
                data-test="wizard-axis-x"
                disabled={!hasScan || busy}
                onClick={() => handleSelectSliceAxis('X')}
              >
                {t('coord.wiz.ui_169')}
              </button>
              <button
                type="button"
                className={sliceAxis === 'Y' ? 'active' : undefined}
                data-test="wizard-axis-y"
                disabled={!hasScan || busy}
                onClick={() => handleSelectSliceAxis('Y')}
              >
                {t('coord.wiz.ui_170')}
              </button>
            </div>

            {/* 任務 A：最大外輪廓（Shadow section） */}
            <div className="wizard-task">
              <label className="wizard-field">
                <span>{t('coord.wiz.ui_171', { v0: len.word() })}</span>
                <input
                  ref={playInputRef}
                  type="number"
                  step={fieldU.step(0.5)}
                  data-test="wizard-shadow-play"
                  disabled={!hasScan || busy}
                  key={`wplay-${shownPlay}`}
                  defaultValue={shownPlay}
                  title={t('coord.wiz.ui_172')}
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
                title={t('coord.wiz.ui_173')}
                onClick={() => void handleCreateShadow()}
              >
                {running === 'shadow' ? (
                  <>
                    <span className="spinner" />
                    {t('coord.wiz.ui_174')}
                  </>
                ) : (
                  t('coord.wiz.ui_175', { v0: sliceAxis })
                )}
              </button>
              <p className="wizard-patch-tip">
                {t('coord.wiz.ui_176')}
              </p>
            </div>

            <div className="wizard-sep" />

            {/* 任務 B：多向剖面（X/Y/Z 滑桿 + 數值輸入 + 即時預覽 + 新增） */}
            <div className="wizard-task">
              <div className="wizard-slicebox" data-test="wizard-horizontal-controls">
                <div className="wizard-slice-head">
                  <span>
                    {t('coord.wiz.ui_177', { v0: sliceAxis, v1: len.word() })}
                  </span>
                  {activeDraft && (
                    <button
                      type="button"
                      className="wizard-linkbtn"
                      data-test="wizard-horizontal-cancel"
                      onClick={onCancelSection}
                    >
                      {t('coord.wiz.ui_178')}
                    </button>
                  )}
                </div>

                <div className="wizard-zrow">
                  <input
                    type="range"
                    className="wizard-zslider"
                    data-test="wizard-horizontal-slider"
                    disabled={!hasScan || busy}
                    min={sliderMin}
                    max={sliderMax}
                    step={0.1}
                    value={sliderVal}
                    onChange={(e) => previewSliceAt(round1(Number(e.target.value)))}
                  />
                  <input
                    ref={sliceOffsetInputRef}
                    type="number"
                    className="wizard-znum"
                    step={fieldU.step(0.1)}
                    data-test="wizard-horizontal-z"
                    disabled={!hasScan || busy}
                    key={`ws-${sliceAxis}-${shownSliceOffset}`}
                    defaultValue={shownSliceOffset}
                    title={t('coord.wiz.ui_179')}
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

                <div className="wizard-znudge-row" role="group" aria-label={t('coord.wiz.ui_180')} data-test="wizard-slice-nudge">
                  {([-1, -0.1, 0.1, 1] as const).map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      className="wizard-znudge-btn"
                      disabled={!hasScan || busy}
                      title={t('coord.wiz.ui_181', { v0: delta > 0 ? `+${delta}` : delta })}
                      onClick={() => handleNudgeSlice(delta)}
                    >
                      {delta > 0 ? `+${delta}` : `${delta}`}
                    </button>
                  ))}
                </div>

                <div className="wizard-zbounds">
                  <span>
                    {t('coord.wiz.ui_182', { v0: sliceAxis })}
                    {hasScan ? `${len.fmt(axisRange.min, 1)} ~ ${len.fmt(axisRange.max, 1)}` : t('coord.wiz.ui_021')}
                  </span>
                </div>

                {activeDraft && (
                  <p className="wizard-hint">
                    {activeDraft.status === 'slicing'
                      ? t('coord.wiz.ui_183')
                      : activeDraftReady
                        ? t('coord.wiz.ui_184', { v0: activeDraftChains })
                        : t('coord.wiz.ui_185', { v0: sliceAxis })}
                  </p>
                )}

                <button
                  type="button"
                  className="primary block"
                  data-test="wizard-add-section-btn"
                  disabled={!hasScan || busy}
                  title={t('coord.wiz.ui_186')}
                  onClick={() => void handleAddAxisSection()}
                >
                  {running === 'addSlice' ? (
                    <>
                      <span className="spinner" />
                      {t('coord.wiz.ui_187')}
                    </>
                  ) : (
                    t('coord.wiz.ui_188', { v0: sliceAxis })
                  )}
                </button>
              </div>

              {/* 陣列批次剖面（預設收合） */}
              <BatchSlicePanel
                axis={sliceAxis}
                axisRange={axisRange}
                hasScan={hasScan}
                disabled={busy}
                onDeleteSection={onDeleteSection}
                onCloseOpenEditors={closeOpenEditors}
                uniqueSectionName={uniqueSectionName}
                onBusyChange={(b) => setRunning(b ? 'batchSlice' : null)}
                onFeedback={(fb) => setNote(fb ? { step: 3, kind: fb.kind, text: fb.text } : null)}
              />
            </div>

            {/* 已建立剖面清單 */}
            <div className="wizard-seclist-wrap" data-test="wizard-section-list">
              <div className="wizard-seclist-head">
                <span>{t('coord.wiz.ui_189', { v0: sections.length })}</span>
                {sections.length > 0 && (
                  <div className="wizard-seclist-head-actions">
                    {sections.length > 1 && (
                      <button
                        type="button"
                        className="wizard-linkbtn"
                        data-test="wizard-sections-toggle-all"
                        disabled={busy}
                        onClick={() => setAllChecked(sections.map((s) => s.id), !allChecked)}
                      >
                        {allChecked ? t('coord.wiz.ui_190') : t('coord.wiz.ui_191')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="wizard-linkbtn danger"
                      data-test="wizard-sections-clear-all"
                      disabled={busy}
                      title={t('coord.wiz.ui_192')}
                      onClick={() => {
                        const ids = sections.map((s) => s.id)
                        for (const id of ids) onDeleteSection(id)
                        setNote({
                          step: 3,
                          kind: 'ok',
                          text: t('coord.wiz.ui_193', { v0: ids.length }),
                        })
                      }}
                    >
                      {t('coord.wiz.ui_194')}
                    </button>
                  </div>
                )}
              </div>
              <p className="wizard-patch-tip">
                {t('coord.wiz.ui_195')}
              </p>

              {sections.length === 0 ? (
                <p className="wizard-hint">
                  {t('coord.wiz.ui_196')}
                </p>
              ) : (
                <ul className="wizard-seclist">
                  {sections.map((sec) => {
                    const checked = !uncheckedIds[sec.id]
                    const savedEdit = editedById[sec.id]
                    const isEdited = Boolean(savedEdit?.edited && savedEdit.sourceCutKey === (sec.cutKey ?? ''))
                    const isVis = isEdited ? !hiddenEditedIds[sec.id] : sec.visible
                    const segCount = isEdited ? savedEdit.entities.length : rawSectionSegmentCount(sec)
                    const layerTag = buildDxfLayerName(sec)
                    const isActiveFlat = flatSubject.kind === 'section' && flatSubject.id === sec.id

                    return (
                      <li
                        key={sec.id}
                        className={`wizard-secrow${!isVis ? ' muted' : ''}${isActiveFlat ? ' active' : ''}`}
                        data-test={`wizard-sec-row-${sec.id}`}
                      >
                        <div className="wizard-secrow-top">
                          <label className="wizard-sec-check" title={t('coord.wiz.ui_197')}>
                            <input
                              type="checkbox"
                              checked={checked}
                              data-test={`wizard-sec-check-${sec.id}`}
                              onChange={() => toggleChecked(sec.id)}
                            />
                            <span className="wizard-sec-dot" style={{ background: sec.color }} />
                            <span className="wizard-sec-name" title={displaySectionName(sec.name, lang)}>
                              {displaySectionName(sec.name, lang)}
                            </span>
                          </label>
                          {isEdited && <span className="wizard-sec-tag">{t('coord.wiz.ui_198')}</span>}
                        </div>

                        <div className="wizard-secrow-meta">
                          <span>{sec.cut ? t('coord.wiz.ui_199', { v0: segCount }) : t('coord.wiz.ui_200')}</span>
                          <span className="wizard-sec-layer" title={t('coord.wiz.ui_201', { v0: layerTag })}>
                            {layerTag}
                          </span>
                        </div>

                        <div className="wizard-secrow-actions">
                          <button
                            type="button"
                            className="wizard-mini-btn"
                            data-test={`wizard-sec-vis-${sec.id}`}
                            onClick={() => (isEdited ? toggleEditedVisible(sec.id) : toggleSectionVisible(sec.id))}
                            title={isVis ? t('coord.wiz.ui_202') : t('coord.wiz.ui_203')}
                          >
                            {isVis ? t('coord.wiz.ui_204') : t('coord.wiz.ui_205')}
                          </button>
                          <button
                            type="button"
                            className="wizard-mini-btn accent"
                            data-test={`wizard-sec-edit-${sec.id}`}
                            disabled={!sec.cut || busy}
                            onClick={() => openEditor(sec.id)}
                            title={t('coord.wiz.ui_206')}
                          >
                            {t('coord.wiz.ui_207')}
                          </button>
                          <button
                            type="button"
                            className="wizard-mini-btn danger"
                            data-test={`wizard-sec-del-${sec.id}`}
                            disabled={busy}
                            onClick={() => onDeleteSection(sec.id)}
                            title={t('coord.wiz.ui_208')}
                          >
                            {t('coord.wiz.ui_209')}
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
                    <span>{t('coord.wiz.ui_210')}</span>
                    <span className="wizard-patch-count" data-test="wizard-patch-count">
                      {t('coord.wiz.ui_051', { v0: patchSelectedCount.toLocaleString('en-US') })}
                    </span>
                  </div>

                  <div
                    className="wizard-patch-tools wizard-patch-tools-3"
                    role="group"
                    aria-label={t('coord.wiz.ui_211')}
                  >
                    <button
                      type="button"
                      className={`wizard-patch-toolbtn${patchBrushTool === 'paint' ? ' active paint' : ''}`}
                      data-test="wizard-patch-paint"
                      disabled={!hasScan || busy}
                      title={t('coord.wiz.ui_212')}
                      onClick={() => handleTogglePatchBrush('paint')}
                    >
                      {patchBrushTool === 'paint' ? t('coord.wiz.ui_097') : t('coord.wiz.ui_098')}
                    </button>
                    <button
                      type="button"
                      className={`wizard-patch-toolbtn${patchBrushTool === 'wand' ? ' active wand' : ''}`}
                      data-test="wizard-patch-wand"
                      disabled={!hasScan || busy}
                      title={t('coord.wiz.ui_213')}
                      onClick={() => handleTogglePatchBrush('wand')}
                    >
                      {patchBrushTool === 'wand' ? t('coord.wiz.ui_100') : t('coord.wiz.ui_101')}
                    </button>
                    <button
                      type="button"
                      className={`wizard-patch-toolbtn${patchBrushTool === 'erase' ? ' active erase' : ''}`}
                      data-test="wizard-patch-erase"
                      disabled={!hasScan || busy}
                      title={t('coord.wiz.ui_214')}
                      onClick={() => handleTogglePatchBrush('erase')}
                    >
                      {patchBrushTool === 'erase' ? t('coord.wiz.ui_103') : t('coord.wiz.ui_104')}
                    </button>
                  </div>

                  {patchBrushTool === 'wand' ? (
                    <p className="wizard-patch-tip">
                      {t('coord.wiz.ui_105')}
                    </p>
                  ) : (
                    patchBrushTool !== 'off' && (
                      <p className="wizard-patch-tip">
                        {patchBrushTool === 'paint'
                          ? t('coord.wiz.patchBrushPaintTip')
                          : t('coord.wiz.patchBrushEraseTip')}
                      </p>
                    )
                  )}

                  {patchBrushTool === 'wand' ? (
                    <AdvancedParams testId="wizard-adv-patch-brush">
                      <div className="wizard-patch-slider-row">
                        <div className="wizard-patch-slider-head">
                          <span>{t('coord.wiz.ui_108')}</span>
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
                        <div className="wizard-slider-ends">
                          <span>{t('coord.wiz.ui_109')}</span>
                          <span>{t('coord.wiz.ui_110')}</span>
                        </div>
                      </div>
                    </AdvancedParams>
                  ) : (
                    <div className="wizard-patch-slider-row">
                      <div className="wizard-patch-slider-head">
                        <span>{t('coord.wiz.ui_053', { v0: len.word() })}</span>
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
                      <div className="wizard-slider-ends">
                        <span>{t('coord.wiz.ui_106')}</span>
                        <span>{t('coord.wiz.ui_107')}</span>
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    className="wizard-mini-btn danger block"
                    data-test="wizard-patch-clear"
                    disabled={!hasScan || busy || patchSelectedCount === 0}
                    onClick={handleClearPatchSelection}
                  >
                    {t('coord.wiz.ui_056')}
                  </button>
                </div>

                {/* 3D 貼合曲面細緻度（預設檔位保留在外層） */}
                <div className="wizard-patch-card">
                  <div className="wizard-patch-row-head">
                    <span className="wizard-title-with-tip">
                      {t('coord.wiz.ui_215')}
                      <InfoTooltip
                        text={t('coord.wiz.ui_216')}
                        label={t('coord.wiz.ui_217')}
                      />
                    </span>
                    <span className="wizard-patch-count">
                      {patchSurfaceResolution} × {patchSurfaceResolution}
                    </span>
                  </div>
                  <div
                    className="wizard-seg5"
                    role="group"
                    aria-label={t('coord.wiz.ui_218')}
                    data-test="wizard-patch-surface-res"
                  >
                    {(
                      [
                        [32, 'coord.wiz.resLow', '32×32'],
                        [48, 'coord.wiz.resMed', '48×48'],
                        [64, 'coord.wiz.resFine', '64×64'],
                        [96, 'coord.wiz.resHigh', '96×96'],
                        [128, 'coord.wiz.resMax', '128×128'],
                      ] as const
                    ).map(([resVal, titleKey, sizeText]) => {
                      const titleText = t(titleKey)
                      return (
                        <button
                          key={resVal}
                          type="button"
                          className={patchSurfaceResolution === resVal ? 'active' : undefined}
                          data-test={`wizard-patch-res-${resVal}`}
                          disabled={!hasScan || busy}
                          title={`${titleText} ${sizeText}`}
                          onClick={() => setPatchSurfaceResolution(resVal)}
                        >
                          <b>{titleText}</b>
                          <span>{sizeText}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* 平滑與實體公差參數（預設收合） */}
                <AdvancedParams testId="wizard-adv-patch-solid">
                  <div className="wizard-patch-slider-row">
                    <div className="wizard-patch-slider-head">
                      <span>{t('coord.wiz.ui_219')}</span>
                      <b>{t('coord.wiz.ui_220', { v0: patchSmoothIterations })}</b>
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
                    <div className="wizard-slider-ends">
                      <span>{t('coord.wiz.ui_121')}</span>
                      <span>{t('coord.wiz.ui_122')}</span>
                    </div>
                  </div>

                  <label className="wizard-field">
                    <span>{t('coord.wiz.ui_221', { v0: len.word() })}</span>
                    <input
                      ref={patchClearanceInputRef}
                      type="number"
                      step={fieldU.step(0.05)}
                      data-test="wizard-patch-clearance"
                      disabled={!hasScan || busy}
                      key={`wpc-${shownPatchClearance}`}
                      defaultValue={shownPatchClearance}
                      title={t('coord.wiz.ui_222')}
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
                    <span>{t('coord.wiz.ui_223', { v0: len.word() })}</span>
                    <input
                      ref={patchThicknessInputRef}
                      type="number"
                      min={fieldU.step(0.2)}
                      step={fieldU.step(0.5)}
                      data-test="wizard-patch-thickness"
                      disabled={!hasScan || busy}
                      key={`wpt-${shownPatchThickness}`}
                      defaultValue={shownPatchThickness}
                      title={t('coord.wiz.ui_224')}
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

                  <div className="wizard-patch-row-head">
                    <span>{t('coord.wiz.ui_225')}</span>
                  </div>
                  <div className="wizard-patch-dirgroup" role="radiogroup" aria-label={t('coord.wiz.ui_226')}>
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
                        <b>{t('coord.wiz.ui_227')}</b>
                        <span>{t('coord.wiz.ui_228')}</span>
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
                        <b>{t('coord.wiz.ui_229')}</b>
                        <span>{t('coord.wiz.ui_230')}</span>
                      </div>
                    </label>
                  </div>
                </AdvancedParams>

                {/* 實體預覽摘要（若已生成） */}
                {patchPreviewVisible && patchPreviewStats && (
                  <div className="wizard-patch-summary" data-test="wizard-patch-summary">
                    <div className="wizard-patch-row-head">
                      <span>
                        {t('coord.wiz.ui_231', { v0: patchPreviewStats.totalTriangles.toLocaleString('en-US') })}
                      </span>
                      <button
                        type="button"
                        className="wizard-linkbtn"
                        data-test="wizard-patch-hide-preview"
                        onClick={() => getPatchController()?.hidePreview()}
                      >
                        {t('coord.wiz.ui_178')}
                      </button>
                    </div>
                    <p
                      className={patchPreviewStats.singleClosedManifold ? 'wizard-msg ok' : 'wizard-msg err'}
                      data-test="wizard-patch-manifold-status"
                    >
                      {patchPreviewStats.singleClosedManifold
                        ? t('coord.wiz.ui_232', { v0: patchPreviewStats.boundaryLoops })
                        : t('coord.wiz.ui_233')}
                    </p>
                  </div>
                )}

                {/* NURBS 形狀防呆提醒（大型空洞或陡峭垂直折邊，不阻擋匯出） */}
                {patchSelectedCount > 0 && patchNurbsDiag?.warn && (
                  <div className="wizard-alert" data-test="wizard-patch-nurbs-warn">
                    <p>
                      {t('coord.wiz.ui_234')}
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
                    title={t('coord.wiz.ui_235')}
                    onClick={handlePreviewPatch}
                  >
                    {t('coord.wiz.ui_236')}
                  </button>
                  {patchSelectedCount > 0 && (
                    <p className="wizard-patch-tip" data-test="wizard-patch-ready-hint">
                      {t('coord.wiz.ui_237')}
                    </p>
                  )}
                </div>
              </div>
            )}

            {note?.step === 3 && (
              <p className={note.kind === 'err' ? 'wizard-msg err' : 'wizard-msg ok'}>{note.text}</p>
            )}
          </section>
          )}

          {/* ================= 步驟 4：打包匯出 ================= */}
          {activeStep === 4 && (
          <section
            className={step4Done ? 'wstep single done' : 'wstep single'}
            data-test="wizard-step-4"
          >
            <div className="wstep-head">
              <span className="wstep-num">4</span>
              <span className="wstep-name">{t('coord.wiz.ui_238')}</span>
            </div>

            {/* 零件外型（自動清碎點，套用於 3D 空間 IGES 與 2D 多圖層 DXF 剖面匯出） */}
            <div className="wizard-patch-card" data-test="wizard-export-curve-settings">
              <div className="wizard-patch-row-head">
                <span className="wizard-title-with-tip">
                  {t('coord.wiz.ui_239')}
                  <InfoTooltip
                    text={t('coord.wiz.ui_240')}
                    label={t('coord.wiz.ui_241')}
                  />
                </span>
              </div>
              <div
                className="wizard-seg2"
                role="tablist"
                aria-label={t('coord.wiz.ui_242')}
                data-test="wizard-export-curve-mode"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={exportCurveMode !== 'spline'}
                  className={exportCurveMode !== 'spline' ? 'active' : undefined}
                  data-test="wizard-export-mode-sharp"
                  disabled={busy}
                  title={t('coord.wiz.ui_243')}
                  onClick={() => setExportCurveMode('sharp')}
                >
                  {t('coord.wiz.ui_244')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={exportCurveMode === 'spline'}
                  className={exportCurveMode === 'spline' ? 'active' : undefined}
                  data-test="wizard-export-mode-spline"
                  disabled={busy}
                  title={t('coord.wiz.ui_245')}
                  onClick={() => setExportCurveMode('spline')}
                >
                  {t('coord.wiz.ui_246')}
                </button>
              </div>
              <p className="wizard-patch-tip" data-test="wizard-export-mode-hint">
                {exportCurveMode === 'spline'
                  ? t('coord.wiz.ui_245')
                  : t('coord.wiz.ui_243')}
              </p>

              {exportCurveMode === 'spline' ? (
                <AdvancedParams testId="wizard-adv-export-spline">
                  <div className="wizard-patch-slider-row">
                    <div className="wizard-patch-slider-head">
                      <span>{t('coord.wiz.ui_247', { v0: len.word() })}</span>
                      <b data-test="wizard-export-spline-tol-val">{len.fmt(splineToleranceMm, 2)}</b>
                    </div>
                    <input
                      type="range"
                      className="wizard-zslider"
                      data-test="wizard-export-spline-tol"
                      disabled={busy}
                      min={0.1}
                      max={1.5}
                      step={0.05}
                      value={clamp(splineToleranceMm, 0.1, 1.5)}
                      onChange={(e) => setSplineToleranceMm(Number(e.target.value))}
                    />
                    <div className="wizard-slider-ends">
                      <span>{t('coord.wiz.ui_248')}</span>
                      <span>{t('coord.wiz.ui_249')}</span>
                    </div>
                  </div>
                </AdvancedParams>
              ) : (
                <div className="wizard-patch-slider-row" data-test="wizard-export-sharp-settings">
                  <div className="wizard-patch-slider-head">
                    <span>{t('coord.wiz.ui_250', { v0: len.word() })}</span>
                    <b data-test="wizard-export-sharp-tol-val">{len.fmt(sharpToleranceMm, 2)}</b>
                  </div>
                  <input
                    type="range"
                    className="wizard-zslider"
                    data-test="wizard-export-sharp-tol"
                    disabled={busy}
                    min={0}
                    max={0.5}
                    step={0.02}
                    value={clamp(sharpToleranceMm, 0, 0.5)}
                    onChange={(e) => setSharpToleranceMm(Number(e.target.value))}
                  />
                  <div className="wizard-slider-ends">
                    <span>{t('coord.wiz.ui_251')}</span>
                    <span>{t('coord.wiz.ui_252')}</span>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              className="primary block"
              data-test="wizard-export-multilayer-dxf"
              disabled={!canExportMultiDxf}
              title={
                canExportMultiDxf
                  ? t('coord.wiz.ui_253')
                  : t('coord.wiz.ui_254')
              }
              onClick={handleExportMultiLayerDxf}
            >
              {t('coord.wiz.ui_255', { v0: checkedSections.length })}
            </button>
            <p className="wizard-patch-tip">
              {t('coord.wiz.ui_256')}
            </p>

            <button
              type="button"
              className="primary block"
              data-test="wizard-export-multilayer-iges"
              disabled={!canExportMultiDxf}
              title={
                canExportMultiDxf
                  ? t('coord.wiz.ui_257')
                  : t('coord.wiz.ui_254')
              }
              onClick={handleExportMultiLayerIges}
            >
              {t('coord.wiz.ui_258', { v0: checkedSections.length })}
            </button>
            <p className="wizard-patch-tip">
              {t('coord.wiz.ui_259')}
            </p>

            {/* 3D 局部貼合曲面 / 實體匯出區塊 */}
            <div className="wizard-patch-card" data-test="wizard-step4-patch-export">
              <div className="wizard-patch-row-head">
                <span>{t('coord.wiz.ui_260')}</span>
                {patchSelectedCount === 0 && (
                  <button
                    type="button"
                    className="wizard-linkbtn"
                    data-test="wizard-goto-step3-patch"
                    disabled={busy}
                    onClick={() => {
                      setStep3Mode('patch')
                      goToStep(3)
                    }}
                  >
                    {t('coord.wiz.ui_261')}
                  </button>
                )}
              </div>
              <p className="wizard-patch-tip" data-test="wizard-step4-patch-status">
                {patchSelectedCount > 0
                  ? t('coord.wiz.ui_262', { v0: patchSelectedCount.toLocaleString('en-US'), v1: patchSurfaceResolution })
                  : t('coord.wiz.ui_263')}
              </p>
              <div className="wizard-patch-actions">
                <button
                  type="button"
                  className="primary block"
                  data-test="wizard-patch-export-iges-btn"
                  disabled={!hasScan || busy || patchSelectedCount === 0}
                  title={t('coord.wiz.ui_264')}
                  onClick={handleExportPatchIges}
                >
                  {t('coord.wiz.ui_265')}
                </button>
                <p className="wizard-patch-tip" data-test="wizard-patch-nurbs-hint">
                  {t('coord.wiz.ui_266')}
                </p>
                <button
                  type="button"
                  className="block"
                  data-test="wizard-patch-export-btn"
                  disabled={!hasScan || busy || patchSelectedCount === 0}
                  title={t('coord.wiz.ui_267')}
                  onClick={handleExportPatchStl}
                >
                  {t('coord.wiz.ui_268')}
                </button>
              </div>
            </div>

            <button
              type="button"
              className="block"
              data-test="wizard-export-stl"
              disabled={!hasScan || busy}
              title={t('coord.wiz.ui_269')}
              onClick={handleExportStlClick}
            >
              {t('coord.wiz.ui_270')}
            </button>

            <button
              type="button"
              className="block wizard-subbtn"
              data-test="wizard-export-dxf"
              disabled={!canExportSingleDxf}
              title={t('coord.wiz.ui_271')}
              onClick={handleExportSingleDxfClick}
            >
              {t('coord.wiz.ui_272')}
            </button>

            {!canExportMultiDxf && hasScan && (
              <p className="wizard-hint">
                {t('coord.wiz.ui_273')}
              </p>
            )}

            {note?.step === 4 && (
              <p className={note.kind === 'err' ? 'wizard-msg err' : 'wizard-msg ok'}>{note.text}</p>
            )}

            <div className="wizard-postproc" data-test="wizard-postproc-entry">
              <div className="wizard-postproc-head">{t('coord.wiz.ui_274')}</div>
              <div className="wizard-postproc-grid">
                <button
                  type="button"
                  className="wizard-postproc-btn"
                  data-test="wizard-goto-mesh"
                  disabled={!hasMeshWorkspace}
                  title={t('coord.wiz.ui_275')}
                  onClick={() => handleEnterPostProcess('mesh')}
                >
                  {t('coord.wiz.ui_276')}
                </button>
                <button
                  type="button"
                  className="wizard-postproc-btn"
                  data-test="wizard-goto-elements"
                  title={t('coord.wiz.ui_277')}
                  onClick={() => handleEnterPostProcess('elements')}
                >
                  {t('coord.wiz.ui_278')}
                </button>
                <button
                  type="button"
                  className="wizard-postproc-btn"
                  data-test="wizard-goto-deviation"
                  title={t('coord.wiz.ui_279')}
                  onClick={() => handleEnterPostProcess('deviation')}
                >
                  {t('coord.wiz.ui_280')}
                </button>
              </div>
            </div>
          </section>
          )}
        </div>

        <div className="wizard-footer" data-test="wizard-footer">
          {activeStep > 1 ? (
            <button
              type="button"
              className="wizard-nav-btn prev"
              data-test="wizard-prev-step"
              disabled={busy}
              onClick={() => goToStep((activeStep - 1) as WizardStep)}
            >
              {t('coord.wiz.ui_281')}
            </button>
          ) : (
            <span className="wizard-footer-spacer" aria-hidden="true" />
          )}

          {activeStep < 4 ? (
            <button
              type="button"
              className="wizard-nav-btn next"
              data-test="wizard-next-step"
              disabled={busy}
              onClick={() => goToStep((activeStep + 1) as WizardStep)}
            >
              {t('coord.wiz.ui_282')}
            </button>
          ) : (
            <span className={step4Done ? 'wizard-footer-done ok' : 'wizard-footer-done'} data-test="wizard-footer-done">
              {step4Done ? t('coord.wiz.ui_283') : t('coord.wiz.ui_284')}
            </span>
          )}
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
              // 自動隱藏原始粗糙剖面線，由 EditedSectionOverlaySync 繪製細修後的 3D 輪廓避免雙影
              if (editingSection.visible) {
                toggleSectionVisible(editingSection.id)
              }
              closeEditor()
              setNote({
                step: 3,
                kind: 'ok',
                text: t('coord.wiz.msgSectionEditsApplied', {
                  name: displaySectionName(editingSection.name, lang),
                  count: updated.entities.length,
                }),
              })
            }}
            onClose={closeEditor}
          />,
          document.body,
        )}
    </>
  )
}
