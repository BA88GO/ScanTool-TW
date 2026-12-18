// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 1「智慧破洞修補」獨立 3D 覆蓋層（SceneLayer）：
// 1. 醒目橘紅色破洞邊界線框覆蓋層（掛載於 partGroup，隨模型移動）
// 2. 複用批次 C 之 3D 球形筆刷互動邏輯（左鍵塗抹標記抹除區域、右鍵與滾輪維持視角旋轉縮放）
// 3. 切出模式或切至進階後處理時徹底卸載所有覆蓋層並釋放滑鼠事件

import * as THREE from 'three'
import { INTERSECTED, NOT_INTERSECTED } from 'three-mesh-bvh'
import { t } from '../i18n'
import type { SceneLayer, SceneLayerHost } from '../viewer/sceneLayers'
import type { SceneManager } from '../viewer/SceneManager'
import type { ViewTheme } from '../viewer/viewThemes'
import { buildBinaryStl } from './patchExtractor'
import {
  getOrBuildMeshAdjacency,
  invalidateMeshAdjacencyCache,
  MAGIC_WAND_DEFAULT_ANGLE_DEG,
  magicWandSelect,
} from './meshSelectionUtils'
import { SmoothBrushSession } from './meshSmoothBrush'
import {
  runAutoErodeAndFill,
  runBrushEraseAndRefill,
  runTakeoffEraseAndFill,
  scanOpenHoles,
  transformMeshToWorld,
} from './meshHoleRepair'
import {
  runPolygonCrop,
  selectFacesInScreenPolygon,
  type ScreenPoint2D,
} from './meshPolygonCrop'
import { computeMeshSurfaceArea, decimateMeshBySurfaceArea } from './meshDecimate'
import {
  registerHoleRepairController,
  useWizardHoleRepair,
  type CropExecutionOutput,
  type DecimateExecutionOutput,
  type FlipNormalsExecutionOutput,
  type HoleBrushTool,
  type HoleLoopSummary,
  type HoleRepairController,
  type HoleRepairExecutionOutput,
  type HoleRepairMode,
  type SmoothApplyOutput,
} from './holeRepairStore'

/** 醒目橘紅色：破洞邊界線框與筆刷抹除選區高亮 */
const HOLE_WIRE_COLOR = 0xff3d00
const ERASE_MARK_COLOR = 0xf97316
const CROP_MARK_COLOR = 0xef4444
const PAINT_CURSOR_COLOR = 0xf97316
const ERASER_CURSOR_COLOR = 0xef4444
const WAND_CURSOR_COLOR = 0x7c3aed
const BRUSH_SPHERE_OPACITY = 0.18
const SMOOTH_HOVER_COLOR = 0x38bdf8
const SMOOTH_DRAG_COLOR = 0x22c55e
const SMOOTH_SPHERE_OPACITY = 0.18
const SMOOTH_PREVIEW_LIGHT = 0xd2d7de
const SMOOTH_PREVIEW_DARK = 0x9aa2ae
/** 筆刷法線夾角過濾門檻（< 75°），避免球形筆刷穿透薄壁選到背面 */
const BRUSH_NORMAL_MIN_DOT = 0.25

function ensureStlName(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') return 'scan.stl'
  return /\.stl$/i.test(trimmed) ? trimmed : `${trimmed.replace(/\.[^.]+$/, '')}.stl`
}

function repairedStlName(stem: string): string {
  const clean = stem.trim().replace(/_repaired$/i, '') || 'scan'
  return `${clean}_repaired.stl`
}

function smoothedStlName(stem: string): string {
  const clean = stem.trim().replace(/_smoothed$/i, '') || 'scan'
  return `${clean}_smoothed.stl`
}

function decimatedStlName(stem: string): string {
  const clean = stem.trim().replace(/_decimated$/i, '') || 'scan'
  return `${clean}_decimated.stl`
}

function croppedStlName(stem: string): string {
  const clean = stem.trim().replace(/_cropped$/i, '') || 'scan'
  return `${clean}_cropped.stl`
}

export class HoleRepairLayer implements SceneLayer, HoleRepairController {
  /** 與 PatchBrushLayer 同級之獨立覆蓋層順序，低於視角角標 gizmo */
  readonly order = 11
  readonly covers = false

  private readonly scene: SceneManager
  private readonly host: SceneLayerHost

  private panelVisible = false
  private tool: HoleBrushTool = 'off'
  private radiusMm = 8
  private wandAngleDeg = MAGIC_WAND_DEFAULT_ANGLE_DEG
  private smoothRadiusMm = 8
  private smoothStrength = 40
  private smoothTaubin = true
  private brushActive = false
  private smoothActive = false
  private cropActive = false
  private dragClaimed = false
  private dragging = false
  private lastClient: { x: number; y: number } | null = null

  /** 模式 B：筆刷標記欲抹除重鋪之掃描三角形索引集合 */
  private selectedFaces = new Set<number>()
  /** 多邊形裁切：預計刪除之掃描三角形索引集合 */
  private cropSelectedFaces = new Set<number>()
  private lastCropPolygon: ScreenPoint2D[] | null = null
  private lastCropViewport = { width: 0, height: 0 }

  // 4. 多邊形裁切紅色半透明高亮覆蓋層（掛載於 partGroup）
  private cropGroup = new THREE.Group()
  private cropSelectionGeometry = new THREE.BufferGeometry()
  private cropSelectionBuffer = new Float32Array(0)
  private cropSelectionNormalBuffer = new Float32Array(0)
  private cropSelectionMaterial: THREE.MeshStandardMaterial
  private cropSelectionMesh: THREE.Mesh

  // 1. 破洞邊界橘紅色線框覆蓋層（掛載於 partGroup）
  private holeGroup = new THREE.Group()
  private holeLineGeometry = new THREE.BufferGeometry()
  private holeLineMaterial: THREE.LineBasicMaterial
  private holeLines: THREE.LineSegments
  private hasHoleSegments = false

  // 2. 模式 B 抹除筆刷高亮覆蓋層與 3D 球體游標（掛載於 partGroup）
  private brushGroup = new THREE.Group()
  private selectionGeometry = new THREE.BufferGeometry()
  private selectionBuffer = new Float32Array(0)
  private selectionNormalBuffer = new Float32Array(0)
  private selectionMaterial: THREE.MeshStandardMaterial
  private selectionMesh: THREE.Mesh
  private brushCursorSphereMaterial: THREE.MeshBasicMaterial
  private brushCursorSphere: THREE.Mesh
  private brushCursorDotMaterial: THREE.MeshBasicMaterial
  private brushCursorDot: THREE.Mesh

  // 3. 模式 C 局部平滑筆刷：即時預覽網格、3D 球體游標與頂點即時高亮（掛載於 partGroup）
  private smoothGroup = new THREE.Group()
  private smoothSession: SmoothBrushSession | null = null
  private smoothPreviewGeometry: THREE.BufferGeometry | null = null
  private smoothPreviewMaterial: THREE.MeshStandardMaterial
  private smoothPreviewMesh: THREE.Mesh | null = null
  private smoothCursorSphereMaterial: THREE.MeshBasicMaterial
  private smoothCursorSphere: THREE.Mesh
  private smoothCursorDotMaterial: THREE.MeshBasicMaterial
  private smoothCursorDot: THREE.Mesh
  private smoothHighlightedVerts: number[] = []
  private smoothQueryVerts: number[] = []
  private smoothQueryWeights: number[] = []
  private readonly smoothHoverRgb = new THREE.Color(SMOOTH_HOVER_COLOR)
  private readonly smoothDragRgb = new THREE.Color(SMOOTH_DRAG_COLOR)
  private smoothStrokeDirty = false
  private hidOriginalScan = false

  // 運算暫存物件
  private readonly sphere = new THREE.Sphere()
  private readonly scratchCenter = new THREE.Vector3()
  private readonly scratchNormal = new THREE.Vector3()
  private readonly scratchNear = new THREE.Vector3()
  private readonly scratchEdge1 = new THREE.Vector3()
  private readonly scratchEdge2 = new THREE.Vector3()
  private readonly scratchMat = new THREE.Matrix4()
  private readonly scratchLocalHit = new THREE.Vector3()

