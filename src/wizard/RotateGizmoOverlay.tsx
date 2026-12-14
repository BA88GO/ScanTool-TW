// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 2 仿 Shapr3D 互動式 3D 旋轉控制器（SceneLayer + 懸浮膠囊控制列與即時數值標籤）。
// 嚴格獨立於 src/core/ 與 Worker 之外：即時預覽僅透過 SceneManager.setAlignPreview
// 更新 partGroup 矩陣（60fps 零卡頓），確認後再以完全一致的 Rigid 呼叫原版 onApplyManual。

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import * as THREE from 'three'
import { manualRigid } from '../core/alignment'
import { identityRigid, rigidCompose, rigidToColumnMajor, type Rigid } from '../core/deviation/rigid'
import { useT } from '../i18n'
import { usePrefs } from '../state/prefsStore'
import { useShell } from '../state/shellStore'
import { useStore } from '../state/store'
import type { SceneLayer, SceneLayerHost } from '../viewer/sceneLayers'
import type { SceneManager } from '../viewer/SceneManager'
import type { ViewTheme } from '../viewer/viewThemes'
import {
  getRotateController,
  registerRotateController,
  useWizardRotate,
  type RotateAxis,
  type RotateGizmoController,
  type SnapStep,
} from './rotateGizmoStore'

const AXES: readonly RotateAxis[] = ['X', 'Y', 'Z']

const AXIS_VEC: Record<RotateAxis, THREE.Vector3> = {
  X: new THREE.Vector3(1, 0, 0),
  Y: new THREE.Vector3(0, 1, 0),
  Z: new THREE.Vector3(0, 0, 1),
}

/** 各軸旋轉平面之右手正交基底 (u, v)，滿足 u × v = +axis，確保角度正負與 manualRigid 100% 一致 */
const AXIS_BASIS: Record<RotateAxis, { u: THREE.Vector3; v: THREE.Vector3 }> = {
  X: { u: new THREE.Vector3(0, 1, 0), v: new THREE.Vector3(0, 0, 1) },
  Y: { u: new THREE.Vector3(0, 0, 1), v: new THREE.Vector3(1, 0, 0) },
  Z: { u: new THREE.Vector3(1, 0, 0), v: new THREE.Vector3(0, 1, 0) },
}

const AXIS_COLOR: Record<RotateAxis, { base: number; hover: number; hex: string }> = {
  X: { base: 0xef4444, hover: 0xff6b6b, hex: '#EF4444' },
  Y: { base: 0x22c55e, hover: 0x4ade80, hex: '#22C55E' },
  Z: { base: 0x3b82f6, hover: 0x60a5fa, hex: '#3B82F6' },
}

const SNAP_OPTIONS: readonly { value: SnapStep; label?: string; labelKey?: string }[] = [
  { value: 90, label: '90°' },
  { value: 15, label: '15°' },
  { value: 5, label: '5°' },
  { value: 1, label: '1°' },
  { value: 0, labelKey: 'wiz.rotate.snapFree' },
]

/**
 * 構造「以 pivot 為基準點、繞世界軸 axis 旋轉 deg 度」的精確 Rigid 變換：
 *   T(+pivot) ∘ R_axis(deg) ∘ T(-pivot)
 * 直接以原版 manualRigid 與 rigidCompose 組合，保證 3D 預覽與寫入底層 100% 吻合。
 */
function axisRotationAboutPivot(
  axis: RotateAxis,
  deg: number,
  pivot: readonly [number, number, number],
): Rigid {
  const rx = axis === 'X' ? deg : 0
  const ry = axis === 'Y' ? deg : 0
  const rz = axis === 'Z' ? deg : 0
  const toOrigin = manualRigid([-pivot[0], -pivot[1], -pivot[2]], [0, 0, 0])
  const rot = manualRigid([0, 0, 0], [rx, ry, rz])
  const back = manualRigid([pivot[0], pivot[1], pivot[2]], [0, 0, 0])
  return rigidCompose(back, rigidCompose(rot, toOrigin))
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

function formatAngle(deg: number): string {
  const v = Math.abs(deg) < 1e-4 ? 0 : round2(deg)
  if (Math.abs(v - Math.round(v)) < 1e-4) return `${Math.round(v)}°`
  const s = v.toFixed(2).replace(/0$/, '')
  return `${s}°`
}

function isDarkTheme(theme: ViewTheme): boolean {
  const c = new THREE.Color(theme.stage)
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.45
}

/** 建立單位半徑圓環之 (u, v, axis) 基底旋轉矩陣 */
function basisMatrixForAxis(axis: RotateAxis): THREE.Matrix4 {
  const { u, v } = AXIS_BASIS[axis]
  return new THREE.Matrix4().makeBasis(u, v, AXIS_VEC[axis])
}

/** 建立虛線量角器外圈（單位半徑，位於局部 XY 平面） */
function buildCirclePoints(radius: number, segments = 128): THREE.BufferGeometry {
  const pts = new Float32Array((segments + 1) * 3)
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2
    pts[i * 3] = Math.cos(a) * radius
    pts[i * 3 + 1] = Math.sin(a) * radius
    pts[i * 3 + 2] = 0
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pts, 3))
  return geo
}

/** 建立量角器刻度線（每 15° 一格，90° 主刻度較長） */
function buildTickGeometry(radius: number): THREE.BufferGeometry {
  const count = 24
  const pts = new Float32Array(count * 2 * 3)
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2
    const major = i % 6 === 0
    const inner = radius * (major ? 0.89 : 0.94)
    const outer = radius * (major ? 1.04 : 1.01)
    const base = i * 6
    pts[base] = Math.cos(a) * inner
    pts[base + 1] = Math.sin(a) * inner
    pts[base + 2] = 0
    pts[base + 3] = Math.cos(a) * outer
    pts[base + 4] = Math.sin(a) * outer
    pts[base + 5] = 0
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pts, 3))
  return geo
}

