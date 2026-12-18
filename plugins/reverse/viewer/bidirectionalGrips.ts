// SPDX-License-Identifier: AGPL-3.0-only
// Interactive 3D bidirectional arrow handles for Reverse Engineering features
// (Fillet, Chamfer, and Extrude start/end). Built as a single-piece 3D arrow
// (double cone tips + cylinder shaft + enlarged invisible hit cylinder) in
// Three.js so dragging directly on the arrow drives the feature smoothly.

import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import type { Vec3 } from '../../../src/core/types'
import type { SceneLayer, SceneLayerHost } from '../../../src/viewer/sceneLayers'
import type { FeatureGripSide } from '../core/preview'

export interface BidirectionalGripSpec {
  side: FeatureGripSide
  position: Vec3
  dir: Vec3
  color?: string
}

export type BidirectionalGripBooleanOp = 'join' | 'cut' | 'new'

export interface BidirectionalGripBooleanSpec {
  op: BidirectionalGripBooleanOp
  canCut: boolean
  labels: { join: string; cut: string; new: string }
  onChange: (op: BidirectionalGripBooleanOp) => void
}

export interface BidirectionalGripFieldSpec {
  side: FeatureGripSide
  value: number
  unit: string
  text?: string
  booleanOp?: BidirectionalGripBooleanSpec
}

export type BidirectionalGripDragHandler = (side: FeatureGripSide, delta: number, phase: 'start' | 'move' | 'end') => void

interface GripItem {
  side: FeatureGripSide
  position: THREE.Vector3
  dir: THREE.Vector3
  group: THREE.Group
  material: THREE.MeshStandardMaterial
  baseColor: THREE.Color
  hoverColor: THREE.Color
  hitMesh: THREE.Mesh
}

interface ActiveDrag {
  side: FeatureGripSide
  originWorld: THREE.Vector3
  dirWorld: THREE.Vector3
  startParam: number
  lastDelta: number
  pointerId: number
  onMove: (e: PointerEvent) => void
  onUp: (e: PointerEvent) => void
}

const DEFAULT_COLOR = '#FF9F0A'
const HOVER_COLOR = '#FFC04D'
const UP = new THREE.Vector3(0, 1, 0)
const SCREEN_SCALE_PX = 16
const HOVER_SCALE = 1.24
const TIP_LOCAL_Y = 1.24
const FIELD_GAP_PX = 8
// Minimum 3 mm total arrow length (2 * TIP_LOCAL_Y local units) so handles
// never collapse to 0 or NaN when no scan mesh is loaded.
const MIN_GRIP_SCALE = 3 / (2 * TIP_LOCAL_Y)

interface FloatingField {
  side: FeatureGripSide
  label: CSS2DObject
  input: HTMLInputElement
  unit: HTMLElement
  boolBar: HTMLDivElement
  boolBtns: Record<BidirectionalGripBooleanOp, HTMLButtonElement>
  onBoolChange: ((op: BidirectionalGripBooleanOp) => void) | null
  value: number
}

/** Closest parameter t along line (origin + t * dir) to ray (rayOrigin + s * rayDir). */
function lineParamForRay(origin: THREE.Vector3, dir: THREE.Vector3, ray: THREE.Ray): number | null {
  const w = new THREE.Vector3().subVectors(origin, ray.origin)
  const b = dir.dot(ray.direction)
  const denom = 1 - b * b
  if (denom < 1e-6) return null
  return (b * ray.direction.dot(w) - dir.dot(w)) / denom
}

export class BidirectionalGrips {
  private host: SceneLayerHost
  private root = new THREE.Group()
  private fieldGroup = new THREE.Group()
  private field: FloatingField | null = null
  private items: GripItem[] = []
  private hitMeshes: THREE.Mesh[] = []
  private hoveredIndex: number | null = null
  private active: ActiveDrag | null = null
  private viewportH = 1