  constructor(scene: SceneManager, host: SceneLayerHost) {
    this.scene = scene
    this.host = host

    // 破洞邊界醒目橘紅色線框
    this.holeLineMaterial = new THREE.LineBasicMaterial({
      color: HOLE_WIRE_COLOR,
      transparent: true,
      opacity: 0.96,
      depthTest: false,
    })
    this.holeLineGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3))
    this.holeLines = new THREE.LineSegments(this.holeLineGeometry, this.holeLineMaterial)
    this.holeLines.visible = false
    this.holeLines.renderOrder = 14
    this.holeLines.frustumCulled = false
    this.holeGroup.add(this.holeLines)
    this.holeGroup.visible = false

    // 筆刷抹除標記覆蓋網格
    this.selectionMaterial = new THREE.MeshStandardMaterial({
      color: ERASE_MARK_COLOR,
      emissive: HOLE_WIRE_COLOR,
      emissiveIntensity: 0.32,
      roughness: 0.55,
      metalness: 0.0,
      transparent: true,
      opacity: 0.62,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    this.selectionGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3))
    this.selectionGeometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(0), 3))
    this.selectionMesh = new THREE.Mesh(this.selectionGeometry, this.selectionMaterial)
    this.selectionMesh.visible = false
    this.selectionMesh.renderOrder = 5
    this.selectionMesh.frustumCulled = false
    this.brushGroup.add(this.selectionMesh)

    // 模式 B：半透明 3D 球體游標 ＋ 實心中心落點
    this.brushCursorSphereMaterial = new THREE.MeshBasicMaterial({
      color: PAINT_CURSOR_COLOR,
      transparent: true,
      opacity: BRUSH_SPHERE_OPACITY,
      depthWrite: false,
      side: THREE.FrontSide,
    })
    this.brushCursorSphere = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 24),
      this.brushCursorSphereMaterial,
    )
    this.brushCursorSphere.visible = false
    this.brushCursorSphere.renderOrder = 15
    this.brushCursorSphere.frustumCulled = false
    this.brushGroup.add(this.brushCursorSphere)

    this.brushCursorDotMaterial = new THREE.MeshBasicMaterial({
      color: PAINT_CURSOR_COLOR,
      depthTest: false,
      depthWrite: false,
    })
    this.brushCursorDot = new THREE.Mesh(
      new THREE.SphereGeometry(1, 16, 12),
      this.brushCursorDotMaterial,
    )
    this.brushCursorDot.visible = false
    this.brushCursorDot.renderOrder = 17
    this.brushCursorDot.frustumCulled = false
    this.brushGroup.add(this.brushCursorDot)
    this.brushGroup.visible = false

    // 4. 多邊形裁切紅色半透明高亮預覽網格
    this.cropSelectionMaterial = new THREE.MeshStandardMaterial({
      color: CROP_MARK_COLOR,
      emissive: 0x991b1b,
      emissiveIntensity: 0.25,
      roughness: 0.55,
      metalness: 0.0,
      transparent: true,
      opacity: 0.58,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    this.cropSelectionGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3))
    this.cropSelectionGeometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(0), 3))
    this.cropSelectionMesh = new THREE.Mesh(this.cropSelectionGeometry, this.cropSelectionMaterial)
    this.cropSelectionMesh.visible = false
    this.cropSelectionMesh.renderOrder = 6
    this.cropSelectionMesh.frustumCulled = false
    this.cropGroup.add(this.cropSelectionMesh)
    this.cropGroup.visible = false
    this.host.partGroup.add(this.cropGroup)

    // 模式 C：局部平滑即時預覽網格材質（啟用 vertexColors 以即時呈現筆刷影響範圍漸層）
    const dark = this.isDarkTheme(host.theme())
    this.smoothPreviewMaterial = new THREE.MeshStandardMaterial({
      color: dark ? SMOOTH_PREVIEW_DARK : SMOOTH_PREVIEW_LIGHT,
      roughness: 0.52,
      metalness: 0.04,
      side: THREE.DoubleSide,
      vertexColors: true,
    })

    // 模式 C：半透明 3D 球體游標 ＋ 實心中心落點
    this.smoothCursorSphereMaterial = new THREE.MeshBasicMaterial({
      color: SMOOTH_HOVER_COLOR,
      transparent: true,
      opacity: SMOOTH_SPHERE_OPACITY,
      depthWrite: false,
      side: THREE.FrontSide,
    })
    this.smoothCursorSphere = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 24),
      this.smoothCursorSphereMaterial,
    )
    this.smoothCursorSphere.visible = false
    this.smoothCursorSphere.renderOrder = 15
    this.smoothCursorSphere.frustumCulled = false
    this.smoothGroup.add(this.smoothCursorSphere)

    this.smoothCursorDotMaterial = new THREE.MeshBasicMaterial({
      color: SMOOTH_HOVER_COLOR,
      depthTest: false,
      depthWrite: false,
    })
    this.smoothCursorDot = new THREE.Mesh(
      new THREE.SphereGeometry(1, 16, 12),
      this.smoothCursorDotMaterial,
    )
    this.smoothCursorDot.visible = false
    this.smoothCursorDot.renderOrder = 17
    this.smoothCursorDot.frustumCulled = false
    this.smoothGroup.add(this.smoothCursorDot)

    this.smoothGroup.visible = false

    this.host.partGroup.add(this.holeGroup)
    this.host.partGroup.add(this.brushGroup)
    this.host.partGroup.add(this.smoothGroup)

    registerHoleRepairController(this)
    this.syncSurfaceArea()
  }

  private isDarkTheme(theme: ViewTheme): boolean {
    const c = new THREE.Color(theme.stage)
    return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.45
  }

  /** 由 React 同步精靈模式、折疊區塊展開狀態、修補模式、魔棒角度與局部平滑參數 */
  syncConfig(cfg: {
    visible: boolean
    mode: HoleRepairMode
    overlayVisible: boolean
    brushTool: HoleBrushTool
    brushRadiusMm: number
    takeoffRadiusMm?: number
    wandAngleDeg?: number
    smoothRadiusMm?: number
    smoothStrength?: number
    smoothTaubin?: boolean
  }): void {
    const nextVisible = cfg.visible
    const nextMode = cfg.mode
    const isTakeoff = nextVisible && nextMode === 'takeoff'
    const nextTool: HoleBrushTool = isTakeoff
      ? 'paint'
      : nextVisible && nextMode === 'brush'
        ? cfg.brushTool
        : 'off'
    const nextBrushActive =
      (isTakeoff && this.host.hasScan()) || (nextVisible && nextMode === 'brush' && nextTool !== 'off')
    const nextSmoothActive = nextVisible && nextMode === 'smooth' && this.host.hasScan()
    const nextCropActive = nextVisible && nextMode === 'crop' && this.host.hasScan()
    const prevInteractive = this.brushActive || this.smoothActive || this.cropActive
    const nextInteractive = nextBrushActive || nextSmoothActive || nextCropActive

    this.panelVisible = nextVisible
    this.tool = nextTool
    this.radiusMm = Math.max(0.5, isTakeoff ? (cfg.takeoffRadiusMm ?? 4) : cfg.brushRadiusMm)
    if (cfg.wandAngleDeg !== undefined) {
      this.wandAngleDeg = Math.max(5, Math.min(60, Math.round(cfg.wandAngleDeg)))
    }
    if (cfg.smoothRadiusMm !== undefined) {
      this.smoothRadiusMm = Math.max(2, Math.min(30, cfg.smoothRadiusMm))
    }
    if (cfg.smoothStrength !== undefined) {
      this.smoothStrength = Math.max(10, Math.min(100, Math.round(cfg.smoothStrength)))
    }
    if (cfg.smoothTaubin !== undefined) {
      this.smoothTaubin = cfg.smoothTaubin
    }

    this.brushActive = nextBrushActive
    this.smoothActive = nextSmoothActive
    this.cropActive = nextCropActive

    if (!nextCropActive && (this.cropSelectedFaces.size > 0 || this.lastCropPolygon !== null)) {
      this.clearPolygonCrop()
    }

    // 進入／離開模式 C（局部平滑筆刷）時，管理即時預覽網格與原網格可見度
    if (nextSmoothActive) {
      this.ensureSmoothSession()
    } else if (this.smoothSession !== null || this.hidOriginalScan) {
      this.teardownSmoothSession()
    }

    this.holeGroup.visible = nextVisible && cfg.overlayVisible && this.hasHoleSegments && !nextSmoothActive
    this.holeLines.visible = this.holeGroup.visible
    // 模式 B、抹除特徵（takeoff）與模式 C 皆使用半透明 3D 球體游標與中心落點
    const showBrushGroup = nextVisible && (nextMode === 'brush' || nextMode === 'takeoff')
    this.brushGroup.visible = showBrushGroup
    this.selectionMesh.visible = showBrushGroup && this.selectedFaces.size > 0
    this.cropGroup.visible = nextCropActive && this.cropSelectedFaces.size > 0
    this.cropSelectionMesh.visible = this.cropGroup.visible
    this.smoothGroup.visible = nextSmoothActive && this.smoothPreviewMesh !== null

    if (nextSmoothActive) {
      this.hideBrushCursor()
    } else {
      this.hideSmoothCursorAndHighlight()
    }

    if (!nextInteractive) {
      this.endStroke()
      this.hideBrushCursor()
      this.hideSmoothCursorAndHighlight()
      if (prevInteractive) this.host.setCursor('')
    }

    this.syncDragClaim(nextInteractive)
    const cursorHex =
      this.tool === 'erase'
        ? ERASER_CURSOR_COLOR
        : this.tool === 'wand'
          ? WAND_CURSOR_COLOR
          : PAINT_CURSOR_COLOR
    this.brushCursorSphereMaterial.color.setHex(cursorHex)
    this.brushCursorDotMaterial.color.setHex(cursorHex)
    this.host.invalidate()
  }

  private syncDragClaim(on: boolean): void {
    if (this.dragClaimed === on) return
    this.dragClaimed = on
    // 僅佔用滑鼠左鍵拖曳，滑鼠右鍵、中鍵、Shift+左鍵與滾輪完整保留給視角導覽
    this.host.claimDrag(on, true)
  }

  // ---- SceneLayer 事件（一律箭頭函式綁定 this） -------------------------------

  pointerDown = (e: PointerEvent): boolean => {
    if ((!this.brushActive && !this.smoothActive) || !this.host.hasScan()) return false
    if (e.pointerType === 'touch') return false
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return false

    // 模式 C：局部平滑筆刷（左鍵拖曳即時平滑，右鍵與滾輪維持視角導覽）
    if (this.smoothActive) {
      if (e.altKey || !this.smoothSession || !this.smoothPreviewMesh) return false
      e.preventDefault()
      this.dragging = true
      this.lastClient = { x: e.clientX, y: e.clientY }
      this.smoothStrokeDirty = false
      this.smoothSession.beginStroke()
      this.smoothDabAt(e.clientX, e.clientY)
      document.addEventListener('pointermove', this.onDocMove)
      document.addEventListener('pointerup', this.onDocUp)
      document.addEventListener('pointercancel', this.onDocUp)
      return true
    }

    // 模式 B：魔棒連續面選取（左鍵加入、Alt + 左鍵減去）
    if (this.tool === 'wand') {
      e.preventDefault()
      this.wandSelectAt(e.clientX, e.clientY, e.altKey)
      return true
    }

    if (e.altKey) return false

    e.preventDefault()
    this.dragging = true
    this.lastClient = { x: e.clientX, y: e.clientY }
    this.dabAt(e.clientX, e.clientY)
    document.addEventListener('pointermove', this.onDocMove)
    document.addEventListener('pointerup', this.onDocUp)
    document.addEventListener('pointercancel', this.onDocUp)
    return true
  }

  click = (): boolean => {
    return this.brushActive || this.smoothActive
  }

  hover = (at: { x: number; y: number } | null, covered: boolean): boolean => {
    const interactive = this.brushActive || this.smoothActive
    if (!interactive || covered || !at || !this.host.hasScan()) {
      let dirty = false
      if (this.hideBrushCursor()) {
        dirty = true
      }
      if (this.hideSmoothCursorAndHighlight()) {
        dirty = true
      }
      if (dirty) this.host.invalidate()
      if (interactive) this.host.setCursor('')
      return false
    }

    if (this.smoothActive) {
      const hit = this.pickSmoothPreview(at.x, at.y)
      if (!hit) {
        if (this.hideSmoothCursorAndHighlight()) {
          this.host.invalidate()
        }
        this.host.setCursor('crosshair')
        return false
      }
      this.hideBrushCursor()
      this.placeSmoothCursor(hit.point, this.smoothRadiusMm, false)
      const cands = this.collectSmoothCandidates(hit.point, this.smoothRadiusMm)
      this.updateSmoothHighlight(hit.point, hit.normal, this.smoothRadiusMm, cands, false)
      this.host.setCursor('crosshair')
      this.host.invalidate()
      return true
    }

    const hit = this.host.pickScan(at.x, at.y)
    if (!hit) {
      if (this.hideBrushCursor()) {
        this.host.invalidate()
      }
      this.host.setCursor('crosshair')
      return false
    }

    const displayRadius =
      this.tool === 'wand'
        ? Math.max(0.8, this.host.worldPerPixel() * 10)
        : this.radiusMm
    this.placeBrushCursor(hit.point, displayRadius)
    this.host.setCursor('crosshair')
    this.host.invalidate()
    return true
  }

  navTargets = (): THREE.Object3D[] => {
    return this.smoothActive && this.smoothPreviewMesh && this.smoothPreviewMesh.visible
      ? [this.smoothPreviewMesh]
      : []
  }

  themeChanged = (theme: ViewTheme): void => {
    const dark = this.isDarkTheme(theme)
    this.smoothPreviewMaterial.color.setHex(dark ? SMOOTH_PREVIEW_DARK : SMOOTH_PREVIEW_LIGHT)
    this.host.invalidate()
  }

  partMoved = (): void => {
    invalidateMeshAdjacencyCache(this.scene.scanMesh()?.positions)
    if (this.smoothSession !== null) {
      this.teardownSmoothSession()
      if (this.smoothActive) {
        this.ensureSmoothSession()
      }
    }
    if (this.selectedFaces.size > 0) {
      this.rebuildSelectionOverlay()
    }
    this.host.invalidate()
  }

  scanReplaced = (): void => {
    invalidateMeshAdjacencyCache(this.scene.scanMesh()?.positions)
    this.teardownSmoothSession()
    this.clearHoleOverlay()
    this.clearBrushSelection()
    this.syncSurfaceArea()
  }

  private syncSurfaceArea(): number {
    const scanMesh = this.scene.scanMesh()
    const area = scanMesh ? computeMeshSurfaceArea(scanMesh) : 0
    useWizardHoleRepair.getState().setMeshSurfaceAreaMm2(area)
    return area
  }

  getSurfaceAreaMm2(): number {
    const current = useWizardHoleRepair.getState().meshSurfaceAreaMm2
    if (current > 0) return current
    return this.syncSurfaceArea()
  }

  runSurfaceAreaDecimate(
    targetFaces: number,
    stem: string,
    origFileName: string,
  ): DecimateExecutionOutput {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) {
      throw new Error(t('wiz.err.noScanLoaded'))
    }
    this.host.partGroup.updateMatrixWorld(true)
    this.scratchMat.copy(this.host.partGroup.matrixWorld)

    const snapshot = this.buildCurrentSnapshot(scanMesh, this.scratchMat.elements, origFileName)
    const world = transformMeshToWorld(
      { positions: scanMesh.positions, indices: scanMesh.indices },
      this.scratchMat.elements,
    )
    const result = decimateMeshBySurfaceArea(world, targetFaces)
    const stlBytes = buildBinaryStl(result.positions, result.indices)
    const outName = decimatedStlName(stem)
    const file = new File([stlBytes.slice().buffer], outName, { type: 'application/octet-stream' })

    return {
      file,
      snapshot,
      triangleCount: result.triangleCount,
      totalArea: result.totalArea,
      cellSize: result.cellSize,
    }
  }

  flipNormals(stem: string, origFileName: string): FlipNormalsExecutionOutput {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) {
      throw new Error(t('wiz.err.noScanLoaded'))
    }
    this.host.partGroup.updateMatrixWorld(true)
    this.scratchMat.copy(this.host.partGroup.matrixWorld)

    const snapshot = this.buildCurrentSnapshot(scanMesh, this.scratchMat.elements, origFileName)
    const world = transformMeshToWorld(
      { positions: scanMesh.positions, indices: scanMesh.indices },
      this.scratchMat.elements,
    )
    const flippedIndices = new Uint32Array(world.indices.length)
    for (let i = 0; i + 2 < world.indices.length; i += 3) {
      flippedIndices[i] = world.indices[i]
      flippedIndices[i + 1] = world.indices[i + 2]
      flippedIndices[i + 2] = world.indices[i + 1]
    }
    const stlBytes = buildBinaryStl(world.positions, flippedIndices)
    const outName = `${stem}_flipped.stl`
    const file = new File([stlBytes.slice().buffer], outName, { type: 'application/octet-stream' })

    return {
      file,
      stlBytes,
      snapshot,
      triangleCount: Math.floor(flippedIndices.length / 3),
    }
  }

  dispose = (): void => {
    this.endStroke()
    this.teardownSmoothSession()
    this.syncDragClaim(false)
    if (this.brushActive || this.smoothActive) this.host.setCursor('')
    registerHoleRepairController(null)

    this.host.partGroup.remove(this.holeGroup)
    this.host.partGroup.remove(this.brushGroup)
    this.host.partGroup.remove(this.cropGroup)
    this.host.partGroup.remove(this.smoothGroup)
    this.holeLineGeometry.dispose()
    this.holeLineMaterial.dispose()
    this.selectionGeometry.dispose()
    this.selectionMaterial.dispose()
    this.cropSelectionGeometry.dispose()
    this.cropSelectionMaterial.dispose()
    this.brushCursorSphere.geometry.dispose()
    this.brushCursorSphereMaterial.dispose()
    this.brushCursorDot.geometry.dispose()
    this.brushCursorDotMaterial.dispose()
    this.smoothCursorSphere.geometry.dispose()
    this.smoothCursorSphereMaterial.dispose()
    this.smoothCursorDot.geometry.dispose()
    this.smoothCursorDotMaterial.dispose()
    this.smoothPreviewMaterial.dispose()
  }

  // ---- 3D 球形筆刷拖曳互動（複用批次 C 互動邏輯） -----------------------------

  private onDocMove = (e: PointerEvent): void => {
    if (!this.dragging) return
    if ((e.buttons & 1) === 0) {
      this.endStroke()
      return
    }
    const prev = this.lastClient
    const cx = e.clientX
    const cy = e.clientY
    const activeRadius = this.smoothActive ? this.smoothRadiusMm : this.radiusMm
    if (prev) {
      const distPx = Math.hypot(cx - prev.x, cy - prev.y)
      const wpp = Math.max(this.host.worldPerPixel(), 1e-6)
      const brushPx = Math.max(8, activeRadius / wpp)
      const stepPx = Math.max(6, brushPx * (this.smoothActive ? 0.45 : 0.35))
      const steps = Math.min(this.smoothActive ? 4 : 6, Math.max(1, Math.ceil(distPx / stepPx)))
      for (let i = 1; i <= steps; i++) {
        const t = i / steps
        const x = prev.x + (cx - prev.x) * t
        const y = prev.y + (cy - prev.y) * t
        if (this.smoothActive) this.smoothDabAt(x, y)
        else this.dabAt(x, y)
      }
    } else {
      if (this.smoothActive) this.smoothDabAt(cx, cy)
      else this.dabAt(cx, cy)
    }
    this.lastClient = { x: cx, y: cy }
  }

  private onDocUp = (): void => {
    this.endStroke()
  }

  private endStroke(): void {
    if (!this.dragging) return
    this.dragging = false
    this.lastClient = null
    document.removeEventListener('pointermove', this.onDocMove)
    document.removeEventListener('pointerup', this.onDocUp)
    document.removeEventListener('pointercancel', this.onDocUp)

    if (this.smoothSession) {
      const committed = this.smoothSession.endStroke()
      if (committed || this.smoothStrokeDirty) {
        this.smoothStrokeDirty = false
        this.refitSmoothPreviewBvh()
        useWizardHoleRepair
          .getState()
          .setSmoothSessionInfo(this.smoothSession.undoCount(), this.smoothSession.lockedVertexCount)
      }
      // 放開左鍵結束塗抹後立即清除高亮色並還原游標色，確保不干擾檢視平滑結果
      this.clearSmoothHighlight()
      this.smoothCursorSphereMaterial.color.setHex(SMOOTH_HOVER_COLOR)
      this.smoothCursorDotMaterial.color.setHex(SMOOTH_HOVER_COLOR)
      this.host.invalidate()
    }
  }

  private hideBrushCursor(): boolean {
    let changed = false
    if (this.brushCursorSphere.visible) {
      this.brushCursorSphere.visible = false
      changed = true
    }
    if (this.brushCursorDot.visible) {
      this.brushCursorDot.visible = false
      changed = true
    }
    return changed
  }

  private placeBrushCursor(
    point: readonly [number, number, number],
    displayRadius = this.radiusMm,
  ): void {
    this.brushCursorSphere.position.set(point[0], point[1], point[2])
    this.brushCursorSphere.scale.setScalar(displayRadius)
    this.brushCursorSphere.visible = true

    const dotRadius = Math.max(0.2, Math.min(displayRadius * 0.12, this.host.worldPerPixel() * 4.5))
    this.brushCursorDot.position.set(point[0], point[1], point[2])
    this.brushCursorDot.scale.setScalar(dotRadius)
    this.brushCursorDot.visible = true
  }

  /** 模式 B：魔棒依夾角連續面選取（左鍵加入選區；Alt + 左鍵從選區減去該連續面） */
  private wandSelectAt(clientX: number, clientY: number, subtract: boolean): void {
    const hit = this.host.pickScan(clientX, clientY)
    if (!hit) return

    this.placeBrushCursor(hit.point, Math.max(0.8, this.host.worldPerPixel() * 10))

    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) return
    const totalTris = Math.floor(scanMesh.indices.length / 3)
    if (hit.faceIndex < 0 || hit.faceIndex >= totalTris) return

    const adj = getOrBuildMeshAdjacency(scanMesh.positions, scanMesh.indices)
    const region = magicWandSelect(adj, hit.faceIndex, this.wandAngleDeg)
    if (region.length === 0) return

    const prevSize = this.selectedFaces.size
    if (subtract) {
      for (let i = 0; i < region.length; i++) {
        this.selectedFaces.delete(region[i])
      }
    } else {
      for (let i = 0; i < region.length; i++) {
        this.selectedFaces.add(region[i])
      }
    }

    if (this.selectedFaces.size !== prevSize) {
      this.rebuildSelectionOverlay()
      useWizardHoleRepair.getState().setBrushSelectedCount(this.selectedFaces.size)
    }
    this.host.invalidate()
  }

  // ---- 模式 C：局部平滑筆刷（60fps 即時預覽網格管理） -------------------------

  private ensureSmoothSession(): void {
    if (this.smoothSession && this.smoothPreviewMesh) return
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) return

    const session = new SmoothBrushSession(scanMesh.positions, scanMesh.indices)
    const geo = new THREE.BufferGeometry()
    // 使用獨立複本建立預覽幾何，避免 three-mesh-bvh 的 computeBoundsTree() 原地重排 index 破壞 session.indices 與鄰接表
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(session.positions), 3))
    const initColors = new Float32Array(session.vertexCount * 3)
    initColors.fill(1)
    geo.setAttribute('color', new THREE.BufferAttribute(initColors, 3))
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(session.indices), 1))
    this.smoothHighlightedVerts.length = 0
    geo.computeVertexNormals()
    const initNrm = geo.getAttribute('normal') as THREE.BufferAttribute | undefined
    if (initNrm) {
      session.normals.set(initNrm.array as Float32Array)
    }
    geo.computeBoundingBox()
    geo.computeBoundingSphere()
    geo.computeBoundsTree()

    const mesh = new THREE.Mesh(geo, this.smoothPreviewMaterial)
    mesh.renderOrder = 2
    mesh.frustumCulled = false

    this.smoothSession = session
    this.smoothPreviewGeometry = geo
    this.smoothPreviewMesh = mesh
    this.smoothGroup.add(mesh)
    this.smoothGroup.visible = true

    // 暫時隱藏原網格避免與即時預覽網格重疊閃爍
    if (this.scene.scanShown()) {
      this.scene.setScanVisible(false)
      this.hidOriginalScan = true
    }

    useWizardHoleRepair.getState().setSmoothSessionInfo(0, session.lockedVertexCount)
    this.host.invalidate()
  }

  /** 將焊接頂點座標完整寫回 Three.js 預覽網格，強制重算頂點法線並同步回 session.normals */
  private syncSmoothPreviewGeometry(): void {
    if (!this.smoothSession || !this.smoothPreviewGeometry) return
    const posAttr = this.smoothPreviewGeometry.getAttribute('position') as THREE.BufferAttribute
    ;(posAttr.array as Float32Array).set(this.smoothSession.positions)
    posAttr.needsUpdate = true
    this.smoothPreviewGeometry.computeVertexNormals()
    const nrmAttr = this.smoothPreviewGeometry.getAttribute('normal') as THREE.BufferAttribute | undefined
    if (nrmAttr) {
      nrmAttr.needsUpdate = true
      this.smoothSession.normals.set(nrmAttr.array as Float32Array)
    }
  }

  private teardownSmoothSession(): void {
    if (this.smoothPreviewMesh) {
      this.smoothGroup.remove(this.smoothPreviewMesh)
      this.smoothPreviewMesh = null
    }
    if (this.smoothPreviewGeometry) {
      const geo = this.smoothPreviewGeometry as THREE.BufferGeometry & {
        disposeBoundsTree?: () => void
      }
      geo.disposeBoundsTree?.()
      geo.dispose()
      this.smoothPreviewGeometry = null
    }
    this.smoothSession = null
    this.smoothStrokeDirty = false
    this.smoothHighlightedVerts.length = 0
    this.smoothCursorSphere.visible = false
    this.smoothCursorDot.visible = false
    this.smoothGroup.visible = false

    // 務必還原原網格可見度
    if (this.hidOriginalScan) {
      this.hidOriginalScan = false
      this.scene.setScanVisible(true)
    }
    useWizardHoleRepair.getState().setSmoothSessionInfo(0, 0)
  }

  private refitSmoothPreviewBvh(): void {
    if (!this.smoothPreviewGeometry) return
    const bvh = (
      this.smoothPreviewGeometry as THREE.BufferGeometry & {
        boundsTree?: { refit: () => void }
      }
    ).boundsTree
    bvh?.refit()
  }

  private pickSmoothPreview(
    clientX: number,
    clientY: number,
  ): { point: [number, number, number]; normal: [number, number, number] } | null {
    if (!this.smoothPreviewMesh) return null
    this.host.partGroup.updateMatrixWorld(true)
    this.host.setPickRay(clientX, clientY)
    const hits = this.host.raycaster.intersectObject(this.smoothPreviewMesh, false)
    if (hits.length === 0) return null
    const first = hits[0]
    // intersectObject 回傳之 hit.point 為世界座標，轉為 partGroup 局部座標以對齊 session.positions
    this.scratchLocalHit.copy(first.point)
    this.host.partGroup.worldToLocal(this.scratchLocalHit)

    const n = first.face?.normal
    const nx = n ? n.x : 0
    const ny = n ? n.y : 0
    const nz = n ? n.z : 1
    return {
      point: [this.scratchLocalHit.x, this.scratchLocalHit.y, this.scratchLocalHit.z],
      normal: [nx, ny, nz],
    }
  }

  private placeSmoothCursor(
    point: readonly [number, number, number],
    radiusMm: number,
    isDragging: boolean,
  ): void {
    const hex = isDragging ? SMOOTH_DRAG_COLOR : SMOOTH_HOVER_COLOR
    this.smoothCursorSphereMaterial.color.setHex(hex)
    this.smoothCursorDotMaterial.color.setHex(hex)

    this.smoothCursorSphere.position.set(point[0], point[1], point[2])
    this.smoothCursorSphere.scale.setScalar(radiusMm)
    this.smoothCursorSphere.visible = true

    const dotRadius = Math.max(0.2, Math.min(radiusMm * 0.12, this.host.worldPerPixel() * 4.5))
    this.smoothCursorDot.position.set(point[0], point[1], point[2])
    this.smoothCursorDot.scale.setScalar(dotRadius)
    this.smoothCursorDot.visible = true
  }

  private collectSmoothCandidates(
    center: readonly [number, number, number],
    radius: number,
  ): number[] | undefined {
    if (!this.smoothPreviewGeometry) return undefined
    const geoIndex = this.smoothPreviewGeometry.getIndex()
    const bvh = (
      this.smoothPreviewGeometry as THREE.BufferGeometry & {
        boundsTree?: {
          shapecast: (cb: {
            intersectsBounds: (box: THREE.Box3) => number
            intersectsTriangle: (tri: THREE.Triangle, triIndex: number) => boolean
          }) => void
        }
      }
    ).boundsTree

    if (!bvh || !geoIndex) return undefined

    const centre = this.scratchCenter.set(center[0], center[1], center[2])
    const candidateVerts: number[] = []
    this.sphere.center.copy(centre)
    this.sphere.radius = radius * 1.05
    const near = this.scratchNear
    const r2 = this.sphere.radius * this.sphere.radius
    const idxArr = geoIndex.array

    bvh.shapecast({
      intersectsBounds: (box) => (this.sphere.intersectsBox(box) ? INTERSECTED : NOT_INTERSECTED),
      intersectsTriangle: (tri, triIndex) => {
        tri.closestPointToPoint(centre, near)
        if (near.distanceToSquared(centre) <= r2) {
          const base = triIndex * 3
          candidateVerts.push(idxArr[base], idxArr[base + 1], idxArr[base + 2])
        }
        return false
      },
    })
    return candidateVerts
  }

  /** 僅還原上一幀被染色的頂點，嚴禁重刷整顆模型頂點顏色 */
  private clearSmoothHighlight(): boolean {
    if (this.smoothHighlightedVerts.length === 0) return false
    const colorAttr = this.smoothPreviewGeometry?.getAttribute('color') as
      | THREE.BufferAttribute
      | undefined
    if (colorAttr) {
      const arr = colorAttr.array as Float32Array
      const prev = this.smoothHighlightedVerts
      for (let i = 0; i < prev.length; i++) {
        const base = prev[i] * 3
        arr[base] = 1
        arr[base + 1] = 1
        arr[base + 2] = 1
      }
      colorAttr.needsUpdate = true
    }
    this.smoothHighlightedVerts.length = 0
    return true
  }

  private hideSmoothCursorAndHighlight(): boolean {
    let changed = false
    if (this.smoothCursorSphere.visible) {
      this.smoothCursorSphere.visible = false
      changed = true
    }
    if (this.smoothCursorDot.visible) {
      this.smoothCursorDot.visible = false
      changed = true
    }
    if (this.clearSmoothHighlight()) {
      changed = true
    }
    return changed
  }

  private updateSmoothHighlight(
    center: readonly [number, number, number],
    hitNormal: readonly [number, number, number],
    radiusMm: number,
    candidateVerts: readonly number[] | undefined,
    isDragging: boolean,
  ): void {
    if (!this.smoothSession || !this.smoothPreviewGeometry) return
    const colorAttr = this.smoothPreviewGeometry.getAttribute('color') as
      | THREE.BufferAttribute
      | undefined
    if (!colorAttr) return

    const arr = colorAttr.array as Float32Array
    const prev = this.smoothHighlightedVerts
    let touched = prev.length > 0
    for (let i = 0; i < prev.length; i++) {
      const base = prev[i] * 3
      arr[base] = 1
      arr[base + 1] = 1
      arr[base + 2] = 1
    }
    prev.length = 0

    const count = this.smoothSession.queryAffectedVertices(
      center,
      hitNormal,
      radiusMm,
      candidateVerts,
      this.smoothQueryVerts,
      this.smoothQueryWeights,
    )

    if (count > 0) {
      touched = true
      const rgb = isDragging ? this.smoothDragRgb : this.smoothHoverRgb
      const hr = rgb.r
      const hg = rgb.g
      const hb = rgb.b
      const verts = this.smoothQueryVerts
      const weights = this.smoothQueryWeights

      for (let i = 0; i < count; i++) {
        const v = verts[i]
        const w = weights[i]
        const base = v * 3
        arr[base] = 1 + (hr - 1) * w
        arr[base + 1] = 1 + (hg - 1) * w
        arr[base + 2] = 1 + (hb - 1) * w
        prev.push(v)
      }
    }

    if (touched) {
      colorAttr.needsUpdate = true
    }
  }

  private smoothDabAt(clientX: number, clientY: number): void {
    if (!this.smoothSession || !this.smoothPreviewGeometry) return
    const hit = this.pickSmoothPreview(clientX, clientY)
    if (!hit) return

    const radius = this.smoothRadiusMm
    this.hideBrushCursor()
    this.placeSmoothCursor(hit.point, radius, true)
    const candidateVerts = this.collectSmoothCandidates(hit.point, radius)

    const moved = this.smoothSession.applyDab({
      center: hit.point,
      hitNormal: hit.normal,
      radiusMm: radius,
      strengthPercent: this.smoothStrength,
      taubin: this.smoothTaubin,
      candidateVertices: candidateVerts,
    })

    if (moved > 0) {
      this.smoothStrokeDirty = true
      this.syncSmoothPreviewGeometry()
    }
    this.updateSmoothHighlight(hit.point, hit.normal, radius, candidateVerts, true)
    this.host.invalidate()
  }

  private dabAt(clientX: number, clientY: number): void {
    const hit = this.host.pickScan(clientX, clientY)
    if (!hit) return

    this.placeBrushCursor(hit.point)

    const scanMesh = this.scene.scanMesh()
    const scanGeo = this.scene.scanGeometry()
    if (!scanMesh || !scanGeo) return

    const erase = this.tool === 'erase'
    const radius = this.radiusMm
    const r2 = radius * radius
    const centre = this.scratchCenter.set(hit.point[0], hit.point[1], hit.point[2])
    const hitNormal = this.scratchNormal.set(hit.normal[0], hit.normal[1], hit.normal[2])
    if (hitNormal.lengthSq() > 1e-12) hitNormal.normalize()

    const prevSize = this.selectedFaces.size
    const totalTris = Math.floor(scanMesh.indices.length / 3)
    if (hit.faceIndex >= 0 && hit.faceIndex < totalTris) {
      if (erase) this.selectedFaces.delete(hit.faceIndex)
      else this.selectedFaces.add(hit.faceIndex)
    }

    const bvh = (scanGeo as THREE.BufferGeometry & { boundsTree?: { shapecast: (cb: {
      intersectsBounds: (box: THREE.Box3) => number
      intersectsTriangle: (tri: THREE.Triangle, triIndex: number) => boolean
    }) => void } }).boundsTree

    if (bvh) {
      this.sphere.center.copy(centre)
      this.sphere.radius = radius
      const near = this.scratchNear
      const edge1 = this.scratchEdge1
      const edge2 = this.scratchEdge2

      bvh.shapecast({
        intersectsBounds: (box) => (this.sphere.intersectsBox(box) ? INTERSECTED : NOT_INTERSECTED),
        intersectsTriangle: (tri, triIndex) => {
          tri.closestPointToPoint(centre, near)
          if (near.distanceToSquared(centre) > r2) return false
          edge1.subVectors(tri.b, tri.a)
          edge2.subVectors(tri.c, tri.a)
          edge1.cross(edge2)
          const nLenSq = edge1.lengthSq()
          if (nLenSq <= 1e-24) return false
          if (edge1.dot(hitNormal) <= BRUSH_NORMAL_MIN_DOT * Math.sqrt(nLenSq)) return false
          if (erase) this.selectedFaces.delete(triIndex)
          else this.selectedFaces.add(triIndex)
          return false
        },
      })
    } else {
      const pos = scanMesh.positions
      const idx = scanMesh.indices
      const cx = centre.x, cy = centre.y, cz = centre.z
      const hnx = hitNormal.x, hny = hitNormal.y, hnz = hitNormal.z
      for (let t = 0; t < totalTris; t++) {
        const ia = idx[t * 3] * 3
        const ib = idx[t * 3 + 1] * 3
        const ic = idx[t * 3 + 2] * 3
        const mx = (pos[ia] + pos[ib] + pos[ic]) / 3 - cx
        const my = (pos[ia + 1] + pos[ib + 1] + pos[ic + 1]) / 3 - cy
        const mz = (pos[ia + 2] + pos[ib + 2] + pos[ic + 2]) / 3 - cz
        if (mx * mx + my * my + mz * mz > r2) continue

        const ux = pos[ib] - pos[ia], uy = pos[ib + 1] - pos[ia + 1], uz = pos[ib + 2] - pos[ia + 2]
        const vx = pos[ic] - pos[ia], vy = pos[ic + 1] - pos[ia + 1], vz = pos[ic + 2] - pos[ia + 2]
        const nx = uy * vz - uz * vy
        const ny = uz * vx - ux * vz
        const nz = ux * vy - uy * vx
        const nLen = Math.hypot(nx, ny, nz)
        if (nLen <= 1e-12) continue
        if ((nx * hnx + ny * hny + nz * hnz) / nLen <= BRUSH_NORMAL_MIN_DOT) continue

        if (erase) this.selectedFaces.delete(t)
        else this.selectedFaces.add(t)
      }
    }

    if (this.selectedFaces.size !== prevSize) {
      this.rebuildSelectionOverlay()
      useWizardHoleRepair.getState().setBrushSelectedCount(this.selectedFaces.size)
    }
    this.host.invalidate()
  }

  private rebuildSelectionOverlay(): void {
    const count = this.selectedFaces.size
    const scanMesh = this.scene.scanMesh()
    if (count === 0 || !scanMesh) {
      this.selectionMesh.visible = false
      this.selectionGeometry.setDrawRange(0, 0)
      return
    }

    const neededFloats = count * 9
    if (this.selectionBuffer.length < neededFloats) {
      const nextCap = Math.max(neededFloats, Math.ceil(this.selectionBuffer.length * 1.5), 9000)
      this.selectionBuffer = new Float32Array(nextCap)
      this.selectionNormalBuffer = new Float32Array(nextCap)
      this.selectionGeometry.setAttribute('position', new THREE.BufferAttribute(this.selectionBuffer, 3))
      this.selectionGeometry.setAttribute('normal', new THREE.BufferAttribute(this.selectionNormalBuffer, 3))
    }

    const pos = scanMesh.positions
    const idx = scanMesh.indices
    const totalTris = Math.floor(idx.length / 3)
    const out = this.selectionBuffer
    const outN = this.selectionNormalBuffer
    let ptr = 0

    for (const fi of this.selectedFaces) {
      if (fi < 0 || fi >= totalTris) continue
      const a = idx[fi * 3] * 3
      const b = idx[fi * 3 + 1] * 3
      const c = idx[fi * 3 + 2] * 3
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2]
      const bx = pos[b], by = pos[b + 1], bz = pos[b + 2]
      const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2]

      const ux = bx - ax, uy = by - ay, uz = bz - az
      const vx = cx - ax, vy = cy - ay, vz = cz - az
      let nx = uy * vz - uz * vy
      let ny = uz * vx - ux * vz
      let nz = ux * vy - uy * vx
      const nLen = Math.hypot(nx, ny, nz)
      if (nLen > 1e-12) {
        nx /= nLen; ny /= nLen; nz /= nLen
      } else {
        nx = 0; ny = 0; nz = 1
      }

      out[ptr] = ax; outN[ptr++] = nx
      out[ptr] = ay; outN[ptr++] = ny
      out[ptr] = az; outN[ptr++] = nz
      out[ptr] = bx; outN[ptr++] = nx
      out[ptr] = by; outN[ptr++] = ny
      out[ptr] = bz; outN[ptr++] = nz
      out[ptr] = cx; outN[ptr++] = nx
      out[ptr] = cy; outN[ptr++] = ny
      out[ptr] = cz; outN[ptr++] = nz
    }

    const posAttr = this.selectionGeometry.getAttribute('position') as THREE.BufferAttribute
    const nrmAttr = this.selectionGeometry.getAttribute('normal') as THREE.BufferAttribute
    posAttr.needsUpdate = true
    nrmAttr.needsUpdate = true
    this.selectionGeometry.setDrawRange(0, ptr / 3)
    this.selectionMesh.visible = ptr > 0
  }

  // ---- HoleRepairController 介面實作 -----------------------------------------

  scanHoles(): { total: number; loops: HoleLoopSummary[] } {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) {
      throw new Error(t('wiz.err.noScanLoaded'))
    }

    const res = scanOpenHoles({
      positions: scanMesh.positions,
      indices: scanMesh.indices,
    })

    // 合併所有破洞邊界線段至橘紅色 LineSegments 覆蓋層
    let totalFloats = 0
    for (const lp of res.loops) totalFloats += lp.segmentPositions.length
    const merged = new Float32Array(totalFloats)
    let offset = 0
    for (const lp of res.loops) {
      merged.set(lp.segmentPositions, offset)
      offset += lp.segmentPositions.length
    }

    this.holeLineGeometry.setAttribute('position', new THREE.BufferAttribute(merged, 3))
    this.holeLineGeometry.setDrawRange(0, totalFloats / 3)
    this.hasHoleSegments = totalFloats > 0
    this.holeGroup.visible = this.panelVisible && this.hasHoleSegments
    this.holeLines.visible = this.holeGroup.visible

    const loops: HoleLoopSummary[] = res.loops.map((lp) => ({
      id: lp.id,
      diameterMm: lp.diameterMm,
      edgeCount: lp.edgeCount,
    }))
    useWizardHoleRepair.getState().setScanResult(loops, this.hasHoleSegments)
    this.host.invalidate()
    return { total: loops.length, loops }
  }

  clearHoleOverlay(): void {
    this.hasHoleSegments = false
    this.holeLineGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3))
    this.holeLineGeometry.setDrawRange(0, 0)
    this.holeLines.visible = false
    this.holeGroup.visible = false
    this.host.invalidate()
  }

  clearBrushSelection(): void {
    this.selectedFaces.clear()
    this.selectionMesh.visible = false
    this.selectionGeometry.setDrawRange(0, 0)
    useWizardHoleRepair.getState().setBrushSelectedCount(0)
    this.host.invalidate()
  }

  private buildCurrentSnapshot(
    scanMesh: { positions: Float32Array; indices: Uint32Array },
    worldElements: ArrayLike<number>,
    origFileName: string,
  ): { fileName: string; stlBytes: Uint8Array } {
    const world = transformMeshToWorld(scanMesh, worldElements)
    const stlBytes = buildBinaryStl(world.positions, world.indices)
    return {
      fileName: ensureStlName(origFileName),
      stlBytes,
    }
  }

  runAutoRepair(stem: string, origFileName: string): HoleRepairExecutionOutput {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) {
      throw new Error(t('wiz.err.noScanLoaded'))
    }
    this.host.partGroup.updateMatrixWorld(true)
    this.scratchMat.copy(this.host.partGroup.matrixWorld)

    const s = useWizardHoleRepair.getState()
    const snapshot = this.buildCurrentSnapshot(scanMesh, this.scratchMat.elements, origFileName)
    const result = runAutoErodeAndFill(
      { positions: scanMesh.positions, indices: scanMesh.indices },
      this.scratchMat.elements,
      {
        erodeRings: s.erodeRings,
        maxHoleDiameterMm: s.maxHoleDiameterMm,
        smoothFill: s.smoothFill,
      },
    )

    const stlBytes = buildBinaryStl(result.positions, result.indices)
    const outName = repairedStlName(stem)
    const file = new File([stlBytes.slice().buffer], outName, { type: 'application/octet-stream' })

    return {
      file,
      stlBytes,
      snapshot,
      filledLoops: result.filledLoops,
      skippedLargeLoops: result.skippedLargeLoops,
      removedTriangles: result.removedTriangles,
      addedTriangles: result.addedTriangles,
      remainingLoops: result.remainingLoops,
      triangleCount: result.triangleCount,
    }
  }

  runBrushRepair(stem: string, origFileName: string): HoleRepairExecutionOutput {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) {
      throw new Error(t('wiz.err.noScanLoaded'))
    }
    if (this.selectedFaces.size === 0) {
      throw new Error(t('wiz.repair.errBrushEmpty'))
    }
    this.host.partGroup.updateMatrixWorld(true)
    this.scratchMat.copy(this.host.partGroup.matrixWorld)

    const s = useWizardHoleRepair.getState()
    const snapshot = this.buildCurrentSnapshot(scanMesh, this.scratchMat.elements, origFileName)
    const result = runBrushEraseAndRefill(
      { positions: scanMesh.positions, indices: scanMesh.indices },
      this.selectedFaces,
      this.scratchMat.elements,
      { smoothFill: s.smoothFill },
    )

    const stlBytes = buildBinaryStl(result.positions, result.indices)
    const outName = repairedStlName(stem)
    const file = new File([stlBytes.slice().buffer], outName, { type: 'application/octet-stream' })

    return {
      file,
      stlBytes,
      snapshot,
      filledLoops: result.filledLoops,
      skippedLargeLoops: result.skippedLargeLoops,
      removedTriangles: result.removedTriangles,
      addedTriangles: result.addedTriangles,
      remainingLoops: result.remainingLoops,
      triangleCount: result.triangleCount,
    }
  }

  runTakeoffRepair(stem: string, origFileName: string): HoleRepairExecutionOutput {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) {
      throw new Error(t('wiz.err.noScanLoaded'))
    }
    if (this.selectedFaces.size === 0) {
      throw new Error(t('wiz.repair.errTakeoffEmpty'))
    }
    this.host.partGroup.updateMatrixWorld(true)
    this.scratchMat.copy(this.host.partGroup.matrixWorld)

    const snapshot = this.buildCurrentSnapshot(scanMesh, this.scratchMat.elements, origFileName)
    const result = runTakeoffEraseAndFill(
      { positions: scanMesh.positions, indices: scanMesh.indices },
      this.selectedFaces,
      this.scratchMat.elements,
    )

    const stlBytes = buildBinaryStl(result.positions, result.indices)
    const outName = repairedStlName(stem)
    const file = new File([stlBytes.slice().buffer], outName, { type: 'application/octet-stream' })

    return {
      file,
      stlBytes,
      snapshot,
      filledLoops: result.filledLoops,
      skippedLargeLoops: result.skippedLargeLoops,
      removedTriangles: result.removedTriangles,
      addedTriangles: result.addedTriangles,
      remainingLoops: result.remainingLoops,
      triangleCount: result.triangleCount,
    }
  }

  undoSmoothStroke(): boolean {
    if (!this.smoothSession || !this.smoothPreviewGeometry) return false
    const ok = this.smoothSession.undo()
    if (!ok) return false
    this.syncSmoothPreviewGeometry()
    this.refitSmoothPreviewBvh()
    useWizardHoleRepair
      .getState()
      .setSmoothSessionInfo(this.smoothSession.undoCount(), this.smoothSession.lockedVertexCount)
    this.host.invalidate()
    return true
  }

  applySmoothResult(stem: string, origFileName: string): SmoothApplyOutput {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) {
      throw new Error(t('wiz.err.noScanLoaded'))
    }
    if (!this.smoothSession || !this.smoothSession.hasChanges()) {
      throw new Error(t('wiz.repair.errSmoothEmpty'))
    }

    this.host.partGroup.updateMatrixWorld(true)
    this.scratchMat.copy(this.host.partGroup.matrixWorld)

    const snapshot = this.buildCurrentSnapshot(scanMesh, this.scratchMat.elements, origFileName)
    const strokeCount = this.smoothSession.undoCount()
    const world = this.smoothSession.exportWorldMesh(this.scratchMat.elements)
    const stlBytes = buildBinaryStl(world.positions, world.indices)
    const outName = smoothedStlName(stem)
    const file = new File([stlBytes.slice().buffer], outName, { type: 'application/octet-stream' })
    const triangleCount = Math.floor(world.indices.length / 3)

    // 套用前卸載即時預覽網格並還原原網格可見度，接著由上層原生載入流程寫回平滑後 STL
    this.endStroke()
    this.teardownSmoothSession()
    this.host.invalidate()

    return {
      file,
      stlBytes,
      snapshot,
      triangleCount,
      strokeCount,
    }
  }

  cancelSmoothSession(): void {
    this.endStroke()
    this.teardownSmoothSession()
    this.hideBrushCursor()
    this.host.setCursor('')
    this.host.invalidate()
  }

  // ---- 多邊形裁切：螢幕空間選取預覽、紅色高亮網格與裁切執行 --------------------

  private rebuildCropSelectionOverlay(): void {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh || this.cropSelectedFaces.size === 0) {
      this.cropSelectionMesh.visible = false
      this.cropGroup.visible = false
      return
    }
    const pos = scanMesh.positions
    const idx = scanMesh.indices
    const needed = this.cropSelectedFaces.size * 9
    if (this.cropSelectionBuffer.length < needed) {
      const nextCap = Math.max(needed, this.cropSelectionBuffer.length * 2, 2700)
      this.cropSelectionBuffer = new Float32Array(nextCap)
      this.cropSelectionNormalBuffer = new Float32Array(nextCap)
      this.cropSelectionGeometry.setAttribute(
        'position',
        new THREE.BufferAttribute(this.cropSelectionBuffer, 3),
      )
      this.cropSelectionGeometry.setAttribute(
        'normal',
        new THREE.BufferAttribute(this.cropSelectionNormalBuffer, 3),
      )
    }

    const outPos = this.cropSelectionBuffer
    const outNor = this.cropSelectionNormalBuffer
    let ptr = 0
    for (const f of this.cropSelectedFaces) {
      const i0 = idx[f * 3] * 3
      const i1 = idx[f * 3 + 1] * 3
      const i2 = idx[f * 3 + 2] * 3
      const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2]
      const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2]
      const cx = pos[i2], cy = pos[i2 + 1], cz = pos[i2 + 2]
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
      let nx = e1y * e2z - e1z * e2y
      let ny = e1z * e2x - e1x * e2z
      let nz = e1x * e2y - e1y * e2x
      const len = Math.hypot(nx, ny, nz) || 1
      nx /= len
      ny /= len
      nz /= len

      outPos[ptr] = ax; outPos[ptr + 1] = ay; outPos[ptr + 2] = az
      outPos[ptr + 3] = bx; outPos[ptr + 4] = by; outPos[ptr + 5] = bz
      outPos[ptr + 6] = cx; outPos[ptr + 7] = cy; outPos[ptr + 8] = cz

      outNor[ptr] = nx; outNor[ptr + 1] = ny; outNor[ptr + 2] = nz
      outNor[ptr + 3] = nx; outNor[ptr + 4] = ny; outNor[ptr + 5] = nz
      outNor[ptr + 6] = nx; outNor[ptr + 7] = ny; outNor[ptr + 8] = nz
      ptr += 9
    }

    const posAttr = this.cropSelectionGeometry.getAttribute('position') as THREE.BufferAttribute
    const norAttr = this.cropSelectionGeometry.getAttribute('normal') as THREE.BufferAttribute
    posAttr.needsUpdate = true
    norAttr.needsUpdate = true
    this.cropSelectionGeometry.setDrawRange(0, ptr / 3)
    this.cropGroup.visible = this.cropActive && ptr > 0
    this.cropSelectionMesh.visible = this.cropGroup.visible
  }

  previewPolygonCrop(
    polygon: ReadonlyArray<ScreenPoint2D>,
    viewportWidth: number,
    viewportHeight: number,
  ): number {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh || polygon.length < 3 || viewportWidth <= 0 || viewportHeight <= 0) {
      this.clearPolygonCrop()
      return 0
    }

    this.lastCropPolygon = polygon.map((p) => ({ x: p.x, y: p.y }))
    this.lastCropViewport = { width: viewportWidth, height: viewportHeight }
    return this.refreshPolygonCropPreview()
  }

  refreshPolygonCropPreview(): number {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh || !this.lastCropPolygon || this.lastCropPolygon.length < 3) {
      this.cropSelectedFaces.clear()
      this.rebuildCropSelectionOverlay()
      useWizardHoleRepair.getState().setCropPreviewState(0, false)
      this.host.invalidate()
      return 0
    }

    this.host.partGroup.updateMatrixWorld(true)
    const cam = this.host.camera()
    cam.updateMatrixWorld(true)
    const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
    const camPos = new THREE.Vector3()
    const camDir = new THREE.Vector3()
    cam.getWorldPosition(camPos)
    cam.getWorldDirection(camDir)
    const isOrtho = (cam as THREE.OrthographicCamera).isOrthographicCamera === true

    const st = useWizardHoleRepair.getState()
    this.cropSelectedFaces = selectFacesInScreenPolygon(
      { positions: scanMesh.positions, indices: scanMesh.indices },
      this.host.partGroup.matrixWorld.elements,
      {
        viewProjectionMatrix: vp.elements,
        cameraPositionWorld: [camPos.x, camPos.y, camPos.z],
        cameraForwardWorld: [camDir.x, camDir.y, camDir.z],
        isOrthographic: isOrtho,
        viewportWidth: this.lastCropViewport.width,
        viewportHeight: this.lastCropViewport.height,
      },
      this.lastCropPolygon,
      {
        direction: st.cropDirection,
        selectThrough: st.cropSelectThrough,
      },
    )

    this.rebuildCropSelectionOverlay()
    st.setCropPreviewState(this.cropSelectedFaces.size, true)
    this.host.invalidate()
    return this.cropSelectedFaces.size
  }

  clearPolygonCrop(): void {
    this.cropSelectedFaces.clear()
    this.lastCropPolygon = null
    this.cropSelectionMesh.visible = false
    this.cropGroup.visible = false
    const st = useWizardHoleRepair.getState()
    if (st.cropSelectedCount !== 0 || st.cropPolygonClosed) {
      st.setCropPreviewState(0, false)
    }
    this.host.invalidate()
  }

  executePolygonCrop(autoCap: boolean, stem: string, origFileName: string): CropExecutionOutput {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) {
      throw new Error(t('wiz.err.noScanLoaded'))
    }
    if (this.cropSelectedFaces.size === 0) {
      throw new Error(t('wiz.repair.errCropEmpty'))
    }

    this.host.partGroup.updateMatrixWorld(true)
    this.scratchMat.copy(this.host.partGroup.matrixWorld)

    const st = useWizardHoleRepair.getState()
    const snapshot = this.buildCurrentSnapshot(scanMesh, this.scratchMat.elements, origFileName)
    const result = runPolygonCrop(
      { positions: scanMesh.positions, indices: scanMesh.indices },
      this.cropSelectedFaces,
      this.scratchMat.elements,
      {
        removeIslands: st.cropRemoveIslands,
        autoCap,
        smoothFill: st.smoothFill,
      },
    )

    const stlBytes = buildBinaryStl(result.positions, result.indices)
    const outName = croppedStlName(stem)
    const file = new File([stlBytes.slice().buffer], outName, { type: 'application/octet-stream' })

    this.clearPolygonCrop()
    return {
      file,
      stlBytes,
      snapshot,
      triangleCount: result.triangleCount,
      removedTriangles: result.removedTriangles,
      removedIslands: result.removedIslands,
      filledLoops: result.filledLoops,
      addedTriangles: result.addedTriangles,
      remainingLoops: result.remainingLoops,
    }
  }
}