interface AxisRingVisual {
  group: THREE.Group
  ringMesh: THREE.Mesh
  ringMat: THREE.MeshBasicMaterial
  arrowMeshes: THREE.Mesh[]
  hitMesh: THREE.Mesh
}

const MAX_SECTOR_SEGMENTS = 96

class RotateGizmoLayer implements SceneLayer, RotateGizmoController {
  /** 優先於筆刷與所有元素拾取，確保旋轉環始終好抓不衝突 */
  readonly order = 10
  readonly covers = true

  private readonly scene: SceneManager
  private readonly host: SceneLayerHost

  private active = false
  private dragClaimed = false
  private pivot: [number, number, number] = [0, 0, 0]
  private pivotVec = new THREE.Vector3()
  private gizmoRadius = 20

  // 累積旋轉狀態（支援單次模式內依序微調多個軸）
  private committedRigid: Rigid = identityRigid()
  private hasCommittedRotation = false
  private activeAxis: RotateAxis | null = null
  private activeDeg = 0
  private hoveredAxis: RotateAxis | null = null

  // 拖曳過程狀態
  private dragging = false
  private dragAxis: RotateAxis | null = null
  private dragPlane = new THREE.Plane()
  private dragStartClient = { x: 0, y: 0 }
  private dragMoved = false
  private dragBaseDeg = 0
  private dragStartAnchorRad = 0
  private dragPrevRad = 0
  private dragAccumRad = 0
  private dragEdgeOn = false
  private dragScreenTangent = new THREE.Vector2(1, 0)
  private dragPrevClient = { x: 0, y: 0 }

  // 3D 視覺群組（掛載在世界座標 host.scene，旋轉模型時三軸保持對齊世界座標系）
  private root = new THREE.Group()
  private pivotDot: THREE.Mesh
  private pivotDotMat: THREE.MeshBasicMaterial
  private rings: Record<RotateAxis, AxisRingVisual>

  // 虛線圓形量角器與扇形參考線群組
  private protractorGroup = new THREE.Group()
  private dashedCircle: THREE.Line
  private dashedCircleMat: THREE.LineDashedMaterial
  private tickLines: THREE.LineSegments
  private tickMat: THREE.LineBasicMaterial
  private startRayLine: THREE.Line
  private startRayGeo: THREE.BufferGeometry
  private startRayMat: THREE.LineBasicMaterial
  private currRayLine: THREE.Line
  private currRayGeo: THREE.BufferGeometry
  private currRayMat: THREE.LineBasicMaterial
  private sectorMesh: THREE.Mesh
  private sectorGeo: THREE.BufferGeometry
  private sectorMat: THREE.MeshBasicMaterial
  private sectorPositions = new Float32Array(MAX_SECTOR_SEGMENTS * 3 * 3)

  // 暫存向量避免 GC
  private readonly scratchHit = new THREE.Vector3()
  private readonly scratchRel = new THREE.Vector3()
  private readonly scratchProj = new THREE.Vector3()
  private readonly scratchProj2 = new THREE.Vector3()