  // Shared unit geometries for all bidirectional arrow handles
  private shaftGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.96, 16)
  private coneGeo = new THREE.ConeGeometry(0.38, 0.76, 20)
  private hitGeo = new THREE.CylinderGeometry(0.82, 0.82, 2.9, 12)
  private hitMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
    depthTest: false,
  })

  onDrag: BidirectionalGripDragHandler | null = null
  onHover: ((side: FeatureGripSide | null) => void) | null = null
  onFieldCommit: ((side: FeatureGripSide, text: string) => void) | null = null
  onFieldClose: (() => void) | null = null

  constructor(host: SceneLayerHost) {
    this.host = host
    this.root.name = 're-bidirectional-grips'
    this.fieldGroup.name = 're-bidirectional-grip-field'
    this.host.partGroup.add(this.root)
    this.host.partGroup.add(this.fieldGroup)
  }

  /** Replace the active set of 3D bidirectional arrow handles.
   *  Preserves an in-progress drag when the store updates grip positions mid-drag. */
  set(specs: readonly BidirectionalGripSpec[]): void {
    // Fast path: same sides in same order -> update transforms in place
    if (specs.length === this.items.length && specs.every((s, i) => s.side === this.items[i].side)) {
      for (let i = 0; i < specs.length; i++) {
        this.applyTransform(this.items[i], specs[i].position, specs[i].dir)
      }
      this.updateScales()
      this.host.invalidate()
      return
    }

    this.clearMeshes()
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]
      const baseColor = new THREE.Color(spec.color ?? DEFAULT_COLOR)
      const hoverColor = new THREE.Color(HOVER_COLOR)
      const material = new THREE.MeshStandardMaterial({
        color: baseColor,
        emissive: baseColor,
        emissiveIntensity: 0.38,
        roughness: 0.28,
        metalness: 0.08,
        depthTest: false,
        depthWrite: false,
      })

      const group = new THREE.Group()
      group.renderOrder = 950
      group.userData.gripIndex = i
      group.userData.gripSide = spec.side

      const shaft = new THREE.Mesh(this.shaftGeo, material)
      shaft.renderOrder = 950
      shaft.userData.gripIndex = i
      shaft.userData.gripSide = spec.side

      const tipPos = new THREE.Mesh(this.coneGeo, material)
      tipPos.position.set(0, 0.86, 0)
      tipPos.renderOrder = 950
      tipPos.userData.gripIndex = i
      tipPos.userData.gripSide = spec.side

      const tipNeg = new THREE.Mesh(this.coneGeo, material)
      tipNeg.position.set(0, -0.86, 0)
      tipNeg.rotation.z = Math.PI
      tipNeg.renderOrder = 950
      tipNeg.userData.gripIndex = i
      tipNeg.userData.gripSide = spec.side

      const hitMesh = new THREE.Mesh(this.hitGeo, this.hitMat)
      hitMesh.renderOrder = 949
      hitMesh.userData.gripIndex = i
      hitMesh.userData.gripSide = spec.side

      group.add(shaft, tipPos, tipNeg, hitMesh)

      const item: GripItem = {
        side: spec.side,
        position: new THREE.Vector3(),
        dir: new THREE.Vector3(0, 1, 0),
        group,
        material,
        baseColor,
        hoverColor,
        hitMesh,
      }
      this.applyTransform(item, spec.position, spec.dir)
      this.root.add(group)
      this.items.push(item)
      this.hitMeshes.push(hitMesh, shaft, tipPos, tipNeg)
    }

    this.hoveredIndex = null
    this.updateScales()
    this.host.invalidate()
  }

  private applyTransform(item: GripItem, position: Vec3, dir: Vec3): void {
    item.position.set(position[0], position[1], position[2])
    item.dir.set(dir[0], dir[1], dir[2])
    if (item.dir.lengthSq() < 1e-8) item.dir.set(0, 1, 0)
    else item.dir.normalize()
    item.group.position.copy(item.position)
    item.group.quaternion.setFromUnitVectors(UP, item.dir)
  }

  private clearMeshes(): void {
    for (const item of this.items) {
      this.root.remove(item.group)
      item.material.dispose()
    }
    this.items = []
    this.hitMeshes = []
  }

  private pickIndex(clientX: number, clientY: number): number | null {
    if (this.hitMeshes.length === 0) return null
    this.host.setPickRay(clientX, clientY)
    const hits = this.host.raycaster.intersectObjects(this.hitMeshes, false)
    for (const hit of hits) {
      const idx = hit.object.userData.gripIndex
      if (typeof idx === 'number' && idx >= 0 && idx < this.items.length) return idx
    }
    return null
  }

  private setHovered(index: number | null): void {
    if (this.hoveredIndex === index) return
    this.hoveredIndex = index
    this.refreshVisuals()
    this.host.setCursor(this.active ? 'grabbing' : index !== null ? 'grab' : '')
    this.onHover?.(index !== null ? this.items[index]?.side ?? null : null)
    this.host.invalidate()
  }

  private refreshVisuals(): void {
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i]
      const lit = this.active ? this.active.side === item.side : this.hoveredIndex === i
      item.material.color.copy(lit ? item.hoverColor : item.baseColor)
      item.material.emissive.copy(lit ? item.hoverColor : item.baseColor)
      item.material.emissiveIntensity = lit ? 0.68 : 0.38
    }
    this.updateScales()
  }

  private computeWorldPerPx(cam: THREE.Camera, worldPos: THREE.Vector3): number {
    const h = this.viewportH > 1 ? this.viewportH : Math.max(1, typeof window !== 'undefined' ? window.innerHeight || 720 : 720)
    let worldPerPx = Number.NaN
    if (cam instanceof THREE.OrthographicCamera) {
      if (Number.isFinite(cam.zoom) && cam.zoom > 1e-6) {
        worldPerPx = Math.abs(cam.top - cam.bottom) / cam.zoom / h
      }
    } else if (cam instanceof THREE.PerspectiveCamera) {
      const dist = cam.position.distanceTo(worldPos)
      if (Number.isFinite(dist) && dist > 1e-6 && Number.isFinite(cam.fov) && cam.fov > 0) {
        worldPerPx = (2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov) * 0.5)) / h
      }
    }
    if (Number.isFinite(worldPerPx) && worldPerPx > 0) return worldPerPx
    // Fallback when no scan mesh is loaded or camera metrics are not yet settled:
    // derive a finite scale from the CAD partGroup bounding box.
    const box = new THREE.Box3()
    for (const child of this.host.partGroup.children) {
      if (child === this.root || child === this.fieldGroup || !child.visible) continue
      box.expandByObject(child)
    }
    if (!box.isEmpty()) {
      const diag = box.getSize(new THREE.Vector3()).length()
      if (Number.isFinite(diag) && diag > 1e-3) return diag / h
    }
    return 0.25
  }

  private updateScales(): void {
    if (this.items.length === 0) return
    const cam = this.host.camera()
    const worldPos = new THREE.Vector3()
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i]
      item.group.getWorldPosition(worldPos)
      const worldPerPx = this.computeWorldPerPx(cam, worldPos)
      const lit = this.active ? this.active.side === item.side : this.hoveredIndex === i
      const rawScale = worldPerPx * SCREEN_SCALE_PX * (lit ? HOVER_SCALE : 1)
      const scale = Number.isFinite(rawScale) && rawScale > 0 ? Math.max(MIN_GRIP_SCALE, rawScale) : MIN_GRIP_SCALE
      item.group.scale.setScalar(scale)
    }
    this.placeField()
  }

  /** Show or update the floating numeric input box next to a bidirectional arrow handle. */
  setField(field: BidirectionalGripFieldSpec | null): void {
    if (!field || !this.items.some((it) => it.side === field.side)) {
      this.dropField()
      return
    }
    if (!this.field || this.field.side !== field.side) {
      this.dropField()
      const wrap = document.createElement('div')
      wrap.className = 'grip-field-wrap'
      wrap.style.pointerEvents = 'auto'
      const div = document.createElement('div')
      div.className = 'viewport-label grip-field'
      const input = document.createElement('input')
      input.type = 'text'
      input.inputMode = 'decimal'
      input.spellcheck = false
      input.dataset.test = 'grip-field'
      input.title = 'The number this grip drags — type a value and press Enter; Escape closes the field'
      const unit = document.createElement('i')
      div.append(input, unit)
      const boolBar = document.createElement('div')
      boolBar.className = 'grip-bool-pill'
      boolBar.dataset.test = 'extrude-bool-pill'
      boolBar.style.display = 'none'
      const ops: BidirectionalGripBooleanOp[] = ['join', 'cut', 'new']
      const boolBtns = {} as Record<BidirectionalGripBooleanOp, HTMLButtonElement>
      for (const op of ops) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = `grip-bool-btn${op === 'cut' ? ' is-cut' : ''}`
        btn.dataset.test = `extrude-bool-${op}`
        btn.addEventListener('click', (e) => {
          e.stopPropagation()
          e.preventDefault()
          if (!btn.disabled) this.field?.onBoolChange?.(op)
        })
        boolBar.append(btn)
        boolBtns[op] = btn
      }
      wrap.append(div, boolBar)
      const stop = (e: Event) => e.stopPropagation()
      wrap.addEventListener('pointerdown', stop)
      wrap.addEventListener('pointerup', stop)
      wrap.addEventListener('mousedown', stop)
      wrap.addEventListener('click', stop)
      wrap.addEventListener('wheel', stop)
      input.addEventListener('keydown', (e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          if (input.value.trim() !== '' && this.field) this.onFieldCommit?.(this.field.side, input.value.trim())
          input.blur()
        } else if (e.key === 'Escape') {
          this.onFieldClose?.()
        }
      })
      const label = new CSS2DObject(wrap)
      this.fieldGroup.add(label)
      this.field = { side: field.side, label, input, unit, boolBar, boolBtns, onBoolChange: null, value: Number.NaN }
    }
    const f = this.field
    f.unit.textContent = field.unit
    f.input.readOnly = this.active !== null
    const places = field.unit === 'in' ? 3 : 2
    const round = (v: number): number => Math.round(v * 10 ** places) / 10 ** places
    const shown = field.text ?? String(round(field.value))
    if (document.activeElement !== f.input && (f.value !== field.value || f.input.value !== shown)) f.input.value = shown
    f.input.title = field.text ? `${field.text} = ${round(field.value)} ${field.unit}` : 'The number this grip drags — type a value and press Enter; Escape closes the field'
    f.value = field.value
    if (field.booleanOp) {
      const b = field.booleanOp
      f.boolBar.style.display = 'inline-flex'
      f.onBoolChange = b.onChange
      for (const op of ['join', 'cut', 'new'] as const) {
        const btn = f.boolBtns[op]
        btn.textContent = b.labels[op]
        btn.disabled = op === 'cut' && !b.canCut
        btn.classList.toggle('active', b.op === op)
      }
    } else {
      f.boolBar.style.display = 'none'
      f.onBoolChange = null
    }
    this.placeField()
  }

  private dropField(): void {
    if (!this.field) return
    this.fieldGroup.remove(this.field.label)
    this.field.label.element.remove()
    this.field = null
    this.host.invalidate()
  }

  private placeField(): void {
    const f = this.field
    if (!f) return
    const item = this.items.find((it) => it.side === f.side)
    if (!item) {
      f.label.visible = false
      return
    }
    f.label.visible = true
    const cam = this.host.camera()
    const worldPos = new THREE.Vector3()
    item.group.getWorldPosition(worldPos)
    const worldPerPx = this.computeWorldPerPx(cam, worldPos)
    const rawOffset = item.group.scale.y * TIP_LOCAL_Y + FIELD_GAP_PX * worldPerPx
    const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : MIN_GRIP_SCALE * TIP_LOCAL_Y
    f.label.position.copy(item.position).addScaledVector(item.dir, offset)
    this.host.partGroup.updateWorldMatrix(true, false)
    const onScreen = item.dir
      .clone()
      .transformDirection(this.host.partGroup.matrixWorld)
      .applyQuaternion(cam.quaternion.clone().invert())
    const m = Math.max(Math.abs(onScreen.x), Math.abs(onScreen.y))
    const [x, y] = !Number.isFinite(m) || m < 0.2 ? [1, 0] : [onScreen.x / m, onScreen.y / m]
    f.label.center.set(0.5 - x / 2, 0.5 + y / 2)
  }

  private beginDrag(e: PointerEvent, index: number): boolean {
    const item = this.items[index]
    if (!item) return false

    this.host.partGroup.updateWorldMatrix(true, false)
    const originWorld = item.position.clone().applyMatrix4(this.host.partGroup.matrixWorld)
    const dirWorld = item.dir.clone().transformDirection(this.host.partGroup.matrixWorld).normalize()

    this.host.setPickRay(e.clientX, e.clientY)
    const startParam = lineParamForRay(originWorld, dirWorld, this.host.raycaster.ray)
    if (startParam === null) return false

    this.endDrag(false)
    this.host.claimDrag(true, true)
    this.host.setCursor('grabbing')

    const onMove = (ev: PointerEvent) => {
      if (!this.active || ev.pointerId !== this.active.pointerId) return
      this.host.setPickRay(ev.clientX, ev.clientY)
      const t = lineParamForRay(this.active.originWorld, this.active.dirWorld, this.host.raycaster.ray)
      if (t === null) return
      const delta = t - this.active.startParam
      this.active.lastDelta = delta
      this.onDrag?.(this.active.side, delta, 'move')
    }

    const onUp = (ev: PointerEvent) => {
      if (!this.active || ev.pointerId !== this.active.pointerId) return
      this.endDrag(true)
    }

    this.active = {
      side: item.side,
      originWorld,
      dirWorld,
      startParam,
      lastDelta: 0,
      pointerId: e.pointerId,
      onMove,
      onUp,
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    this.refreshVisuals()
    if (this.field) this.field.input.readOnly = true
    this.onDrag?.(item.side, 0, 'start')
    this.host.invalidate()
    return true
  }

  private endDrag(notify: boolean): void {
    const a = this.active
    if (!a) return
    this.active = null
    window.removeEventListener('pointermove', a.onMove)
    window.removeEventListener('pointerup', a.onUp)
    window.removeEventListener('pointercancel', a.onUp)
    this.host.claimDrag(false)
    this.host.setCursor(this.hoveredIndex !== null ? 'grab' : '')
    if (this.field) this.field.input.readOnly = false
    this.refreshVisuals()
    if (notify) this.onDrag?.(a.side, a.lastDelta, 'end')
    this.host.invalidate()
  }

  layer(): SceneLayer {
    return {
      order: 10,
      covers: true,
      pointerDown: (e) => {
        if (e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false
        const idx = this.pickIndex(e.clientX, e.clientY)
        if (idx === null) return false
        return this.beginDrag(e, idx)
      },
      hover: (at, covered) => {
        if (this.active) return true
        if (covered || !at || this.items.length === 0) {
          this.setHovered(null)
          return false
        }
        const idx = this.pickIndex(at.x, at.y)
        this.setHovered(idx)
        return idx !== null
      },
      tick: (_w, h) => {
        this.viewportH = h
        this.updateScales()
      },
      dispose: () => this.dispose(),
    }
  }

  dispose(): void {
    this.endDrag(false)
    this.dropField()
    this.clearMeshes()
    this.host.partGroup.remove(this.root)
    this.host.partGroup.remove(this.fieldGroup)
    this.shaftGeo.dispose()
    this.coneGeo.dispose()
    this.hitGeo.dispose()
    this.hitMat.dispose()
  }
}
