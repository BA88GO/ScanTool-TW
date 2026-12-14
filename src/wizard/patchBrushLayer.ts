// SPDX-License-Identifier: AGPL-3.0-only
// 模組 3 獨立 3D 筆刷選取與貼合實體預覽圖層（SceneLayer）
// 僅唯讀取得 SceneManager 的掃描幾何與 World Matrix，不修改原始掃描網格或任何 Worker / src/core/。

import * as THREE from 'three'
import { INTERSECTED, NOT_INTERSECTED } from 'three-mesh-bvh'
import type { BuiltFile } from '../app/exports'
import { t } from '../i18n'
import type { SceneLayer, SceneLayerHost } from '../viewer/sceneLayers'
import type { SceneManager } from '../viewer/SceneManager'
import type { ViewTheme } from '../viewer/viewThemes'
import { buildNurbsSurfaceIges } from './igesSurfaceWriter'
import {
  getOrBuildMeshAdjacency,
  invalidateMeshAdjacencyCache,
  MAGIC_WAND_DEFAULT_ANGLE_DEG,
  magicWandSelect,
} from './meshSelectionUtils'
import {
  analyzePatchNurbsShape,
  buildBinaryStl,
  extractNurbsGridPatch,
  extractWatertightPatch,
  type PatchExtractOptions,
  type PatchSolidResult,
} from './patchExtractor'
import {
  registerPatchController,
  useWizardPatch,
  type PatchBrushTool,
  type PatchLayerController,
} from './patchStore'

/** Shapr3D 幾何藍（選區高亮）與 3D 球體游標／實體預覽色票 */
const SELECTION_COLOR_LIGHT = 0x1e6bff
const SELECTION_COLOR_DARK = 0x2e7bff
const PAINT_CURSOR_COLOR = 0xf97316
const ERASE_CURSOR_COLOR = 0xef4444
const WAND_CURSOR_COLOR = 0x7c3aed
const BRUSH_SPHERE_OPACITY = 0.18
const PREVIEW_SOLID_COLOR = 0xea580c
const PREVIEW_EDGE_LIGHT = 0x7c2d12
const PREVIEW_EDGE_DARK = 0xfdba74
/** 筆刷法線夾角過濾門檻：夾角 < 75°（cos 75° ≈ 0.2588，取 0.25），防止球形筆刷穿透薄壁抓到背面或側面倒扣 */
const BRUSH_NORMAL_MIN_DOT = 0.25

export class PatchBrushLayer implements SceneLayer, PatchLayerController {
  /** 優先於一般元素與座標平面拾取，但低於視角角標 gizmo */
  readonly order = 12
  readonly covers = false

  private readonly scene: SceneManager
  private readonly host: SceneLayerHost
  private active = false
  private layerVisible = false
  private tool: PatchBrushTool = 'off'
  private radiusMm = 10
  private wandAngleDeg = MAGIC_WAND_DEFAULT_ANGLE_DEG

  /** 已選取的掃描網格三角形索引集合（對應 scene.scanMesh().indices） */
  private selectedFaces = new Set<number>()
  private dragging = false
  private lastClient: { x: number; y: number } | null = null
  private dragClaimed = false

  // 獨立高亮覆蓋層（掛載於 partGroup，與模型同步移動）
  private selectionGroup = new THREE.Group()
  private selectionGeometry = new THREE.BufferGeometry()
  private selectionBuffer = new Float32Array(0)
  private selectionNormalBuffer = new Float32Array(0)
  private selectionMaterial: THREE.MeshStandardMaterial
  private selectionMesh: THREE.Mesh

  // 3D 半透明球體筆刷游標 ＋ 實心中心落點（掛載於 partGroup）
  private brushCursorSphereMaterial: THREE.MeshBasicMaterial
  private brushCursorSphere: THREE.Mesh
  private brushCursorDotMaterial: THREE.MeshBasicMaterial
  private brushCursorDot: THREE.Mesh

  // 水密實體 3D 預覽群組（掛載於世界座標 scene，與匯出 STL 座標 1:1 驗證一致）
  private previewGroup = new THREE.Group()
  private previewMesh: THREE.Mesh | null = null
  private previewEdges: THREE.LineSegments | null = null
  private previewSolidMaterial: THREE.MeshStandardMaterial
  private previewEdgeMaterial: THREE.LineBasicMaterial