  constructor(scene: SceneManager, host: SceneLayerHost) {
    this.scene = scene
    this.host = host

    const dark = isDarkTheme(host.theme())

    // 中心旋轉基準點球標
    this.pivotDotMat = new THREE.MeshBasicMaterial({
      color: dark ? 0xf3f4f6 : 0x18181b,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
      depthWrite: false,
    })
    this.pivotDot = new THREE.Mesh(new THREE.SphereGeometry(0.032, 16, 12), this.pivotDotMat)
    this.pivotDot.renderOrder = 32
    this.pivotDot.frustumCulled = false
    this.root.add(this.pivotDot)

    // 建立紅 X / 綠 Y / 藍 Z 三軸旋轉圓環與方向箭頭
    this.rings = {
      X: this.buildAxisRing('X'),
      Y: this.buildAxisRing('Y'),
      Z: this.buildAxisRing('Z'),
    }
    for (const ax of AXES) {
      this.root.add(this.rings[ax].group)
    }

    // 建立 Shapr3D 風格虛線圓形量角器（單位半徑 1.08，隨 root 縮放）
    const protractorR = 1.08
    const circleGeo = buildCirclePoints(protractorR, 128)
    this.dashedCircleMat = new THREE.LineDashedMaterial({
      color: dark ? 0xd1d5db : 0x374151,
      dashSize: 0.055,
      gapSize: 0.04,
      transparent: true,
      opacity: 0.82,
      depthTest: false,
      depthWrite: false,
    })
    this.dashedCircle = new THREE.Line(circleGeo, this.dashedCircleMat)
    this.dashedCircle.computeLineDistances()
    this.dashedCircle.renderOrder = 26
    this.dashedCircle.frustumCulled = false
    this.protractorGroup.add(this.dashedCircle)

    this.tickMat = new THREE.LineBasicMaterial({
      color: dark ? 0x9ca3af : 0x4b5563,
      transparent: true,
      opacity: 0.72,
      depthTest: false,
      depthWrite: false,
    })
    this.tickLines = new THREE.LineSegments(buildTickGeometry(protractorR), this.tickMat)
    this.tickLines.renderOrder = 26
    this.tickLines.frustumCulled = false
    this.protractorGroup.add(this.tickLines)

    // 起始角度參考線
    this.startRayGeo = new THREE.BufferGeometry()
    this.startRayGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3))
    this.startRayMat = new THREE.LineBasicMaterial({
      color: dark ? 0x9ca3af : 0x6b7280,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
      depthWrite: false,
    })
    this.startRayLine = new THREE.Line(this.startRayGeo, this.startRayMat)
    this.startRayLine.renderOrder = 28
    this.startRayLine.frustumCulled = false
    this.protractorGroup.add(this.startRayLine)

    // 當前角度指示線
    this.currRayGeo = new THREE.BufferGeometry()
    this.currRayGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3))
    this.currRayMat = new THREE.LineBasicMaterial({
      color: 0x3b82f6,
      transparent: true,
      opacity: 0.96,
      depthTest: false,
      depthWrite: false,
    })
    this.currRayLine = new THREE.Line(this.currRayGeo, this.currRayMat)
    this.currRayLine.renderOrder = 29
    this.currRayLine.frustumCulled = false
    this.protractorGroup.add(this.currRayLine)

    // 角度扇形高亮填色
    this.sectorGeo = new THREE.BufferGeometry()
    this.sectorGeo.setAttribute('position', new THREE.BufferAttribute(this.sectorPositions, 3))
    this.sectorGeo.setDrawRange(0, 0)
    this.sectorMat = new THREE.MeshBasicMaterial({
      color: 0x3b82f6,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    })
    this.sectorMesh = new THREE.Mesh(this.sectorGeo, this.sectorMat)
    this.sectorMesh.renderOrder = 25
    this.sectorMesh.frustumCulled = false
    this.protractorGroup.add(this.sectorMesh)

    this.protractorGroup.visible = false
    this.root.add(this.protractorGroup)

    this.root.visible = false
    this.host.scene.add(this.root)

    registerRotateController(this)
  }

  private buildAxisRing(axis: RotateAxis): AxisRingVisual {
    const group = new THREE.Group()
    group.quaternion.setFromRotationMatrix(basisMatrixForAxis(axis))

    const ringMat = new THREE.MeshBasicMaterial({
      color: AXIS_COLOR[axis].base,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
    })
    const ringMesh = new THREE.Mesh(new THREE.TorusGeometry(1, 0.015, 14, 96), ringMat)
    ringMesh.renderOrder = 30
    ringMesh.frustumCulled = false
    group.add(ringMesh)

    // 於圓環對稱位置加上雙向圓弧切線箭頭，強化 Shapr3D 旋轉手把辨識度
    const arrowMeshes: THREE.Mesh[] = []
    const coneGeo = new THREE.ConeGeometry(0.036, 0.095, 12)
    const placements: readonly { angle: number; dir: 1 | -1 }[] = [
      { angle: 0.14, dir: 1 },
      { angle: -0.14, dir: -1 },
      { angle: Math.PI + 0.14, dir: 1 },
      { angle: Math.PI - 0.14, dir: -1 },
    ]
    for (const p of placements) {
      const cone = new THREE.Mesh(coneGeo, ringMat)
      cone.position.set(Math.cos(p.angle), Math.sin(p.angle), 0)
      // 局部圓環切線方向為 (-sin a, cos a, 0)，ConeGeometry 預設尖端朝 +Y
      const tangentAngle = p.angle + (p.dir === 1 ? 0 : Math.PI)
      cone.rotation.z = tangentAngle
      cone.renderOrder = 31
      cone.frustumCulled = false
      group.add(cone)
      arrowMeshes.push(cone)
    }

    // 透明加粗拾取管，讓滑鼠懸停與拖曳更輕鬆準確
    const hitMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthTest: false,
      depthWrite: false,
      colorWrite: false,
    })
    const hitMesh = new THREE.Mesh(new THREE.TorusGeometry(1, 0.095, 10, 64), hitMat)
    hitMesh.userData.rotateAxis = axis
    hitMesh.frustumCulled = false
    group.add(hitMesh)

    return { group, ringMesh, ringMat, arrowMeshes, hitMesh }
  }

  /** 由 React 同步是否進入 3D 互動旋轉模式 */
  setActive(nextActive: boolean): void {
    if (this.active === nextActive) return
    this.active = nextActive
    if (nextActive) {
      // 鎖定進入旋轉模式當下的模型中心作為旋轉基準點
      const c = this.host.modelCenter()
      this.pivot = [c[0], c[1], c[2]]
      this.pivotVec.set(c[0], c[1], c[2])
      this.committedRigid = identityRigid()
      this.hasCommittedRotation = false
      this.activeAxis = null
      this.activeDeg = 0
      this.hoveredAxis = null
      this.dragStartAnchorRad = 0
      this.root.position.copy(this.pivotVec)
      this.root.visible = true
      this.protractorGroup.visible = false
      this.updateGizmoScale()
      this.updateRingVisuals()
      this.syncDragClaim(true)
      this.host.invalidate()
    } else {
      this.endDrag()
      this.root.visible = false
      this.protractorGroup.visible = false
      this.hoveredAxis = null
      this.activeAxis = null
      this.activeDeg = 0
      this.committedRigid = identityRigid()
      this.hasCommittedRotation = false
      this.syncDragClaim(false)
      this.host.setCursor('')
      useWizardRotate.getState().setLabelPos({ x: 0, y: 0, visible: false })
      this.host.invalidate()
    }
  }

  private syncDragClaim(on: boolean): void {
    if (this.dragClaimed === on) return
    this.dragClaimed = on
    // 僅暫停左鍵攝影機旋轉；右鍵旋轉視角與滾輪縮放完全保留
    this.host.claimDrag(on, true)
  }

  private updateGizmoScale(): void {
    const modelR = Math.max(this.host.modelRadius(), 1e-3)
    const wpp = Math.max(this.host.worldPerPixel(), 1e-6)
    // 以模型半徑包覆零件為主，並限制在畫面上 75px ~ 240px 的舒適操作範圍
    const minWorld = wpp * 75
    const maxWorld = wpp * 240
    this.gizmoRadius = Math.max(minWorld, Math.min(maxWorld, modelR * 0.92))
    this.root.scale.setScalar(this.gizmoRadius)
  }

  private hasAnyRotation(): boolean {
    return this.hasCommittedRotation || (this.activeAxis !== null && Math.abs(this.activeDeg) > 1e-6)
  }

  private computeTotalRigid(): Rigid {
    if (this.activeAxis && Math.abs(this.activeDeg) > 1e-9) {
      const step = axisRotationAboutPivot(this.activeAxis, this.activeDeg, this.pivot)
      return rigidCompose(step, this.committedRigid)
    }
    return this.committedRigid
  }

  private applyLivePreview(): void {
    if (!this.active) return
    if (this.hasAnyRotation()) {
      const total = this.computeTotalRigid()
      this.scene.setAlignPreview(rigidToColumnMajor(total))
    } else {
      this.scene.setAlignPreview(null)
    }
  }

  /** 切換旋轉軸前，將前一個軸已調整的角度折疊進 committedRigid（支援同次模式內多軸接續微調） */
  private foldActiveAxisIfDifferent(nextAxis: RotateAxis): void {
    if (this.activeAxis && this.activeAxis !== nextAxis && Math.abs(this.activeDeg) > 1e-6) {
      const step = axisRotationAboutPivot(this.activeAxis, this.activeDeg, this.pivot)
      this.committedRigid = rigidCompose(step, this.committedRigid)
      this.hasCommittedRotation = true
      this.activeDeg = 0
    }
    this.activeAxis = nextAxis
  }

  private updateRingVisuals(): void {
    const focus = this.dragging ? this.dragAxis : this.hoveredAxis ?? this.activeAxis
    for (const ax of AXES) {
      const v = this.rings[ax]
      const isHighlight = focus === ax
      const isDimmed = this.dragging && this.dragAxis !== ax
      v.ringMat.color.setHex(isHighlight ? AXIS_COLOR[ax].hover : AXIS_COLOR[ax].base)
      v.ringMat.opacity = isDimmed ? 0.22 : isHighlight ? 1.0 : 0.85
      v.group.scale.setScalar(isHighlight ? 1.03 : 1.0)
    }
  }

  private updateProtractorVisuals(): void {
    const ax = this.activeAxis
    if (!this.active || !ax) {
      this.protractorGroup.visible = false
      return
    }
    this.protractorGroup.visible = true
    this.protractorGroup.quaternion.setFromRotationMatrix(basisMatrixForAxis(ax))

    const colorHex = AXIS_COLOR[ax].base
    this.currRayMat.color.setHex(colorHex)
    this.sectorMat.color.setHex(colorHex)

    const r = 1.08
    const startRad = this.dragStartAnchorRad
    const deltaRad = THREE.MathUtils.degToRad(this.activeDeg)
    const currRad = startRad + deltaRad

    const startPos = this.startRayGeo.getAttribute('position') as THREE.BufferAttribute
    startPos.setXYZ(0, 0, 0, 0)
    startPos.setXYZ(1, Math.cos(startRad) * r, Math.sin(startRad) * r, 0)
    startPos.needsUpdate = true

    const currPos = this.currRayGeo.getAttribute('position') as THREE.BufferAttribute
    currPos.setXYZ(0, 0, 0, 0)
    currPos.setXYZ(1, Math.cos(currRad) * r, Math.sin(currRad) * r, 0)
    currPos.needsUpdate = true

    // 更新扇形填色幾何（角度超過 ±360° 時限制填滿整圈避免重疊過暗）
    const clampedDelta = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, deltaRad))
    if (Math.abs(clampedDelta) < 1e-4) {
      this.sectorGeo.setDrawRange(0, 0)
    } else {
      const segs = Math.max(4, Math.min(MAX_SECTOR_SEGMENTS, Math.ceil((Math.abs(clampedDelta) / (Math.PI * 2)) * MAX_SECTOR_SEGMENTS)))
      const arr = this.sectorPositions
      const sectorR = 1.04
      for (let i = 0; i < segs; i++) {
        const a0 = startRad + (clampedDelta * i) / segs
        const a1 = startRad + (clampedDelta * (i + 1)) / segs
        const base = i * 9
        arr[base] = 0
        arr[base + 1] = 0
        arr[base + 2] = 0
        arr[base + 3] = Math.cos(a0) * sectorR
        arr[base + 4] = Math.sin(a0) * sectorR
        arr[base + 5] = 0
        arr[base + 6] = Math.cos(a1) * sectorR
        arr[base + 7] = Math.sin(a1) * sectorR
        arr[base + 8] = 0
      }
      ;(this.sectorGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
      this.sectorGeo.setDrawRange(0, segs * 3)
    }
  }

  /** 將當前軸向旋轉環旁的 3D 錨點投影到視口容器 2D 座標，供懸浮角度標籤跟隨 */
  private updateFloatingLabelPosition(): void {
    const store = useWizardRotate.getState()
    if (!this.active || !this.activeAxis) {
      if (store.labelPos.visible) store.setLabelPos({ x: 0, y: 0, visible: false })
      return
    }
    const rect = this.host.canvasRect()
    if (rect.width <= 0 || rect.height <= 0) return

    const { u, v } = AXIS_BASIS[this.activeAxis]
    const anchorRad = this.dragStartAnchorRad + THREE.MathUtils.degToRad(this.activeDeg)
    const offsetR = this.gizmoRadius * 1.24

    this.scratchProj
      .copy(this.pivotVec)
      .addScaledVector(u, Math.cos(anchorRad) * offsetR)
      .addScaledVector(v, Math.sin(anchorRad) * offsetR)

    this.scratchProj.project(this.host.camera())
    const sx = (this.scratchProj.x * 0.5 + 0.5) * rect.width
    const sy = (-this.scratchProj.y * 0.5 + 0.5) * rect.height

    // 限制在視口安全範圍內，避免被頂部四步驟列／吸附列、底部懸浮列或邊緣截斷
    const x = Math.max(58, Math.min(rect.width - 58, sx))
    const y = Math.max(118, Math.min(rect.height - 84, sy))
    store.setLabelPos({ x, y, visible: true })
  }

  private pickRingAxis(clientX: number, clientY: number): { axis: RotateAxis; point: THREE.Vector3 } | null {
    this.host.setPickRay(clientX, clientY)
    const hitTargets = AXES.map((ax) => this.rings[ax].hitMesh)
    const hits = this.host.raycaster.intersectObjects(hitTargets, false)
    if (hits.length === 0) return null
    const axis = hits[0].object.userData.rotateAxis as RotateAxis | undefined
    if (!axis) return null
    return { axis, point: hits[0].point.clone() }
  }

  private rayPlaneAngleRad(axis: RotateAxis, clientX: number, clientY: number): number | null {
    this.host.setPickRay(clientX, clientY)
    const ray = this.host.raycaster.ray
    if (Math.abs(ray.direction.dot(AXIS_VEC[axis])) < 0.08) return null
    const hit = ray.intersectPlane(this.dragPlane, this.scratchHit)
    if (!hit) return null
    this.scratchRel.subVectors(hit, this.pivotVec)
    if (this.scratchRel.lengthSq() < 1e-10) return null
    const { u, v } = AXIS_BASIS[axis]
    return Math.atan2(this.scratchRel.dot(v), this.scratchRel.dot(u))
  }

  private computeEdgeOnScreenTangent(axis: RotateAxis): THREE.Vector2 {
    const cam = this.host.camera()
    const rect = this.host.canvasRect()
    this.scratchProj.copy(this.pivotVec).project(cam)
    this.scratchProj2.copy(this.pivotVec).addScaledVector(AXIS_VEC[axis], this.gizmoRadius).project(cam)
    const dx = (this.scratchProj2.x - this.scratchProj.x) * 0.5 * rect.width
    const dy = -(this.scratchProj2.y - this.scratchProj.y) * 0.5 * rect.height
    const len = Math.hypot(dx, dy)
    if (len < 1e-3) return new THREE.Vector2(1, 0)
    // 與投影軸向垂直的螢幕切線方向
    return new THREE.Vector2(-dy / len, dx / len)
  }

  private snapAngle(rawDeg: number, shiftFree: boolean): number {
    const step = shiftFree ? 0 : useWizardRotate.getState().snapStep
    if (step > 0) {
      const snapped = Math.round(rawDeg / step) * step
      return Math.abs(snapped) < 1e-6 ? 0 : snapped
    }
    const free = round2(rawDeg)
    return Math.abs(free) < 1e-4 ? 0 : free
  }

  // ---- RotateGizmoController 介面 ------------------------------------------

  takeFinalRigid(): Rigid | null {
    this.endDrag()
    const changed = this.hasAnyRotation()
    const finalRigid = changed ? this.computeTotalRigid() : null
    // 先還原視覺預覽偏移，再交由呼叫端寫入原版 onApplyManual，避免任何雙重疊加
    this.scene.setAlignPreview(null)
    return finalRigid
  }

  cancelPreview(): void {
    this.endDrag()
    this.scene.setAlignPreview(null)
    this.committedRigid = identityRigid()
    this.hasCommittedRotation = false
    this.activeAxis = null
    this.activeDeg = 0
    this.protractorGroup.visible = false
    this.updateRingVisuals()
    this.host.invalidate()
  }

  setActiveAngleDeg(deg: number): void {
    if (!this.active || !Number.isFinite(deg)) return
    const axis = this.activeAxis ?? 'Z'
    this.activeAxis = axis
    this.activeDeg = round2(deg)
    this.applyLivePreview()
    this.updateRingVisuals()
    this.updateProtractorVisuals()
    this.updateFloatingLabelPosition()
    useWizardRotate.getState().setInteraction({
      activeAxis: axis,
      activeDeg: this.activeDeg,
      hasChanges: this.hasAnyRotation(),
    })
    this.host.invalidate()
  }

  selectAxis(axis: RotateAxis): void {
    if (!this.active) return
    this.foldActiveAxisIfDifferent(axis)
    this.dragStartAnchorRad = 0
    this.updateRingVisuals()
    this.updateProtractorVisuals()
    this.updateFloatingLabelPosition()
    useWizardRotate.getState().setInteraction({
      activeAxis: axis,
      activeDeg: this.activeDeg,
      hasChanges: this.hasAnyRotation(),
    })
    this.host.invalidate()
  }

  // ---- SceneLayer 事件 -----------------------------------------------------
  // 注意：SceneManager.clickSteps / hoverSteps 會直接取出 layer.click / layer.hover
  // 作為獨立函式參考呼叫，因此所有 SceneLayer 回呼一律使用箭頭函式永久綁定 this。

  pointerDown = (e: PointerEvent): boolean => {
    if (!this.active || !this.host.hasScan()) return false
    if (e.pointerType === 'touch') return false
    // 僅攔截滑鼠左鍵（不含 Ctrl/Alt/Meta；Shift 可於拖曳旋轉時做自由微調）
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey) return false

    const picked = this.pickRingAxis(e.clientX, e.clientY)
    if (!picked) {
      // 未點中圓環時吞掉純左鍵，防止底層攝影機左鍵誤旋轉；右鍵／滾輪仍正常運作
      return !e.shiftKey
    }

    e.preventDefault()
    const { axis, point } = picked
    this.foldActiveAxisIfDifferent(axis)

    this.dragging = true
    this.dragAxis = axis
    this.dragMoved = false
    this.dragStartClient = { x: e.clientX, y: e.clientY }
    this.dragPrevClient = { x: e.clientX, y: e.clientY }
    this.dragBaseDeg = this.activeDeg
    this.dragAccumRad = 0
    this.dragPlane.setFromNormalAndCoplanarPoint(AXIS_VEC[axis], this.pivotVec)

    const { u, v } = AXIS_BASIS[axis]
    const initialRad = this.rayPlaneAngleRad(axis, e.clientX, e.clientY)
    if (initialRad !== null) {
      this.dragEdgeOn = false
      this.dragPrevRad = initialRad
      // 若首次拖曳此軸（activeDeg === 0），以抓點作為 0° 起始基準線
      if (Math.abs(this.activeDeg) < 1e-6) {
        this.dragStartAnchorRad = initialRad
      } else {
        this.dragStartAnchorRad = initialRad - THREE.MathUtils.degToRad(this.activeDeg)
      }
    } else {
      this.dragEdgeOn = true
      this.dragScreenTangent = this.computeEdgeOnScreenTangent(axis)
      this.scratchRel.subVectors(point, this.pivotVec)
      const fallbackRad = Math.atan2(this.scratchRel.dot(v), this.scratchRel.dot(u))
      this.dragStartAnchorRad = fallbackRad - THREE.MathUtils.degToRad(this.activeDeg)
    }

    this.host.setCursor('grabbing')
    this.updateRingVisuals()
    this.updateProtractorVisuals()
    this.updateFloatingLabelPosition()
    useWizardRotate.getState().setInteraction({
      activeAxis: axis,
      activeDeg: this.activeDeg,
      dragging: true,
      shiftFree: e.shiftKey,
      hasChanges: this.hasAnyRotation(),
    })

    document.addEventListener('pointermove', this.onDocMove)
    document.addEventListener('pointerup', this.onDocUp)
    document.addEventListener('pointercancel', this.onDocUp)
    this.host.invalidate()
    return true
  }

  private readonly onDocMove = (e: PointerEvent): void => {
    if (!this.dragging || !this.dragAxis) return
    const axis = this.dragAxis

    if (!this.dragMoved) {
      const dist = Math.hypot(e.clientX - this.dragStartClient.x, e.clientY - this.dragStartClient.y)
      if (dist < 2.5) return
      this.dragMoved = true
    }

    if (!this.dragEdgeOn) {
      const rad = this.rayPlaneAngleRad(axis, e.clientX, e.clientY)
      if (rad !== null) {
        let stepDelta = rad - this.dragPrevRad
        if (stepDelta > Math.PI) stepDelta -= Math.PI * 2
        if (stepDelta < -Math.PI) stepDelta += Math.PI * 2
        this.dragAccumRad += stepDelta
        this.dragPrevRad = rad
      }
    } else {
      const dx = e.clientX - this.dragPrevClient.x
      const dy = e.clientY - this.dragPrevClient.y
      const projPx = dx * this.dragScreenTangent.x + dy * this.dragScreenTangent.y
      this.dragAccumRad += projPx / 110
    }
    this.dragPrevClient = { x: e.clientX, y: e.clientY }

    const rawDeg = this.dragBaseDeg + THREE.MathUtils.radToDeg(this.dragAccumRad)
    const snapped = this.snapAngle(rawDeg, e.shiftKey)

    this.activeDeg = snapped
    this.applyLivePreview()
    this.updateProtractorVisuals()
    this.updateFloatingLabelPosition()
    useWizardRotate.getState().setInteraction({
      activeAxis: axis,
      activeDeg: snapped,
      dragging: true,
      shiftFree: e.shiftKey,
      hasChanges: this.hasAnyRotation(),
    })
    this.host.invalidate()
  }

  private readonly onDocUp = (): void => {
    this.endDrag()
  }

  private endDrag(): void {
    if (!this.dragging) return
    this.dragging = false
    this.dragAxis = null
    document.removeEventListener('pointermove', this.onDocMove)
    document.removeEventListener('pointerup', this.onDocUp)
    document.removeEventListener('pointercancel', this.onDocUp)
    this.host.setCursor(this.hoveredAxis ? 'grab' : '')
    this.updateRingVisuals()
    useWizardRotate.getState().setInteraction({
      dragging: false,
      shiftFree: false,
      hasChanges: this.hasAnyRotation(),
    })
    this.host.invalidate()
  }

  click = (): boolean => {
    // 旋轉模式下吞掉畫布左鍵單擊，避免誤觸底層量測選點
    return this.active
  }

  hover = (at: { x: number; y: number } | null, covered: boolean): boolean => {
    if (!this.active || !this.host.hasScan()) return false
    if (this.dragging) return true
    if (covered || !at) {
      if (this.hoveredAxis !== null) {
        this.hoveredAxis = null
        this.updateRingVisuals()
        this.host.setCursor('')
        useWizardRotate.getState().setHoveredAxis(null)
        this.host.invalidate()
      }
      return false
    }

    const picked = this.pickRingAxis(at.x, at.y)
    const nextHover = picked?.axis ?? null
    if (nextHover !== this.hoveredAxis) {
      this.hoveredAxis = nextHover
      this.updateRingVisuals()
      this.host.setCursor(nextHover ? 'grab' : '')
      useWizardRotate.getState().setHoveredAxis(nextHover)
      this.host.invalidate()
    }
    return nextHover !== null
  }

  tick = (): void => {
    if (!this.active) return
    this.updateGizmoScale()
    this.updateFloatingLabelPosition()
  }

  themeChanged = (theme: ViewTheme): void => {
    const dark = isDarkTheme(theme)
    this.pivotDotMat.color.setHex(dark ? 0xf3f4f6 : 0x18181b)
    this.dashedCircleMat.color.setHex(dark ? 0xd1d5db : 0x374151)
    this.tickMat.color.setHex(dark ? 0x9ca3af : 0x4b5563)
    this.startRayMat.color.setHex(dark ? 0x9ca3af : 0x6b7280)
    this.host.invalidate()
  }

  scanReplaced = (): void => {
    if (this.active) {
      this.cancelPreview()
      useWizardRotate.getState().exit()
    }
  }

  dispose = (): void => {
    this.endDrag()
    this.syncDragClaim(false)
    if (this.active || this.hoveredAxis !== null) {
      this.scene.setAlignPreview(null)
      this.host.setCursor('')
    }
    this.host.scene.remove(this.root)

    this.pivotDot.geometry.dispose()
    this.pivotDotMat.dispose()

    for (const ax of AXES) {
      const r = this.rings[ax]
      r.ringMesh.geometry.dispose()
      r.ringMat.dispose()
      r.hitMesh.geometry.dispose()
      ;(r.hitMesh.material as THREE.Material).dispose()
      if (r.arrowMeshes.length > 0) r.arrowMeshes[0].geometry.dispose()
    }

    this.dashedCircle.geometry.dispose()
    this.dashedCircleMat.dispose()
    this.tickLines.geometry.dispose()
    this.tickMat.dispose()
    this.startRayGeo.dispose()
    this.startRayMat.dispose()
    this.currRayGeo.dispose()
    this.currRayMat.dispose()
    this.sectorGeo.dispose()
    this.sectorMat.dispose()

    if (getRotateController() === this) registerRotateController(null)
  }
}

