// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 2「點面放平底面（貼平 Z=0）」獨立 3D 選面圖層（SceneLayer）與上方提示條。
// 嚴格獨立於 src/core/ 與 Worker 之外：僅唯讀掃描幾何與 BVH，計算點擊點周圍區域平均法向量，
// 將該法向轉至世界正下方 (0, 0, -1) 並平移使最低點貼齊 Z=0，再比照 RotateGizmoOverlay
// 透過原版 onApplyManual 一次寫入底層（同步 3D、Worker、量測與 Ctrl+Z Undo）。

import { useCallback, useEffect, useRef, type RefObject } from 'react'
import * as THREE from 'three'
import { INTERSECTED, NOT_INTERSECTED } from 'three-mesh-bvh'
import { manualRigid } from '../core/alignment'
import { rigidCompose, type Rigid } from '../core/deviation/rigid'
import { usePrefs } from '../state/prefsStore'
import { useShell } from '../state/shellStore'
import { useStore } from '../state/store'
import type { SceneLayer, SceneLayerHost } from '../viewer/sceneLayers'
import type { PickHit, SceneManager } from '../viewer/SceneManager'
import type { ViewTheme } from '../viewer/viewThemes'
import { useWizardFlattenBottom } from './flattenBottomStore'

/** Shapr3D 幾何藍（淺／深主題） */
const PREVIEW_COLOR_LIGHT = 0x1e6bff
const PREVIEW_COLOR_DARK = 0x2e7bff

/** 區域法向量平均過濾門檻：與點擊面法線夾角小於 25°（cos 25° ≈ 0.9063） */
const LOCAL_NORMAL_MIN_DOT = Math.cos((25 * Math.PI) / 180)
/** 區域法向量收集預設半徑（一般尺寸模型為 4 mm，落在 3～5 mm 範圍） */
const DEFAULT_SAMPLE_RADIUS = 4.0

const WORLD_DOWN = new THREE.Vector3(0, 0, -1)
const UNIT_Z = new THREE.Vector3(0, 0, 1)
const UNIT_X = new THREE.Vector3(1, 0, 0)

function isDarkTheme(theme: ViewTheme): boolean {
  const c = new THREE.Color(theme.stage)
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.45
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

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

function buildArrowShaftGeometry(): THREE.BufferGeometry {
  const pts = new Float32Array([0, 0, 0, 0, 0, 0.85])
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pts, 3))
  return geo
}

class FlattenBottomLayer implements SceneLayer {
  /** 優先於筆刷與元素拾取，低於旋轉控制器 */
  readonly order = 11
  readonly covers = true

  private readonly scene: SceneManager
  private readonly host: SceneLayerHost
  private readonly onPickRigid: (m: Rigid) => Promise<void>

  private active = false

  // 3D 法線預覽圓盤與法向箭頭（掛載於 partGroup）
  private previewGroup = new THREE.Group()
  private diskGeo: THREE.CircleGeometry
  private diskMat: THREE.MeshBasicMaterial
  private diskMesh: THREE.Mesh
  private ringGeo: THREE.BufferGeometry
  private ringMat: THREE.LineBasicMaterial
  private ringLoop: THREE.LineLoop
  private shaftGeo: THREE.BufferGeometry
  private shaftLine: THREE.Line
  private coneGeo: THREE.ConeGeometry
  private coneMat: THREE.MeshBasicMaterial
  private coneMesh: THREE.Mesh

  // 暫存幾何物件（避免 hover 每幀分配 GC）
  private readonly sphere = new THREE.Sphere()
  private readonly scratchCenter = new THREE.Vector3()
  private readonly scratchHitN = new THREE.Vector3()
  private readonly scratchSumN = new THREE.Vector3()
  private readonly scratchNear = new THREE.Vector3()
  private readonly scratchE1 = new THREE.Vector3()
  private readonly scratchE2 = new THREE.Vector3()
  private readonly scratchQuat = new THREE.Quaternion()