  // 運算暫存物件，避免筆刷拖曳時每幀 GC 分配
  private readonly sphere = new THREE.Sphere()
  private readonly scratchCenter = new THREE.Vector3()
  private readonly scratchNormal = new THREE.Vector3()
  private readonly scratchNear = new THREE.Vector3()
  private readonly scratchEdge1 = new THREE.Vector3()
  private readonly scratchEdge2 = new THREE.Vector3()
  private readonly scratchMat = new THREE.Matrix4()

  constructor(scene: SceneManager, host: SceneLayerHost) {
    this.scene = scene
    this.host = host

    const dark = this.isDarkTheme(host.theme())
    const blue = dark ? SELECTION_COLOR_DARK : SELECTION_COLOR_LIGHT

    this.selectionMaterial = new THREE.MeshStandardMaterial({
      color: blue,
      emissive: blue,
      emissiveIntensity: 0.28,
      roughness: 0.55,
      metalness: 0.0,
      transparent: true,
      opacity: 0.56,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    this.selectionGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(0), 3),
    )
    this.selectionGeometry.setAttribute(
      'normal',
      new THREE.BufferAttribute(new Float32Array(0), 3),
    )
    this.selectionMesh = new THREE.Mesh(this.selectionGeometry, this.selectionMaterial)
    this.selectionMesh.visible = false
    this.selectionMesh.renderOrder = 4
    this.selectionMesh.frustumCulled = false
    this.selectionGroup.add(this.selectionMesh)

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
    this.selectionGroup.add(this.brushCursorSphere)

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
    this.selectionGroup.add(this.brushCursorDot)

    this.previewSolidMaterial = new THREE.MeshStandardMaterial({
      color: PREVIEW_SOLID_COLOR,
      roughness: 0.42,
      metalness: 0.06,
      transparent: true,
      opacity: 0.82,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
    this.previewEdgeMaterial = new THREE.LineBasicMaterial({
      color: dark ? PREVIEW_EDGE_DARK : PREVIEW_EDGE_LIGHT,
      transparent: true,
      opacity: 0.45,
    })

    this.selectionGroup.visible = false
    this.previewGroup.visible = false
    this.previewGroup.userData.splitCompareRightOnly = true
    this.host.partGroup.add(this.selectionGroup)
    this.host.scene.add(this.previewGroup)

    registerPatchController(this)
  }

  private isDarkTheme(theme: ViewTheme): boolean {
    const c = new THREE.Color(theme.stage)
    return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.45
  }

  /** 由 React 同步精靈模式、筆刷狀態、半徑與魔棒夾角容差 */
  syncConfig(cfg: {
    visible: boolean
    brushTool: PatchBrushTool
    brushRadiusMm: number
    wandAngleDeg?: number
  }): void {
    const nextVisible = cfg.visible
    const nextTool: PatchBrushTool = nextVisible ? cfg.brushTool : 'off'
    const nextActive = nextVisible && nextTool !== 'off'
    const prevActive = this.active

    this.layerVisible = nextVisible
    this.tool = nextTool
    this.radiusMm = Math.max(0.5, cfg.brushRadiusMm)
    if (cfg.wandAngleDeg !== undefined) {
      this.wandAngleDeg = Math.max(5, Math.min(60, Math.round(cfg.wandAngleDeg)))
    }
    this.active = nextActive

    this.selectionGroup.visible = nextVisible
    this.previewGroup.visible = nextVisible && this.previewMesh !== null && useWizardPatch.getState().previewVisible

    if (!nextActive) {
      this.endStroke()
      this.hideBrushCursor()
      if (prevActive) this.host.setCursor('')
    }

    this.syncDragClaim(nextActive)
    this.updateCursorColor()
    this.host.invalidate()
  }

  private syncDragClaim(on: boolean): void {
    if (this.dragClaimed === on) return
    this.dragClaimed = on
    // 僅佔用滑鼠左鍵拖曳，滑鼠右鍵與滾輪完整保留給攝影機旋轉／平移／縮放
    this.host.claimDrag(on, true)
  }

  private updateCursorColor(): void {
    const color =
      this.tool === 'erase'
        ? ERASE_CURSOR_COLOR
        : this.tool === 'wand'
          ? WAND_CURSOR_COLOR
          : PAINT_CURSOR_COLOR
    this.brushCursorSphereMaterial.color.setHex(color)
    this.brushCursorDotMaterial.color.setHex(color)
  }

  // ---- SceneLayer 事件 -------------------------------------------------------
  // 注意：SceneManager.clickSteps / hoverSteps 會直接取出 layer.click / layer.hover
  // 作為獨立函式參考呼叫，因此所有 SceneLayer 回呼一律使用箭頭函式永久綁定 this。

  pointerDown = (e: PointerEvent): boolean => {
    if (!this.active || !this.host.hasScan()) return false
    // 僅在左鍵時啟動工具；右鍵、中鍵與 Shift+左鍵完全交還攝影機導覽
    if (e.pointerType === 'touch') return false
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return false

    if (this.tool === 'wand') {
      // 魔棒模式：左鍵加入連續面，Alt + 左鍵減去連續面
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
    // 筆刷啟用時吞掉左鍵單擊，避免觸發背景 3D 量測選點
    return this.active
  }

  hover = (at: { x: number; y: number } | null, covered: boolean): boolean => {
    if (!this.active || covered || !at || !this.host.hasScan()) {
      if (this.hideBrushCursor()) {
        this.host.invalidate()
      }
      if (this.active) this.host.setCursor('')
      return false
    }

    const hit = this.host.pickScan(at.x, at.y)
    if (!hit) {
      if (this.hideBrushCursor()) {
        this.host.invalidate()
      }
      this.host.setCursor('crosshair')
      return false
    }

    this.placeBrushCursor(hit.point)
    this.host.setCursor('crosshair')
    this.host.invalidate()
    return true
  }

  themeChanged = (theme: ViewTheme): void => {
    const dark = this.isDarkTheme(theme)
    const blue = dark ? SELECTION_COLOR_DARK : SELECTION_COLOR_LIGHT
    this.selectionMaterial.color.setHex(blue)
    this.selectionMaterial.emissive.setHex(blue)
    this.previewEdgeMaterial.color.setHex(dark ? PREVIEW_EDGE_DARK : PREVIEW_EDGE_LIGHT)
    this.updateCursorColor()
    this.host.invalidate()
  }

  partMoved = (): void => {
    // 步驟 2 旋轉或重新對齊後，頂點座標已更新：清除拓樸快取、重繪高亮覆蓋層並清除過期預覽
    invalidateMeshAdjacencyCache(this.scene.scanMesh()?.positions)
    this.rebuildSelectionOverlay()
    this.disposePreviewObjects()
    useWizardPatch.getState().setPreviewResult(null, false)
    this.refreshNurbsDiagnostics()
    this.host.invalidate()
  }

  scanReplaced = (): void => {
    invalidateMeshAdjacencyCache(this.scene.scanMesh()?.positions)
    this.clearSelection()
  }

  dispose = (): void => {
    this.endStroke()
    this.syncDragClaim(false)
    if (this.active) this.host.setCursor('')
    registerPatchController(null)

    this.host.partGroup.remove(this.selectionGroup)
    this.host.scene.remove(this.previewGroup)
    this.selectionGeometry.dispose()
    this.selectionMaterial.dispose()
    this.brushCursorSphere.geometry.dispose()
    this.brushCursorSphereMaterial.dispose()
    this.brushCursorDot.geometry.dispose()
    this.brushCursorDotMaterial.dispose()
    this.disposePreviewObjects()
    this.previewSolidMaterial.dispose()
    this.previewEdgeMaterial.dispose()
  }

  // ---- 筆刷拖曳與球形範圍選取 ------------------------------------------------

  private onDocMove = (e: PointerEvent): void => {
    if (!this.dragging) return
    if ((e.buttons & 1) === 0) {
      this.endStroke()
      return
    }
    const prev = this.lastClient
    const cx = e.clientX
    const cy = e.clientY
    if (prev) {
      const distPx = Math.hypot(cx - prev.x, cy - prev.y)
      const wpp = Math.max(this.host.worldPerPixel(), 1e-6)
      const brushPx = Math.max(8, this.radiusMm / wpp)
      const stepPx = Math.max(6, brushPx * 0.35)
      const steps = Math.min(6, Math.max(1, Math.ceil(distPx / stepPx)))
      for (let i = 1; i <= steps; i++) {
        const t = i / steps
        this.dabAt(prev.x + (cx - prev.x) * t, prev.y + (cy - prev.y) * t)
      }
    } else {
      this.dabAt(cx, cy)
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
    this.refreshNurbsDiagnostics()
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

  private placeBrushCursor(point: readonly [number, number, number]): void {
    const displayRadius =
      this.tool === 'wand'
        ? Math.max(0.8, this.host.worldPerPixel() * 10)
        : this.radiusMm
    this.brushCursorSphere.position.set(point[0], point[1], point[2])
    this.brushCursorSphere.scale.setScalar(displayRadius)
    this.brushCursorSphere.visible = true

    const dotRadius = Math.max(0.2, Math.min(displayRadius * 0.12, this.host.worldPerPixel() * 4.5))
    this.brushCursorDot.position.set(point[0], point[1], point[2])
    this.brushCursorDot.scale.setScalar(dotRadius)
    this.brushCursorDot.visible = true
  }

  /** 魔棒依夾角連續面選取（左鍵加入選區；Alt + 左鍵從選區減去該連續面） */
  private wandSelectAt(clientX: number, clientY: number, subtract: boolean): void {
    const hit = this.host.pickScan(clientX, clientY)
    if (!hit) return

    this.placeBrushCursor(hit.point)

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
      if (useWizardPatch.getState().previewVisible) {
        this.hidePreview()
      }
      useWizardPatch.getState().setSelectedCount(this.selectedFaces.size)
      this.refreshNurbsDiagnostics()
    }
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

    // 永遠確保游標直接命中的三角形被即時加入／移除（小半徑時亦精準回應）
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
          // 法線夾角過濾（< 75°，dot > 0.25），避免球形筆刷穿透薄壁選到背面或側面倒扣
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
      // 若 BVH 尚未就緒，退回三角形重心距離線性掃描（仍保證只讀原始資料）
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
      // 塗抹修改選區時隱藏舊的實體預覽，避免遮擋視線
      if (useWizardPatch.getState().previewVisible) {
        this.hidePreview()
      }
      useWizardPatch.getState().setSelectedCount(this.selectedFaces.size)
    }
    this.host.invalidate()
  }

  /** 將已選取三角形複製至獨立覆蓋網格（零修改原始掃描網格緩衝） */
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
      this.selectionGeometry.setAttribute(
        'position',
        new THREE.BufferAttribute(this.selectionBuffer, 3),
      )
      this.selectionGeometry.setAttribute(
        'normal',
        new THREE.BufferAttribute(this.selectionNormalBuffer, 3),
      )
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

  /** 重新計算選區有效覆蓋率與陡峭折邊比例，供 NURBS 防呆警告卡片使用 */
  private refreshNurbsDiagnostics(): void {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh || this.selectedFaces.size === 0) {
      useWizardPatch.getState().setNurbsDiagnostics(null)
      return
    }
    this.host.partGroup.updateMatrixWorld(true)
    this.scratchMat.copy(this.host.partGroup.matrixWorld)
    const diag = analyzePatchNurbsShape(
      { positions: scanMesh.positions, indices: scanMesh.indices },
      this.selectedFaces,
      this.scratchMat.elements,
    )
    useWizardPatch.getState().setNurbsDiagnostics(diag)
  }

  // ---- PatchLayerController 介面實作 -----------------------------------------

  clearSelection(): void {
    this.selectedFaces.clear()
    this.selectionMesh.visible = false
    this.selectionGeometry.setDrawRange(0, 0)
    this.disposePreviewObjects()
    useWizardPatch.getState().setSelectedCount(0)
    useWizardPatch.getState().setNurbsDiagnostics(null)
    useWizardPatch.getState().setPreviewResult(null, false)
    this.host.invalidate()
  }

  private currentOptions(): PatchExtractOptions {
    const s = useWizardPatch.getState()
    return {
      smoothIterations: s.smoothIterations,
      clearanceMm: s.clearanceMm,
      thicknessMm: s.thicknessMm,
      extrudeMode: s.extrudeMode,
    }
  }

  private computeSolid(): PatchSolidResult {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) {
      throw new Error(t('wiz.err.noScanLoaded'))
    }
    this.host.partGroup.updateMatrixWorld(true)
    this.scratchMat.copy(this.host.partGroup.matrixWorld)
    return extractWatertightPatch(
      { positions: scanMesh.positions, indices: scanMesh.indices },
      this.selectedFaces,
      this.scratchMat.elements,
      this.currentOptions(),
    )
  }

  previewSolid(): PatchSolidResult {
    const result = this.computeSolid()
    this.disposePreviewObjects()

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(result.positions, 3))
    geo.setIndex(new THREE.BufferAttribute(result.indices, 1))
    geo.computeVertexNormals()

    const mesh = new THREE.Mesh(geo, this.previewSolidMaterial)
    mesh.renderOrder = 5
    this.previewMesh = mesh
    this.previewGroup.add(mesh)

    const edgeGeo = new THREE.EdgesGeometry(geo, 28)
    const edges = new THREE.LineSegments(edgeGeo, this.previewEdgeMaterial)
    edges.renderOrder = 6
    this.previewEdges = edges
    this.previewGroup.add(edges)

    this.previewGroup.visible = this.layerVisible

    useWizardPatch.getState().setPreviewResult(
      {
        topTriangles: result.topTriangles,
        bottomTriangles: result.bottomTriangles,
        sideTriangles: result.sideTriangles,
        totalTriangles: result.totalTriangles,
        boundaryEdges: result.boundaryEdges,
        boundaryLoops: result.boundaryLoops,
        watertight: result.watertight,
        singleClosedManifold: result.singleClosedManifold,
      },
      true,
    )
    this.host.invalidate()
    return result
  }