export interface RotateGizmoOverlayProps {
  sceneRef: RefObject<SceneManager | null>
  onApplyManual: (m: Rigid) => Promise<boolean | void> | void
}

export function RotateGizmoOverlay({ sceneRef, onApplyManual }: RotateGizmoOverlayProps) {
  const { t } = useT()
  const layerRef = useRef<RotateGizmoLayer | null>(null)
  const angleInputRef = useRef<HTMLInputElement | null>(null)

  const noviceMode = usePrefs((s) => s.noviceMode)
  const workspace = useShell((s) => s.workspace)
  const fileName = useStore((s) => s.fileName)
  const triangleCount = useStore((s) => s.triangleCount)

  const active = useWizardRotate((s) => s.active)
  const snapStep = useWizardRotate((s) => s.snapStep)
  const hoveredAxis = useWizardRotate((s) => s.hoveredAxis)
  const activeAxis = useWizardRotate((s) => s.activeAxis)
  const activeDeg = useWizardRotate((s) => s.activeDeg)
  const shiftFree = useWizardRotate((s) => s.shiftFree)
  const hasChanges = useWizardRotate((s) => s.hasChanges)
  const committing = useWizardRotate((s) => s.committing)
  const labelPos = useWizardRotate((s) => s.labelPos)
  const setSnapStep = useWizardRotate((s) => s.setSnapStep)

  const [editingAngle, setEditingAngle] = useState(false)
  const [angleDraft, setAngleDraft] = useState('')

  const hasScan = Boolean(fileName) && triangleCount > 0
  const modeVisible = active && noviceMode && workspace === 'elements' && hasScan

  // 掛載獨立 3D 旋轉控制器圖層至 SceneManager
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    const layer = new RotateGizmoLayer(scene, scene.layerHost())
    layerRef.current = layer
    const detach = scene.addLayer(layer)
    return () => {
      detach()
      layerRef.current = null
      if (useWizardRotate.getState().active) {
        useWizardRotate.getState().exit()
      }
    }
  }, [sceneRef])

  // 同步 3D 旋轉控制環開關狀態
  useEffect(() => {
    layerRef.current?.setActive(modeVisible)
    if (!modeVisible) setEditingAngle(false)
  }, [modeVisible])

  // 若使用者切離新手模式、切換工作區或清空模型，自動退出並還原預覽
  useEffect(() => {
    if (active && !modeVisible) {
      layerRef.current?.cancelPreview()
      useWizardRotate.getState().exit()
    }
  }, [active, modeVisible])

  const handleCancel = useCallback(() => {
    if (useWizardRotate.getState().committing) return
    setEditingAngle(false)
    layerRef.current?.cancelPreview()
    useWizardRotate.getState().exit()
  }, [])

  const handleConfirm = useCallback(async () => {
    const st = useWizardRotate.getState()
    if (!st.active || st.committing) return
    setEditingAngle(false)
    const ctrl = layerRef.current
    const finalRigid = ctrl?.takeFinalRigid() ?? null
    if (!finalRigid) {
      st.exit()
      return
    }
    st.setCommitting(true)
    try {
      await onApplyManual(finalRigid)
    } finally {
      useWizardRotate.getState().setCommitting(false)
      useWizardRotate.getState().exit()
    }
  }, [onApplyManual])

  // 全域鍵盤快速鍵：Esc 取消、Enter 確認寫入（編輯懸浮數字框時除外）
  useEffect(() => {
    if (!modeVisible) return
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        handleCancel()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        void handleConfirm()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [modeVisible, handleCancel, handleConfirm])

  const startInlineEdit = () => {
    if (committing) return
    const cleaned = Math.abs(activeDeg) < 1e-4 ? '0' : String(round2(activeDeg))
    setAngleDraft(cleaned)
    setEditingAngle(true)
    requestAnimationFrame(() => {
      angleInputRef.current?.focus()
      angleInputRef.current?.select()
    })
  }

  const commitInlineEdit = () => {
    const parsed = Number(angleDraft.trim())
    if (Number.isFinite(parsed)) {
      layerRef.current?.setActiveAngleDeg(parsed)
    }
    setEditingAngle(false)
  }

  if (!modeVisible) return null

  const shownAxis = activeAxis ?? hoveredAxis

  return (
    <div className="rot-gizmo-overlay" data-test="rotate-gizmo-overlay">
      {/* 畫布正上方：吸附步進膠囊列 ＋ 選中軸向提示 */}
      <div className="rot-gizmo-top" data-test="rotate-gizmo-topbar">
        <div className="rot-gizmo-snap-group" role="group" aria-label={t('wiz.rotate.snapGroupAria')}>
          <span className="rot-gizmo-label">{t('wiz.rotate.snapLabel')}</span>
          <div className="rot-gizmo-segs">
            {SNAP_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={snapStep === opt.value ? 'active' : undefined}
                data-test={`rotate-snap-${opt.value}`}
                disabled={committing}
                onClick={() => setSnapStep(opt.value)}
              >
                {opt.labelKey ? t(opt.labelKey) : opt.label}
              </button>
            ))}
          </div>
        </div>

        <span className="rot-gizmo-divider" aria-hidden="true" />

        <div className="rot-gizmo-axis-status" data-test="rotate-gizmo-axis-hint">
          {shownAxis ? (
            <>
              <span
                className="rot-gizmo-axis-dot"
                style={{ backgroundColor: AXIS_COLOR[shownAxis].hex }}
                aria-hidden="true"
              />
              <span className="rot-gizmo-axis-text">
                {activeAxis === shownAxis
                  ? t('wiz.rotate.axisAngle', { axis: shownAxis, angle: formatAngle(activeDeg) })
                  : t('wiz.rotate.axisDragHint', { axis: shownAxis })}
              </span>
            </>
          ) : (
            <span className="rot-gizmo-axis-text dim">
              {t('wiz.rotate.ringHint')}
            </span>
          )}
          {shiftFree && <span className="rot-gizmo-shift-tag">{t('wiz.rotate.shiftFreeTag')}</span>}
        </div>
      </div>

      {/* 3D 投影跟隨：高對比懸浮角度標籤（點擊原位切換數字輸入框） */}
      {activeAxis && labelPos.visible && (
        <div
          className="rot-gizmo-pill-anchor"
          style={{ left: `${labelPos.x}px`, top: `${labelPos.y}px` }}
          data-test="rotate-angle-pill"
        >
          {editingAngle ? (
            <form
              className="rot-gizmo-pill editing"
              style={{ borderColor: AXIS_COLOR[activeAxis].hex }}
              onSubmit={(e) => {
                e.preventDefault()
                commitInlineEdit()
              }}
            >
              <span
                className="rot-gizmo-axis-dot"
                style={{ backgroundColor: AXIS_COLOR[activeAxis].hex }}
                aria-hidden="true"
              />
              <input
                ref={angleInputRef}
                type="number"
                step="0.01"
                className="rot-gizmo-angle-input"
                data-test="rotate-angle-input"
                value={angleDraft}
                onChange={(e) => setAngleDraft(e.target.value)}
                onBlur={commitInlineEdit}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    setEditingAngle(false)
                  } else if (e.key === 'Enter') {
                    e.preventDefault()
                    e.stopPropagation()
                    commitInlineEdit()
                  }
                }}
              />
              <span className="rot-gizmo-deg-unit">°</span>
            </form>
          ) : (
            <button
              type="button"
              className="rot-gizmo-pill"
              style={{ borderColor: AXIS_COLOR[activeAxis].hex }}
              data-test="rotate-angle-button"
              onClick={startInlineEdit}
              title={t('wiz.rotate.angleBtnTitle')}
            >
              <span
                className="rot-gizmo-axis-dot"
                style={{ backgroundColor: AXIS_COLOR[activeAxis].hex }}
                aria-hidden="true"
              />
              <span className="rot-gizmo-pill-val">{formatAngle(activeDeg)}</span>
            </button>
          )}
        </div>
      )}

      {/* 畫布正下方：取消 (Esc) 與 已完成 (Enter) 懸浮按鈕列 */}
      <div className="rot-gizmo-bottom" data-test="rotate-gizmo-bottombar">
        <button
          type="button"
          className="rot-gizmo-btn cancel"
          data-test="rotate-gizmo-cancel"
          disabled={committing}
          onClick={handleCancel}
          title={t('wiz.rotate.cancelTitle')}
        >
          {t('wiz.rotate.cancel')}
        </button>
        <button
          type="button"
          className="rot-gizmo-btn confirm"
          data-test="rotate-gizmo-confirm"
          disabled={committing}
          onClick={() => void handleConfirm()}
          title={t('wiz.rotate.confirmTitle')}
        >
          {committing ? (
            <>
              <span className="spinner" />
              {t('wiz.rotate.applying')}
            </>
          ) : hasChanges ? (
            t('wiz.rotate.done')
          ) : (
            t('wiz.rotate.done')
          )}
        </button>
      </div>
    </div>
  )
}