  constructor(
    scene: SceneManager,
    host: SceneLayerHost,
    onPickRigid: (m: Rigid) => Promise<void>,
  ) {
    this.scene = scene
    this.host = host
    this.onPickRigid = onPickRigid

    const blue = isDarkTheme(host.theme()) ? PREVIEW_COLOR_DARK : PREVIEW_COLOR_LIGHT

    this.diskGeo = new THREE.CircleGeometry(1, 48)
    this.diskMat = new THREE.MeshBasicMaterial({
      color: blue,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    this.diskMesh = new THREE.Mesh(this.diskGeo, this.diskMat)
    this.diskMesh.renderOrder = 14

    this.ringGeo = buildRingGeometry(48)
    this.ringMat = new THREE.LineBasicMaterial({
      color: blue,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    })
    this.ringLoop = new THREE.LineLoop(this.ringGeo, this.ringMat)
    this.ringLoop.renderOrder = 16

    this.shaftGeo = buildArrowShaftGeometry()
    this.shaftLine = new THREE.Line(this.shaftGeo, this.ringMat)
    this.shaftLine.renderOrder = 16

    this.coneGeo = new THREE.ConeGeometry(0.16, 0.34, 16)
    this.coneGeo.rotateX(Math.PI / 2)
    this.coneGeo.translate(0, 0, 0.92)
    this.coneMat = new THREE.MeshBasicMaterial({
      color: blue,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    })
    this.coneMesh = new THREE.Mesh(this.coneGeo, this.coneMat)
    this.coneMesh.renderOrder = 16

    this.previewGroup.add(this.diskMesh, this.ringLoop, this.shaftLine, this.coneMesh)
    this.previewGroup.visible = false
    this.previewGroup.frustumCulled = false
    this.host.partGroup.add(this.previewGroup)
  }

  setActive(on: boolean): void {
    if (this.active === on) return
    this.active = on
    if (!on) {
      this.previewGroup.visible = false
      this.host.setCursor('')
    } else {
      this.host.requestHover()
    }
    this.host.invalidate()
  }

  hover = (at: { x: number; y: number } | null): boolean => {
    if (!this.active) return false
    if (!at || useWizardFlattenBottom.getState().committing) {
      if (this.previewGroup.visible) {
        this.previewGroup.visible = false
        this.host.invalidate()
      }
      this.host.setCursor('')
      return false
    }

    const hit = this.host.pickScan(at.x, at.y)
    if (!hit) {
      if (this.previewGroup.visible) {
        this.previewGroup.visible = false
        this.host.invalidate()
      }
      this.host.setCursor('crosshair')
      return false
    }

    const avgN = this.computeLocalAverageNormal(hit)
    this.placePreviewDisk(hit.point, avgN)
    this.host.setCursor('crosshair')
    this.host.invalidate()
    return true
  }

  click = (clientX: number, clientY: number): boolean => {
    if (!this.active) return false
    if (useWizardFlattenBottom.getState().committing) return true

    const hit = this.host.pickScan(clientX, clientY)
    if (!hit) return true

    const avgN = this.computeLocalAverageNormal(hit)
    const rigid = this.buildFlattenToZ0Rigid(avgN)
    this.previewGroup.visible = false
    this.host.setCursor('')
    this.host.invalidate()
    if (rigid) {
      void this.onPickRigid(rigid)
    }
    return true
  }

  themeChanged = (theme: ViewTheme): void => {
    const blue = isDarkTheme(theme) ? PREVIEW_COLOR_DARK : PREVIEW_COLOR_LIGHT
    this.diskMat.color.setHex(blue)
    this.ringMat.color.setHex(blue)
    this.coneMat.color.setHex(blue)
    this.host.invalidate()
  }

  partMoved = (): void => {
    if (this.previewGroup.visible) {
      this.previewGroup.visible = false
      this.host.invalidate()
    }
  }

  scanReplaced = (): void => {
    this.previewGroup.visible = false
    this.host.invalidate()
  }

  dispose = (): void => {
    this.active = false
    this.previewGroup.visible = false
    this.host.setCursor('')
    this.host.partGroup.remove(this.previewGroup)
    this.diskGeo.dispose()
    this.diskMat.dispose()
    this.ringGeo.dispose()
    this.ringMat.dispose()
    this.shaftGeo.dispose()
    this.coneGeo.dispose()
    this.coneMat.dispose()
  }

  // ---- 區域平均法向量與貼平 Z=0 剛體變換計算 --------------------------------

  private sampleRadius(): number {
    const modelR = this.host.modelRadius()
    if (modelR >= 15) return DEFAULT_SAMPLE_RADIUS
    return Math.max(0.5, modelR * 0.25)
  }

  private computeLocalAverageNormal(hit: PickHit): THREE.Vector3 {
    const hitN = this.scratchHitN.set(hit.normal[0], hit.normal[1], hit.normal[2])
    if (hitN.lengthSq() < 1e-12) {
      hitN.set(0, 0, -1)
    } else {
      hitN.normalize()
    }

    const scanGeo = this.scene.scanGeometry()
    const scanMesh = this.scene.scanMesh()
    if (!scanGeo || !scanMesh) return hitN.clone()

    const radius = this.sampleRadius()
    const r2 = radius * radius
    const centre = this.scratchCenter.set(hit.point[0], hit.point[1], hit.point[2])
    const sumN = this.scratchSumN.set(0, 0, 0)

    const bvh = (
      scanGeo as THREE.BufferGeometry & {
        boundsTree?: {
          shapecast: (cb: {
            intersectsBounds: (box: THREE.Box3) => number
            intersectsTriangle: (tri: THREE.Triangle, triIndex: number) => boolean
          }) => void
        }
      }
    ).boundsTree

    if (bvh) {
      this.sphere.center.copy(centre)
      this.sphere.radius = radius
      const near = this.scratchNear
      const e1 = this.scratchE1
      const e2 = this.scratchE2

      bvh.shapecast({
        intersectsBounds: (box) => (this.sphere.intersectsBox(box) ? INTERSECTED : NOT_INTERSECTED),
        intersectsTriangle: (tri) => {
          tri.closestPointToPoint(centre, near)
          if (near.distanceToSquared(centre) > r2) return false
          e1.subVectors(tri.b, tri.a)
          e2.subVectors(tri.c, tri.a)
          e1.cross(e2)
          const nLenSq = e1.lengthSq()
          if (nLenSq <= 1e-24) return false
          // 僅收集法線夾角小於 25° 之鄰近平面，並以面積加權平均抵抗雜訊
          if (e1.dot(hitN) < LOCAL_NORMAL_MIN_DOT * Math.sqrt(nLenSq)) return false
          sumN.add(e1)
          return false
        },
      })
    } else {
      const pos = scanMesh.positions
      const idx = scanMesh.indices
      const totalTris = Math.floor(idx.length / 3)
      const cx = centre.x
      const cy = centre.y
      const cz = centre.z
      const hnx = hitN.x
      const hny = hitN.y
      const hnz = hitN.z
      for (let t = 0; t < totalTris; t++) {
        const ia = idx[t * 3] * 3
        const ib = idx[t * 3 + 1] * 3
        const ic = idx[t * 3 + 2] * 3
        const mx = (pos[ia] + pos[ib] + pos[ic]) / 3 - cx
        const my = (pos[ia + 1] + pos[ib + 1] + pos[ic + 1]) / 3 - cy
        const mz = (pos[ia + 2] + pos[ib + 2] + pos[ic + 2]) / 3 - cz
        if (mx * mx + my * my + mz * mz > r2) continue

        const ux = pos[ib] - pos[ia]
        const uy = pos[ib + 1] - pos[ia + 1]
        const uz = pos[ib + 2] - pos[ia + 2]
        const vx = pos[ic] - pos[ia]
        const vy = pos[ic + 1] - pos[ia + 1]
        const vz = pos[ic + 2] - pos[ia + 2]
        const nx = uy * vz - uz * vy
        const ny = uz * vx - ux * vz
        const nz = ux * vy - uy * vx
        const nLen = Math.hypot(nx, ny, nz)
        if (nLen <= 1e-12) continue
        if ((nx * hnx + ny * hny + nz * hnz) / nLen < LOCAL_NORMAL_MIN_DOT) continue
        sumN.x += nx
        sumN.y += ny
        sumN.z += nz
      }
    }

    if (sumN.lengthSq() > 1e-12) {
      return sumN.clone().normalize()
    }
    return hitN.clone()
  }

  private placePreviewDisk(point: readonly [number, number, number], normal: THREE.Vector3): void {
    const wpp = Math.max(this.host.worldPerPixel(), 1e-5)
    const modelR = Math.max(this.host.modelRadius(), 1)
    const diskR = clamp(wpp * 24, Math.min(2.5, modelR * 0.08), Math.max(6, modelR * 0.16))
    const lift = Math.max(diskR * 0.02, wpp * 1.2)

    this.scratchQuat.setFromUnitVectors(UNIT_Z, normal)
    this.previewGroup.position.set(
      point[0] + normal.x * lift,
      point[1] + normal.y * lift,
      point[2] + normal.z * lift,
    )
    this.previewGroup.quaternion.copy(this.scratchQuat)
    this.previewGroup.scale.setScalar(diskR)
    this.previewGroup.visible = true
  }

  /**
   * 計算將區域平均法向量 avgN 轉向世界正下方 (0, 0, -1) 的最短旋轉，
   * 並平移使模型 X/Y 維持於原中心、最低點精準貼齊 Z = 0。
   */
  private buildFlattenToZ0Rigid(avgN: THREE.Vector3): Rigid | null {
    const scanGeo = this.scene.scanGeometry()
    if (!scanGeo) return null
    const posAttr = scanGeo.getAttribute('position') as THREE.BufferAttribute | undefined
    if (!posAttr || posAttr.count === 0) return null

    const q = new THREE.Quaternion()
    const dot = avgN.dot(WORLD_DOWN)
    if (dot > 0.999999) {
      q.identity()
    } else if (dot < -0.999999) {
      q.setFromAxisAngle(UNIT_X, Math.PI)
    } else {
      q.setFromUnitVectors(avgN, WORLD_DOWN)
    }

    // 拆解為 ZYX 尤拉角並透過原版 manualRigid + rigidCompose 嚴格依 Rz ∘ Ry ∘ Rx 組合
    const euler = new THREE.Euler().setFromQuaternion(q, 'ZYX')
    const rx = manualRigid([0, 0, 0], [THREE.MathUtils.radToDeg(euler.x), 0, 0])
    const ry = manualRigid([0, 0, 0], [0, THREE.MathUtils.radToDeg(euler.y), 0])
    const rz = manualRigid([0, 0, 0], [0, 0, THREE.MathUtils.radToDeg(euler.z)])
    const rotRigid = rigidCompose(rz, rigidCompose(ry, rx))

    // 計算旋轉後全體頂點的最小 Z 座標，確保模型最低點精準貼齊 Z = 0 地板
    const rotMat = new THREE.Matrix4().makeRotationFromQuaternion(q)
    const e = rotMat.elements
    const r20 = e[2]
    const r21 = e[6]
    const r22 = e[10]
    const arr = posAttr.array as Float32Array
    let minZ = Infinity
    for (let i = 0; i < arr.length; i += 3) {
      const z = r20 * arr[i] + r21 * arr[i + 1] + r22 * arr[i + 2]
      if (z < minZ) minZ = z
    }

    const c = this.host.modelCenter()
    const rotCenter = new THREE.Vector3(c[0], c[1], c[2]).applyQuaternion(q)
    const tx = c[0] - rotCenter.x
    const ty = c[1] - rotCenter.y
    const tz = Number.isFinite(minZ) ? -minZ : 0
    const transRigid = manualRigid([tx, ty, tz], [0, 0, 0])

    return rigidCompose(transRigid, rotRigid)
  }
}

export interface FlattenBottomOverlayProps {
  sceneRef: RefObject<SceneManager | null>
  onApplyManual: (m: Rigid) => Promise<boolean | void> | void
}

export function FlattenBottomOverlay({ sceneRef, onApplyManual }: FlattenBottomOverlayProps) {
  const layerRef = useRef<FlattenBottomLayer | null>(null)
  const onApplyManualRef = useRef(onApplyManual)
  onApplyManualRef.current = onApplyManual

  const noviceMode = usePrefs((s) => s.noviceMode)
  const workspace = useShell((s) => s.workspace)
  const fileName = useStore((s) => s.fileName)
  const triangleCount = useStore((s) => s.triangleCount)

  const active = useWizardFlattenBottom((s) => s.active)
  const committing = useWizardFlattenBottom((s) => s.committing)

  const hasScan = Boolean(fileName) && triangleCount > 0
  const modeVisible = active && noviceMode && workspace === 'elements' && hasScan

  const handleApplyFlatten = useCallback(async (m: Rigid) => {
    const st = useWizardFlattenBottom.getState()
    if (st.committing) return
    st.setCommitting(true)
    try {
      await onApplyManualRef.current(m)
      useWizardFlattenBottom
        .getState()
        .setFeedback('ok', '已將所選平面放平為底面並貼齊 Z = 0 地板（支援 Ctrl+Z 復原）。')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      useWizardFlattenBottom.getState().setFeedback('err', `點面放平失敗：${msg}`)
    } finally {
      useWizardFlattenBottom.getState().exit()
    }
  }, [])

  // 掛載獨立 3D 選面圖層至 SceneManager；離開新手模式卸載時徹底移除覆蓋層與事件
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    const layer = new FlattenBottomLayer(scene, scene.layerHost(), handleApplyFlatten)
    layerRef.current = layer
    const detach = scene.addLayer(layer)
    return () => {
      detach()
      layerRef.current = null
      if (useWizardFlattenBottom.getState().active) {
        useWizardFlattenBottom.getState().exit()
      }
    }
  }, [sceneRef, handleApplyFlatten])

  useEffect(() => {
    layerRef.current?.setActive(modeVisible)
  }, [modeVisible])

  // 切至進階後處理、切換工作區或卸載模型時自動退出選面模式
  useEffect(() => {
    if (active && !modeVisible) {
      useWizardFlattenBottom.getState().exit()
    }
  }, [active, modeVisible])

  // 按 Esc 立即取消選面模式
  useEffect(() => {
    if (!modeVisible) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        useWizardFlattenBottom.getState().exit()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [modeVisible])

  if (!modeVisible) return null

  return (
    <div className="flatten-bottom-overlay" data-test="flatten-bottom-overlay">
      <div className="flatten-bottom-banner" data-test="flatten-bottom-banner">
        <span className="flatten-bottom-dot" aria-hidden="true" />
        <span className="flatten-bottom-text">
          {committing ? '正在放平底面並貼齊 Z = 0…' : '請在模型上點擊要當作底部的平面（按 Esc 取消）'}
        </span>
        {!committing && (
          <button
            type="button"
            className="flatten-bottom-cancel"
            data-test="flatten-bottom-cancel"
            onClick={() => useWizardFlattenBottom.getState().exit()}
          >
            取消
          </button>
        )}
      </div>
    </div>
  )
}
