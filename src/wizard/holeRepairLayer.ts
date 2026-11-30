// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 1「智慧破洞修補」獨立 3D 覆蓋層（SceneLayer）：
// 1. 醒目橘紅色破洞邊界線框覆蓋層（掛載於 partGroup，隨模型移動）
// 2. 複用批次 C 之 3D 球形筆刷互動邏輯（左鍵塗抹標記抹除區域、右鍵與滾輪維持視角旋轉縮放）
// 3. 切出模式或切至進階後處理時徹底卸載所有覆蓋層並釋放滑鼠事件

import * as THREE from 'three'
import { INTERSECTED, NOT_INTERSECTED } from 'three-mesh-bvh'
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
  scanOpenHoles,
  transformMeshToWorld,
} from './meshHoleRepair'
import {
  registerHoleRepairController,
  useWizardHoleRepair,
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
const PAINT_RING_COLOR = 0xff3d00
const WAND_RING_COLOR = 0x7c3aed
const ERASER_RING_COLOR = 0x1e6bff
const SMOOTH_RING_COLOR = 0x0ea5e9
const SMOOTH_PREVIEW_LIGHT = 0xd2d7de
const SMOOTH_PREVIEW_DARK = 0x9aa2ae
/** 筆刷法線夾角過濾門檻（< 75°），避免球形筆刷穿透薄壁選到背面 */
const BRUSH_NORMAL_MIN_DOT = 0.25

function buildRingGeometry(segments = 48): THREE.BufferGeometry {
  const pts = new Float32Array(segments * 3)
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2
    pts[i * 3] = Math.cos(a)
    pts[i * 3 + 1] = Math.sin(a)
    pts[i * 3 + 2] = 0
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pts, 3))
  return geo
}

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
  private dragClaimed = false
  private dragging = false
  private lastClient: { x: number; y: number } | null = null

  /** 模式 B：筆刷標記欲抹除重鋪之掃描三角形索引集合 */
  private selectedFaces = new Set<number>()

  // 1. 破洞邊界橘紅色線框覆蓋層（掛載於 partGroup）
  private holeGroup = new THREE.Group()
  private holeLineGeometry = new THREE.BufferGeometry()
  private holeLineMaterial: THREE.LineBasicMaterial
  private holeLines: THREE.LineSegments
  private hasHoleSegments = false

  // 2. 模式 B 抹除筆刷高亮覆蓋層與 3D 表面指示環（掛載於 partGroup）
  private brushGroup = new THREE.Group()
  private selectionGeometry = new THREE.BufferGeometry()
  private selectionBuffer = new Float32Array(0)
  private selectionNormalBuffer = new Float32Array(0)
  private selectionMaterial: THREE.MeshStandardMaterial
  private selectionMesh: THREE.Mesh
  private ringMaterial: THREE.LineBasicMaterial
  private brushRing: THREE.LineLoop

  // 3. 模式 C 局部平滑筆刷：即時預覽網格與平滑運算工作階段（掛載於 partGroup）
  private smoothGroup = new THREE.Group()
  private smoothSession: SmoothBrushSession | null = null
  private smoothPreviewGeometry: THREE.BufferGeometry | null = null
  private smoothPreviewMaterial: THREE.MeshStandardMaterial
  private smoothPreviewMesh: THREE.Mesh | null = null
  private smoothStrokeDirty = false
  private hidOriginalScan = false

  // 運算暫存物件
  private readonly sphere = new THREE.Sphere()
  private readonly scratchCenter = new THREE.Vector3()
  private readonly scratchNormal = new THREE.Vector3()
  private readonly scratchNear = new THREE.Vector3()
  private readonly scratchEdge1 = new THREE.Vector3()
  private readonly scratchEdge2 = new THREE.Vector3()
  private readonly scratchZAxis = new THREE.Vector3(0, 0, 1)
  private readonly scratchQuat = new THREE.Quaternion()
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

    // 3D 表面筆刷指示環
    this.ringMaterial = new THREE.LineBasicMaterial({
      color: PAINT_RING_COLOR,
      transparent: true,
      opacity: 0.94,
      depthTest: false,
    })
    this.brushRing = new THREE.LineLoop(buildRingGeometry(48), this.ringMaterial)
    this.brushRing.visible = false
    this.brushRing.renderOrder = 16
    this.brushRing.frustumCulled = false
    this.brushGroup.add(this.brushRing)
    this.brushGroup.visible = false

    // 模式 C：局部平滑即時預覽網格材質
    const dark = this.isDarkTheme(host.theme())
    this.smoothPreviewMaterial = new THREE.MeshStandardMaterial({
      color: dark ? SMOOTH_PREVIEW_DARK : SMOOTH_PREVIEW_LIGHT,
      roughness: 0.52,
      metalness: 0.04,
      side: THREE.DoubleSide,
    })
    this.smoothGroup.visible = false

    this.host.partGroup.add(this.holeGroup)
    this.host.partGroup.add(this.brushGroup)
    this.host.partGroup.add(this.smoothGroup)

    registerHoleRepairController(this)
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
    wandAngleDeg?: number
    smoothRadiusMm?: number
    smoothStrength?: number
    smoothTaubin?: boolean
  }): void {
    const nextVisible = cfg.visible
    const nextMode = cfg.mode
    const nextTool: HoleBrushTool = nextVisible && nextMode === 'brush' ? cfg.brushTool : 'off'
    const nextBrushActive = nextVisible && nextMode === 'brush' && nextTool !== 'off'
    const nextSmoothActive = nextVisible && nextMode === 'smooth' && this.host.hasScan()
    const prevInteractive = this.brushActive || this.smoothActive
    const nextInteractive = nextBrushActive || nextSmoothActive

    this.panelVisible = nextVisible
    this.tool = nextTool
    this.radiusMm = Math.max(0.5, cfg.brushRadiusMm)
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

    // 進入／離開模式 C（局部平滑筆刷）時，管理即時預覽網格與原網格可見度
    if (nextSmoothActive) {
      this.ensureSmoothSession()
    } else if (this.smoothSession !== null || this.hidOriginalScan) {
      this.teardownSmoothSession()
    }

    this.holeGroup.visible = nextVisible && cfg.overlayVisible && this.hasHoleSegments && !nextSmoothActive
    this.holeLines.visible = this.holeGroup.visible
    // 讓 3D 表面指示環在模式 B 或模式 C 時都可見（模式 C 時僅顯示 brushRing、隱藏紅色選區網格）
    this.brushGroup.visible = nextVisible && (nextMode === 'brush' || nextSmoothActive)
    this.selectionMesh.visible = nextVisible && nextMode === 'brush' && this.selectedFaces.size > 0
    this.smoothGroup.visible = nextSmoothActive && this.smoothPreviewMesh !== null

    if (!nextInteractive) {
      this.endStroke()
      this.brushRing.visible = false
      if (prevInteractive) this.host.setCursor('')
    }

    this.syncDragClaim(nextInteractive)
    const ringHex = nextSmoothActive
      ? SMOOTH_RING_COLOR
      : this.tool === 'erase'
        ? ERASER_RING_COLOR
        : this.tool === 'wand'
          ? WAND_RING_COLOR
          : PAINT_RING_COLOR
    this.ringMaterial.color.setHex(ringHex)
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
      if (this.brushRing.visible) {
        this.brushRing.visible = false
        this.host.invalidate()
      }
      if (interactive) this.host.setCursor('')
      return false
    }

    if (this.smoothActive) {
      const hit = this.pickSmoothPreview(at.x, at.y)
      if (!hit) {
        if (this.brushRing.visible) {
          this.brushRing.visible = false
          this.host.invalidate()
        }
        this.host.setCursor('crosshair')
        return false
      }
      this.placeBrushRing(hit.point, hit.normal, this.smoothRadiusMm)
      this.host.setCursor('crosshair')
      this.host.invalidate()
      return true
    }

    const hit = this.host.pickScan(at.x, at.y)
    if (!hit) {
      if (this.brushRing.visible) {
        this.brushRing.visible = false
        this.host.invalidate()
      }
      this.host.setCursor('crosshair')
      return false
    }

    const displayRadius =
      this.tool === 'wand'
        ? Math.max(0.8, this.host.worldPerPixel() * 10)
        : this.radiusMm
    this.placeBrushRing(hit.point, hit.normal, displayRadius)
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
  }

  dispose = (): void => {
    this.endStroke()
    this.teardownSmoothSession()
    this.syncDragClaim(false)
    if (this.brushActive || this.smoothActive) this.host.setCursor('')
    registerHoleRepairController(null)

    this.host.partGroup.remove(this.holeGroup)
    this.host.partGroup.remove(this.brushGroup)
    this.host.partGroup.remove(this.smoothGroup)
    this.holeLineGeometry.dispose()
    this.holeLineMaterial.dispose()
    this.selectionGeometry.dispose()
    this.selectionMaterial.dispose()
    this.brushRing.geometry.dispose()
    this.ringMaterial.dispose()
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
    }
  }

  private placeBrushRing(
    point: readonly [number, number, number],
    normal: readonly [number, number, number],
    displayRadius = this.radiusMm,
  ): void {
    this.scratchNormal.set(normal[0], normal[1], normal[2])
    if (this.scratchNormal.lengthSq() < 1e-12) {
      this.scratchNormal.set(0, 0, 1)
    } else {
      this.scratchNormal.normalize()
    }
    this.scratchQuat.setFromUnitVectors(this.scratchZAxis, this.scratchNormal)
    const lift = Math.max(displayRadius * 0.012, 0.05)
    this.brushRing.position.set(
      point[0] + this.scratchNormal.x * lift,
      point[1] + this.scratchNormal.y * lift,
      point[2] + this.scratchNormal.z * lift,
    )
    this.brushRing.quaternion.copy(this.scratchQuat)
    this.brushRing.scale.setScalar(displayRadius)
    this.brushRing.visible = true
  }

  /** 模式 B：魔棒依夾角連續面選取（左鍵加入選區；Alt + 左鍵從選區減去該連續面） */
  private wandSelectAt(clientX: number, clientY: number, subtract: boolean): void {
    const hit = this.host.pickScan(clientX, clientY)
    if (!hit) return

    this.placeBrushRing(hit.point, hit.normal, Math.max(0.8, this.host.worldPerPixel() * 10))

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
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(session.indices), 1))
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

  private smoothDabAt(clientX: number, clientY: number): void {
    if (!this.smoothSession || !this.smoothPreviewGeometry) return
    const hit = this.pickSmoothPreview(clientX, clientY)
    if (!hit) return

    this.placeBrushRing(hit.point, hit.normal, this.smoothRadiusMm)

    const radius = this.smoothRadiusMm
    const centre = this.scratchCenter.set(hit.point[0], hit.point[1], hit.point[2])
    const candidateVerts: number[] = []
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

    if (bvh && geoIndex) {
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
    }

    const moved = this.smoothSession.applyDab({
      center: hit.point,
      hitNormal: hit.normal,
      radiusMm: radius,
      strengthPercent: this.smoothStrength,
      taubin: this.smoothTaubin,
      candidateVertices: bvh && geoIndex ? candidateVerts : undefined,
    })

    if (moved > 0) {
      this.smoothStrokeDirty = true
      this.syncSmoothPreviewGeometry()
    }
    this.host.invalidate()
  }

  private dabAt(clientX: number, clientY: number): void {
    const hit = this.host.pickScan(clientX, clientY)
    if (!hit) return

    this.placeBrushRing(hit.point, hit.normal)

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
      throw new Error('尚未載入 3D 掃描模型。')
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
      throw new Error('尚未載入 3D 掃描模型。')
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
      throw new Error('尚未載入 3D 掃描模型。')
    }
    if (this.selectedFaces.size === 0) {
      throw new Error('請先使用 3D 筆刷塗抹要抹除重鋪的爛洞或雜訊區域。')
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
      throw new Error('尚未載入 3D 掃描模型。')
    }
    if (!this.smoothSession || !this.smoothSession.hasChanges()) {
      throw new Error('尚未對模型表面進行平滑塗抹，請先在 3D 畫面左鍵拖曳刷過欲抹平區域。')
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
    this.brushRing.visible = false
    this.host.setCursor('')
    this.host.invalidate()
  }
}