  hidePreview(): void {
    this.previewGroup.visible = false
    const stats = useWizardPatch.getState().previewStats
    useWizardPatch.getState().setPreviewResult(stats, false)
    this.host.invalidate()
  }

  exportStl(stem: string): BuiltFile {
    const result = this.previewSolid()
    const bytes = buildBinaryStl(result.positions, result.indices)
    const safeStem = stem.trim() !== '' ? stem.trim() : 'scan'
    const name = `${safeStem}_patch.stl`
    return {
      name,
      mimeType: 'application/octet-stream',
      bytes,
      status: t('wiz.patch.exportStlStatus', {
        name,
        tris: result.totalTriangles.toLocaleString('en-US'),
        manifold: result.singleClosedManifold
          ? t('wiz.patch.manifoldPass')
          : t('wiz.patch.manifoldWarn'),
      }),
    }
  }

  exportNurbsIges(stem: string): BuiltFile {
    const scanMesh = this.scene.scanMesh()
    if (!scanMesh) {
      throw new Error(t('wiz.err.noScanLoaded'))
    }
    this.host.partGroup.updateMatrixWorld(true)
    this.scratchMat.copy(this.host.partGroup.matrixWorld)
    const s = useWizardPatch.getState()
    const grid = extractNurbsGridPatch(
      { positions: scanMesh.positions, indices: scanMesh.indices },
      this.selectedFaces,
      this.scratchMat.elements,
      {
        gridResolution: s.surfaceResolution,
        smoothIterations: s.smoothIterations,
        clearanceMm: s.clearanceMm,
        uvMarginMm: 2.0,
      },
    )
    const safeStem = stem.trim() !== '' ? stem.trim() : 'scan'
    const name = `${safeStem}_surface.igs`
    const igesRes = buildNurbsSurfaceIges(
      {
        nu: grid.nu,
        nv: grid.nv,
        points: grid.points,
        heightClamp: {
          origin: grid.frame.origin,
          normal: grid.frame.normal,
          minH: grid.frame.minHeight - 2.0,
          maxH: grid.frame.maxHeight + 2.0,
        },
      },
      name,
    )
    return {
      name,
      mimeType: 'model/iges',
      bytes: new TextEncoder().encode(igesRes.iges),
      status: t('wiz.patch.exportIgesStatus', {
        name,
        nu: igesRes.nu,
        nv: igesRes.nv,
      }),
    }
  }

  private disposePreviewObjects(): void {
    if (this.previewMesh) {
      this.previewGroup.remove(this.previewMesh)
      this.previewMesh.geometry.dispose()
      this.previewMesh = null
    }
    if (this.previewEdges) {
      this.previewGroup.remove(this.previewEdges)
      this.previewEdges.geometry.dispose()
      this.previewEdges = null
    }
  }
}
