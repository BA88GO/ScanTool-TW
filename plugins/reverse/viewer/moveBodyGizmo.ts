// SPDX-License-Identifier: AGPL-3.0-only
// Shapr3D-style composite 3D gizmo for Reverse Engineering's Move Body feature:
// - Crisp center pivot dot (white fill with thin dark border, camera-facing)
// - 3 linear translation arrows (Red X, Green Y, Blue Z) with prominent arrowheads
//   and enlarged invisible hit cylinders
// - 3 short bidirectional rotation arcs (~64 deg each) cleanly placed in separate
//   quadrants so they never cross or occlude the arrows
// - Dynamic dashed protractor ring + live floating degree readout shown ONLY
//   while holding and dragging a rotation arc; hidden immediately on release.

import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import type { Vec3 } from '../../../src/core/types'
import type { SceneLayer, SceneLayerHost } from '../../../src/viewer/sceneLayers'
import type { ViewTheme } from '../../../src/viewer/viewThemes'
import type { MoveGripSide } from '../core/preview'
import { t as translate } from '../../../src/i18n'

export interface MoveBodyGizmoSpec {
  pivot: Vec3
  translate: Vec3
  rotate: Vec3
}

export interface MoveBodyGizmoFieldSpec {
  side: MoveGripSide
  value: number
  unit: string
  text?: string
}

export type MoveBodyGizmoDragHandler = (
  side: MoveGripSide,
  delta: number,
  phase: 'start' | 'move' | 'end',
) => void

type AxisIndex = 0 | 1 | 2
type AxisKey = 'X' | 'Y' | 'Z'

const AXIS_KEYS: readonly AxisKey[] = ['X', 'Y', 'Z']
const MOVE_SIDES: readonly MoveGripSide[] = ['moveX', 'moveY', 'moveZ']
const TURN_SIDES: readonly MoveGripSide[] = ['turnX', 'turnY', 'turnZ']

const AXIS_COLORS: readonly { base: number; hover: number; hex: string }[] = [
  { base: 0xef4444, hover: 0xff6b6b, hex: '#EF4444' },
  { base: 0x22c55e, hover: 0x4ade80, hex: '#22C55E' },
  { base: 0x3b82f6, hover: 0x60a5fa, hex: '#3B82F6' },
]

const UP = new THREE.Vector3(0, 1, 0)
const RAD = Math.PI / 180

/** Visual scale of 1.0 local gizmo unit in screen pixels. */
const SCREEN_UNIT_PX = 76
const ARC_RADIUS = 0.66
/** Short arc tube spans 19..71 deg (52 deg); double arrowheads bring total visual span to ~64 deg. */
const ARC_START_RAD = 19 * RAD
const ARC_SPAN_RAD = 52 * RAD
const PROTRACTOR_RADIUS = 1.06
const MAX_SECTOR_SEGMENTS = 96
const ARROW_TIP_Y = 1.18
const FIELD_GAP_PX = 10

function isDarkTheme(theme: ViewTheme): boolean {
  const c = new THREE.Color(theme.stage)
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.45
}

/** Closest parameter t along line (origin + t * dir) to ray. */
function lineParamForRay(origin: THREE.Vector3, dir: THREE.Vector3, ray: THREE.Ray): number | null {
  const w = new THREE.Vector3().subVectors(origin, ray.origin)
  const b = dir.dot(ray.direction)
  const denom = 1 - b * b
  if (denom < 1e-6) return null
  return (b * ray.direction.dot(w) - dir.dot(w)) / denom
}

/** Build a right-handed orthonormal basis (u, v, n) for each gimbal ring axis,
 *  matching core/move.ts ringAxes: Rz * Ry * Rx order.
 *  - Z: u=+X, v=+Y, n=+Z
 *  - Y: Rz(rz) applied to u=+Z, v=+X, n=+Y
 *  - X: Rz(rz)*Ry(ry) applied to u=+Y, v=+Z, n=+X
 *  All satisfy u x v = +n and sit in three distinct non-overlapping quadrants. */
function gimbalBasis(axis: AxisIndex, rotateDeg: Vec3): { u: THREE.Vector3; v: THREE.Vector3; n: THREE.Vector3 } {
  const qZ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rotateDeg[2] * RAD)
  const qY = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotateDeg[1] * RAD)
  if (axis === 2) {
    return {
      u: new THREE.Vector3(1, 0, 0),
      v: new THREE.Vector3(0, 1, 0),
      n: new THREE.Vector3(0, 0, 1),
    }
  }
  if (axis === 1) {
    return {
      u: new THREE.Vector3(0, 0, 1).applyQuaternion(qZ).normalize(),
      v: new THREE.Vector3(1, 0, 0).applyQuaternion(qZ).normalize(),
      n: new THREE.Vector3(0, 1, 0).applyQuaternion(qZ).normalize(),
    }
  }
  const qZY = qZ.clone().multiply(qY)
  return {
    u: new THREE.Vector3(0, 1, 0).applyQuaternion(qZY).normalize(),
    v: new THREE.Vector3(0, 0, 1).applyQuaternion(qZY).normalize(),
    n: new THREE.Vector3(1, 0, 0).applyQuaternion(qZY).normalize(),
  }
}

function buildCircleGeo(radius: number, segments = 128): THREE.BufferGeometry {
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

function buildTickGeo(radius: number): THREE.BufferGeometry {
  const count = 24
  const pts = new Float32Array(count * 2 * 3)
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2
    const major = i % 6 === 0
    const inner = radius * (major ? 0.89 : 0.95)
    const outer = radius * (major ? 1.05 : 1.01)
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

interface ArrowHandle {
  side: MoveGripSide
  axis: AxisIndex
  dirLocal: THREE.Vector3
  group: THREE.Group
  material: THREE.MeshBasicMaterial
  hitMesh: THREE.Mesh
}

interface ArcHandle {
  side: MoveGripSide
  axis: AxisIndex
  group: THREE.Group
  visualGroup: THREE.Group
  material: THREE.MeshBasicMaterial
  hitMesh: THREE.Mesh
}

interface TranslateDrag {
  kind: 'translate'
  side: MoveGripSide
  axis: AxisIndex
  originWorld: THREE.Vector3
  dirWorld: THREE.Vector3
  startParam: number
  lastDelta: number
  pointerId: number
  onMove: (e: PointerEvent) => void
  onUp: (e: PointerEvent) => void
}

interface RotateDrag {
  kind: 'rotate'
  side: MoveGripSide
  axis: AxisIndex
  pivotWorld: THREE.Vector3
  uWorld: THREE.Vector3
  vWorld: THREE.Vector3
  nWorld: THREE.Vector3
  basisLocalMat: THREE.Matrix4
  plane: THREE.Plane
  edgeOn: boolean
  screenTangent: THREE.Vector2
  prevClient: { x: number; y: number }
  startAngleRad: number
  prevAngleRad: number
  accumRad: number
  startDegValue: number
  lastDeltaDeg: number
  pointerId: number
  onMove: (e: PointerEvent) => void
  onUp: (e: PointerEvent) => void
}

type ActiveDrag = TranslateDrag | RotateDrag

interface FloatingField {
  side: MoveGripSide
  label: CSS2DObject
  input: HTMLInputElement
  unit: HTMLElement
  value: number
}

export class MoveBodyGizmo {
  private host: SceneLayerHost
  private root = new THREE.Group()
  private fieldGroup = new THREE.Group()
  private spec: MoveBodyGizmoSpec | null = null
  private viewportH = 1
  private currentScale = 1
  private hoveredSide: MoveGripSide | null = null
  private active: ActiveDrag | null = null

  // Center pivot dot (billboard: dark ring + white fill)
  private pivotDotGroup = new THREE.Group()
  private pivotBorderMat: THREE.MeshBasicMaterial
  private pivotFillMat: THREE.MeshBasicMaterial

  // 3 translation arrows + 3 short rotation arcs
  private arrows: ArrowHandle[] = []
  private arcs: ArcHandle[] = []
  private hitMeshes: THREE.Mesh[] = []

  // Shared geometries & hit material
  private shaftGeo = new THREE.CylinderGeometry(0.024, 0.024, 0.78, 16)
  private arrowConeGeo = new THREE.ConeGeometry(0.082, 0.26, 24)
  private arrowHitGeo = new THREE.CylinderGeometry(0.18, 0.18, 1.16, 12)
  private arcTubeGeo = new THREE.TorusGeometry(ARC_RADIUS, 0.022, 12, 32, ARC_SPAN_RAD)
  private arcConeGeo = new THREE.ConeGeometry(0.056, 0.14, 18)
  private arcHitGeo = new THREE.TorusGeometry(ARC_RADIUS, 0.145, 10, 24, ARC_SPAN_RAD + 0.28)
  private borderCircleGeo = new THREE.CircleGeometry(0.105, 32)
  private fillCircleGeo = new THREE.CircleGeometry(0.08, 32)
  private hitMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
    depthTest: false,
  })

  // Dynamic drag-only dashed protractor & floating angle readout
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
  private angleLabel: CSS2DObject
  private angleAxisEl: HTMLSpanElement
  private angleValueEl: HTMLSpanElement

  // Optional floating numeric input for translation arrows
  private field: FloatingField | null = null

  // Reusable scratch vectors
  private readonly scratchHit = new THREE.Vector3()
  private readonly scratchRel = new THREE.Vector3()
  private readonly scratchWorldQuat = new THREE.Quaternion()
  private readonly scratchWorldPos = new THREE.Vector3()

  onDrag: MoveBodyGizmoDragHandler | null = null
  onHover: ((side: MoveGripSide | null) => void) | null = null
  onFieldCommit: ((side: MoveGripSide, text: string) => void) | null = null
  onFieldClose: (() => void) | null = null

  constructor(host: SceneLayerHost) {
    this.host = host
    this.root.name = 're-move-body-gizmo'
    this.root.visible = false
    this.fieldGroup.name = 're-move-body-gizmo-field'
    this.host.partGroup.add(this.root)
    this.host.partGroup.add(this.fieldGroup)

    const dark = isDarkTheme(host.theme())

    // 1. Center pivot dot (white interior + crisp dark outline)
    this.pivotBorderMat = new THREE.MeshBasicMaterial({
      color: dark ? 0x0f172a : 0x1f2937,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.pivotFillMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    const borderMesh = new THREE.Mesh(this.borderCircleGeo, this.pivotBorderMat)
    borderMesh.renderOrder = 960
    borderMesh.raycast = () => {}
    const fillMesh = new THREE.Mesh(this.fillCircleGeo, this.pivotFillMat)
    fillMesh.renderOrder = 961
    fillMesh.raycast = () => {}
    this.pivotDotGroup.add(borderMesh, fillMesh)
    this.root.add(this.pivotDotGroup)

    // 2. Three linear translation arrows (+X, +Y, +Z)
    const dirs: readonly THREE.Vector3[] = [
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 1),
    ]
    for (let i = 0; i < 3; i++) {
      const axis = i as AxisIndex
      const side = MOVE_SIDES[axis]
      const mat = new THREE.MeshBasicMaterial({
        color: AXIS_COLORS[axis].base,
        transparent: true,
        opacity: 1,
        depthTest: false,
        depthWrite: false,
      })
      const group = new THREE.Group()
      group.quaternion.setFromUnitVectors(UP, dirs[axis])
      group.renderOrder = 952

      const shaft = new THREE.Mesh(this.shaftGeo, mat)
      shaft.position.set(0, 0.53, 0)
      shaft.renderOrder = 952
      shaft.userData.gizmoSide = side

      const cone = new THREE.Mesh(this.arrowConeGeo, mat)
      cone.position.set(0, 1.05, 0)
      cone.renderOrder = 953
      cone.userData.gizmoSide = side

      const hitMesh = new THREE.Mesh(this.arrowHitGeo, this.hitMat)
      hitMesh.position.set(0, 0.72, 0)
      hitMesh.renderOrder = 949
      hitMesh.userData.gizmoSide = side

      group.add(shaft, cone, hitMesh)
      this.root.add(group)
      this.arrows.push({ side, axis, dirLocal: dirs[axis], group, material: mat, hitMesh })
      this.hitMeshes.push(hitMesh, shaft, cone)
    }

    // 3. Three short bidirectional rotation arcs (~64 deg, cleanly placed in separate quadrants)
    for (let i = 0; i < 3; i++) {
      const axis = i as AxisIndex
      const side = TURN_SIDES[axis]
      const mat = new THREE.MeshBasicMaterial({
        color: AXIS_COLORS[axis].base,
        transparent: true,
        opacity: 0.94,
        depthTest: false,
        depthWrite: false,
      })
      const group = new THREE.Group()
      const visualGroup = new THREE.Group()

      const tube = new THREE.Mesh(this.arcTubeGeo, mat)
      tube.rotation.z = ARC_START_RAD
      tube.renderOrder = 951
      tube.userData.gizmoSide = side

      // Start arrowhead pointing along -tangent at ARC_START_RAD
      const a0 = ARC_START_RAD - 0.015
      const startCone = new THREE.Mesh(this.arcConeGeo, mat)
      startCone.position.set(Math.cos(a0) * ARC_RADIUS, Math.sin(a0) * ARC_RADIUS, 0)
      startCone.quaternion.setFromUnitVectors(UP, new THREE.Vector3(Math.sin(a0), -Math.cos(a0), 0))
      startCone.renderOrder = 952
      startCone.userData.gizmoSide = side

      // End arrowhead pointing along +tangent at ARC_START_RAD + ARC_SPAN_RAD
      const a1 = ARC_START_RAD + ARC_SPAN_RAD + 0.015
      const endCone = new THREE.Mesh(this.arcConeGeo, mat)
      endCone.position.set(Math.cos(a1) * ARC_RADIUS, Math.sin(a1) * ARC_RADIUS, 0)
      endCone.quaternion.setFromUnitVectors(UP, new THREE.Vector3(-Math.sin(a1), Math.cos(a1), 0))
      endCone.renderOrder = 952
      endCone.userData.gizmoSide = side

      const hitMesh = new THREE.Mesh(this.arcHitGeo, this.hitMat)
      hitMesh.rotation.z = ARC_START_RAD - 0.14
      hitMesh.renderOrder = 948
      hitMesh.userData.gizmoSide = side

      visualGroup.add(tube, startCone, endCone)
      group.add(visualGroup, hitMesh)
      this.root.add(group)
      this.arcs.push({ side, axis, group, visualGroup, material: mat, hitMesh })
      this.hitMeshes.push(hitMesh, tube, startCone, endCone)
    }

    // 4. Dynamic dashed protractor & floating degree readout (hidden until dragging a rotation arc)
    const circleGeo = buildCircleGeo(PROTRACTOR_RADIUS, 128)
    this.dashedCircleMat = new THREE.LineDashedMaterial({
      color: dark ? 0xd1d5db : 0x374151,
      dashSize: 0.055,
      gapSize: 0.038,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
      depthWrite: false,
    })
    this.dashedCircle = new THREE.Line(circleGeo, this.dashedCircleMat)
    this.dashedCircle.computeLineDistances()
    this.dashedCircle.renderOrder = 945
    this.dashedCircle.raycast = () => {}

    this.tickMat = new THREE.LineBasicMaterial({
      color: dark ? 0x9ca3af : 0x4b5563,
      transparent: true,
      opacity: 0.72,
      depthTest: false,
      depthWrite: false,
    })
    this.tickLines = new THREE.LineSegments(buildTickGeo(PROTRACTOR_RADIUS), this.tickMat)
    this.tickLines.renderOrder = 945
    this.tickLines.raycast = () => {}

    this.startRayGeo = new THREE.BufferGeometry()
    this.startRayGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3))
    this.startRayMat = new THREE.LineBasicMaterial({
      color: dark ? 0x9ca3af : 0x6b7280,
      transparent: true,
      opacity: 0.65,
      depthTest: false,
      depthWrite: false,
    })
    this.startRayLine = new THREE.Line(this.startRayGeo, this.startRayMat)
    this.startRayLine.renderOrder = 946
    this.startRayLine.raycast = () => {}

    this.currRayGeo = new THREE.BufferGeometry()
    this.currRayGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3))
    this.currRayMat = new THREE.LineBasicMaterial({
      color: AXIS_COLORS[0].base,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
    })
    this.currRayLine = new THREE.Line(this.currRayGeo, this.currRayMat)
    this.currRayLine.renderOrder = 947
    this.currRayLine.raycast = () => {}

    this.sectorGeo = new THREE.BufferGeometry()
    this.sectorGeo.setAttribute('position', new THREE.BufferAttribute(this.sectorPositions, 3))
    this.sectorGeo.setDrawRange(0, 0)
    this.sectorMat = new THREE.MeshBasicMaterial({
      color: AXIS_COLORS[0].base,
      transparent: true,
      opacity: 0.2,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    })
    this.sectorMesh = new THREE.Mesh(this.sectorGeo, this.sectorMat)
    this.sectorMesh.renderOrder = 944
    this.sectorMesh.raycast = () => {}

    const pill = document.createElement('div')
    pill.className = 'move-gizmo-angle-pill'
    pill.dataset.test = 'move-gizmo-angle'
    this.angleAxisEl = document.createElement('span')
    this.angleAxisEl.className = 'move-gizmo-angle-axis'
    this.angleValueEl = document.createElement('span')
    this.angleValueEl.className = 'move-gizmo-angle-val'
    pill.append(this.angleAxisEl, this.angleValueEl)
    this.angleLabel = new CSS2DObject(pill)
    this.angleLabel.visible = false

    this.protractorGroup.add(
      this.sectorMesh,
      this.dashedCircle,
      this.tickLines,
      this.startRayLine,
      this.currRayLine,
      this.angleLabel,
    )
    this.protractorGroup.visible = false
    this.root.add(this.protractorGroup)
  }

  /** Set or hide the Move Body 3D gizmo. */
  set(spec: MoveBodyGizmoSpec | null): void {
    this.spec = spec
    if (!spec) {
      this.endDrag(false)
      this.root.visible = false
      this.protractorGroup.visible = false
      this.angleLabel.visible = false
      this.hoveredSide = null
      this.dropField()
      this.host.invalidate()
      return
    }
    this.root.visible = true
    this.root.position.set(spec.pivot[0], spec.pivot[1], spec.pivot[2])

    // Orient the 3 short rotation arcs to match the current gimbal ring axes.
    // While dragging a rotation arc, keep that arc's plane steady until release.
    const basisMat = new THREE.Matrix4()
    for (const arc of this.arcs) {
      if (this.active?.kind === 'rotate' && this.active.axis === arc.axis) {
        arc.group.quaternion.setFromRotationMatrix(this.active.basisLocalMat)
      } else {
        const b = gimbalBasis(arc.axis, spec.rotate)
        basisMat.makeBasis(b.u, b.v, b.n)
        arc.group.quaternion.setFromRotationMatrix(basisMat)
      }
    }

    this.updateScales()
    this.refreshVisuals()
    this.host.invalidate()
  }

  /** Show or update the floating numeric input box next to a translation arrow.
   *  Rotation arcs strictly use the drag-only protractor readout and never leave
   *  a persistent floating box on screen after release. */
  setField(field: MoveBodyGizmoFieldSpec | null): void {
    if (!field || !this.spec || !field.side.startsWith('move')) {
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
      input.title = translate('rev.moveGizmo.fieldTitle')
      const unit = document.createElement('i')
      div.append(input, unit)
      wrap.append(div)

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
      this.field = { side: field.side, label, input, unit, value: Number.NaN }
    }

    const f = this.field
    f.unit.textContent = field.unit
    f.input.readOnly = this.active !== null
    const places = field.unit === 'in' ? 3 : 2
    const round = (v: number): number => Math.round(v * 10 ** places) / 10 ** places
    const shown = field.text ?? String(round(field.value))
    if (document.activeElement !== f.input && (f.value !== field.value || f.input.value !== shown)) {
      f.input.value = shown
    }
    f.value = field.value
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
    if (!f || !this.spec) return
    const arrow = this.arrows.find((a) => a.side === f.side)
    if (!arrow) {
      f.label.visible = false
      return
    }
    f.label.visible = true
    const worldPerPx = this.worldPerPixelAtPivot()
    const offset = this.currentScale * ARROW_TIP_Y + FIELD_GAP_PX * worldPerPx
    f.label.position
      .set(this.spec.pivot[0], this.spec.pivot[1], this.spec.pivot[2])
      .addScaledVector(arrow.dirLocal, offset)
    const cam = this.host.camera()
    this.host.partGroup.updateWorldMatrix(true, false)
    const onScreen = arrow.dirLocal
      .clone()
      .transformDirection(this.host.partGroup.matrixWorld)
      .applyQuaternion(cam.quaternion.clone().invert())
    const m = Math.max(Math.abs(onScreen.x), Math.abs(onScreen.y))
    const [x, y] = m < 0.2 ? [1, 0] : [onScreen.x / m, onScreen.y / m]
    f.label.center.set(0.5 - x / 2, 0.5 + y / 2)
  }

  private worldPerPixelAtPivot(): number {
    const cam = this.host.camera()
    const h = Math.max(1, this.viewportH)
    this.root.getWorldPosition(this.scratchWorldPos)
    if (cam instanceof THREE.OrthographicCamera) {
      return (cam.top - cam.bottom) / cam.zoom / h
    }
    if (cam instanceof THREE.PerspectiveCamera) {
      const dist = Math.max(1e-3, cam.position.distanceTo(this.scratchWorldPos))
      return (2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov) * 0.5)) / h
    }
    return this.host.worldPerPixel()
  }

  private updateScales(): void {
    if (!this.spec) return
    const worldPerPx = this.worldPerPixelAtPivot()
    this.currentScale = Math.max(1e-4, worldPerPx * SCREEN_UNIT_PX)
    this.root.scale.setScalar(this.currentScale)

    // Keep the center pivot dot crisp and camera-facing
    const cam = this.host.camera()
    this.host.partGroup.getWorldQuaternion(this.scratchWorldQuat)
    this.pivotDotGroup.quaternion.copy(this.scratchWorldQuat).invert().multiply(cam.quaternion)

    this.placeField()
  }

  private applyTheme(theme: ViewTheme): void {
    const dark = isDarkTheme(theme)
    this.pivotBorderMat.color.setHex(dark ? 0x0f172a : 0x1f2937)
    this.dashedCircleMat.color.setHex(dark ? 0xd1d5db : 0x374151)
    this.tickMat.color.setHex(dark ? 0x9ca3af : 0x4b5563)
    this.startRayMat.color.setHex(dark ? 0x9ca3af : 0x6b7280)
    this.host.invalidate()
  }

  private refreshVisuals(): void {
    const activeSide = this.active?.side ?? null
    for (const a of this.arrows) {
      const lit = activeSide ? activeSide === a.side : this.hoveredSide === a.side
      const dimmed = activeSide !== null && activeSide !== a.side
      a.material.color.setHex(lit ? AXIS_COLORS[a.axis].hover : AXIS_COLORS[a.axis].base)
      a.material.opacity = dimmed ? 0.24 : 1
      const s = lit ? 1.12 : 1
      a.group.scale.set(s, lit ? 1.05 : 1, s)
    }
    for (const arc of this.arcs) {
      const lit = activeSide ? activeSide === arc.side : this.hoveredSide === arc.side
      const dimmed = activeSide !== null && activeSide !== arc.side
      arc.material.color.setHex(lit ? AXIS_COLORS[arc.axis].hover : AXIS_COLORS[arc.axis].base)
      arc.material.opacity = dimmed ? 0.2 : lit ? 1 : 0.92
      arc.visualGroup.scale.setScalar(lit ? 1.06 : 1)
    }
  }

  private pickSide(clientX: number, clientY: number): MoveGripSide | null {
    if (!this.spec || !this.root.visible) return null
    this.host.setPickRay(clientX, clientY)
    const hits = this.host.raycaster.intersectObjects(this.hitMeshes, false)
    for (const hit of hits) {
      const side = hit.object.userData.gizmoSide as MoveGripSide | undefined
      if (side) return side
    }
    return null
  }

  private setHovered(side: MoveGripSide | null): void {
    if (this.hoveredSide === side) return
    this.hoveredSide = side
    this.refreshVisuals()
    this.host.setCursor(this.active ? 'grabbing' : side !== null ? 'grab' : '')
    // Only request floating numeric field on hover for translation arrows;
    // rotation arcs stay completely uncluttered until held & dragged.
    this.onHover?.(side && side.startsWith('move') ? side : null)
    this.host.invalidate()
  }

  private updateProtractorVisual(drag: RotateDrag): void {
    const startRad = drag.startAngleRad
    const deltaRad = drag.accumRad
    const currRad = startRad + deltaRad

    // Start ray
    const sp = this.startRayGeo.getAttribute('position') as THREE.BufferAttribute
    sp.setXYZ(0, 0, 0, 0)
    sp.setXYZ(1, Math.cos(startRad) * PROTRACTOR_RADIUS, Math.sin(startRad) * PROTRACTOR_RADIUS, 0)
    sp.needsUpdate = true

    // Current ray
    const cp = this.currRayGeo.getAttribute('position') as THREE.BufferAttribute
    cp.setXYZ(0, 0, 0, 0)
    cp.setXYZ(1, Math.cos(currRad) * PROTRACTOR_RADIUS, Math.sin(currRad) * PROTRACTOR_RADIUS, 0)
    cp.needsUpdate = true

    // Swept sector fan (clamped visually to one full turn)
    const clamped = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, deltaRad))
    const segs = Math.min(MAX_SECTOR_SEGMENTS, Math.max(0, Math.ceil((Math.abs(clamped) / (Math.PI * 2)) * MAX_SECTOR_SEGMENTS)))
    const pos = this.sectorPositions
    for (let i = 0; i < segs; i++) {
      const a0 = startRad + (clamped * i) / segs
      const a1 = startRad + (clamped * (i + 1)) / segs
      const base = i * 9
      pos[base] = 0
      pos[base + 1] = 0
      pos[base + 2] = 0
      pos[base + 3] = Math.cos(a0) * PROTRACTOR_RADIUS
      pos[base + 4] = Math.sin(a0) * PROTRACTOR_RADIUS
      pos[base + 5] = 0
      pos[base + 6] = Math.cos(a1) * PROTRACTOR_RADIUS
      pos[base + 7] = Math.sin(a1) * PROTRACTOR_RADIUS
      pos[base + 8] = 0
    }
    ;(this.sectorGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
    this.sectorGeo.setDrawRange(0, segs * 3)

    // Floating angle readout positioned cleanly outside the protractor at current drag angle
    const labelR = PROTRACTOR_RADIUS + 0.24
    this.angleLabel.position.set(Math.cos(currRad) * labelR, Math.sin(currRad) * labelR, 0)
    const liveAngle = Math.round(drag.startDegValue + drag.lastDeltaDeg)
    this.angleAxisEl.textContent = AXIS_KEYS[drag.axis]
    this.angleAxisEl.style.color = AXIS_COLORS[drag.axis].hex
    this.angleValueEl.textContent = `${liveAngle}°`
    this.angleLabel.visible = true
  }

  private beginDrag(e: PointerEvent, side: MoveGripSide): boolean {
    if (!this.spec) return false
    this.host.partGroup.updateWorldMatrix(true, false)
    const pivotWorld = new THREE.Vector3(this.spec.pivot[0], this.spec.pivot[1], this.spec.pivot[2]).applyMatrix4(
      this.host.partGroup.matrixWorld,
    )

    if (side.startsWith('move')) {
      const axis = (side === 'moveX' ? 0 : side === 'moveY' ? 1 : 2) as AxisIndex
      const arrow = this.arrows[axis]
      const dirWorld = arrow.dirLocal.clone().transformDirection(this.host.partGroup.matrixWorld).normalize()
      this.host.setPickRay(e.clientX, e.clientY)
      const startParam = lineParamForRay(pivotWorld, dirWorld, this.host.raycaster.ray)
      if (startParam === null) return false

      this.endDrag(false)
      this.host.claimDrag(true, true)
      this.host.setCursor('grabbing')

      const onMove = (ev: PointerEvent) => {
        if (!this.active || this.active.kind !== 'translate' || ev.pointerId !== this.active.pointerId) return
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
        kind: 'translate',
        side,
        axis,
        originWorld: pivotWorld,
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
      this.onDrag?.(side, 0, 'start')
      this.host.invalidate()
      return true
    }

    // Rotation arc drag: reveal dynamic dashed protractor + live floating degree box
    const axis = (side === 'turnX' ? 0 : side === 'turnY' ? 1 : 2) as AxisIndex
    const basisLocal = gimbalBasis(axis, this.spec.rotate)
    const basisLocalMat = new THREE.Matrix4().makeBasis(basisLocal.u, basisLocal.v, basisLocal.n)
    const uWorld = basisLocal.u.clone().transformDirection(this.host.partGroup.matrixWorld).normalize()
    const vWorld = basisLocal.v.clone().transformDirection(this.host.partGroup.matrixWorld).normalize()
    const nWorld = basisLocal.n.clone().transformDirection(this.host.partGroup.matrixWorld).normalize()
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(nWorld, pivotWorld)

    this.host.setPickRay(e.clientX, e.clientY)
    const edgeOn = Math.abs(this.host.raycaster.ray.direction.dot(nWorld)) < 0.14
    let startAngleRad = ARC_START_RAD + ARC_SPAN_RAD * 0.5
    if (!edgeOn && this.host.raycaster.ray.intersectPlane(plane, this.scratchHit)) {
      this.scratchRel.subVectors(this.scratchHit, pivotWorld)
      startAngleRad = Math.atan2(this.scratchRel.dot(vWorld), this.scratchRel.dot(uWorld))
    }

    // Fallback screen tangent for near edge-on viewing angles
    const cam = this.host.camera()
    const tangent3 = nWorld.clone().cross(new THREE.Vector3().subVectors(cam.position, pivotWorld)).normalize()
    const p0 = pivotWorld.clone().project(cam)
    const p1 = pivotWorld.clone().addScaledVector(tangent3, this.currentScale).project(cam)
    const screenTangent = new THREE.Vector2(p1.x - p0.x, -(p1.y - p0.y))
    if (screenTangent.lengthSq() < 1e-6) screenTangent.set(1, 0)
    else screenTangent.normalize()

    this.endDrag(false)
    this.dropField()
    this.host.claimDrag(true, true)
    this.host.setCursor('grabbing')

    const onMove = (ev: PointerEvent) => {
      if (!this.active || this.active.kind !== 'rotate' || ev.pointerId !== this.active.pointerId) return
      const d = this.active
      let stepRad = 0
      if (d.edgeOn) {
        const dx = ev.clientX - d.prevClient.x
        const dy = ev.clientY - d.prevClient.y
        stepRad = (dx * d.screenTangent.x + dy * d.screenTangent.y) * 0.012
      } else {
        this.host.setPickRay(ev.clientX, ev.clientY)
        if (this.host.raycaster.ray.intersectPlane(d.plane, this.scratchHit)) {
          this.scratchRel.subVectors(this.scratchHit, d.pivotWorld)
          const curr = Math.atan2(this.scratchRel.dot(d.vWorld), this.scratchRel.dot(d.uWorld))
          stepRad = curr - d.prevAngleRad
          if (stepRad > Math.PI) stepRad -= Math.PI * 2
          else if (stepRad < -Math.PI) stepRad += Math.PI * 2
          d.prevAngleRad = curr
        }
      }
      d.prevClient = { x: ev.clientX, y: ev.clientY }
      d.accumRad += stepRad
      d.lastDeltaDeg = THREE.MathUtils.radToDeg(d.accumRad)
      this.updateProtractorVisual(d)
      this.onDrag?.(d.side, d.lastDeltaDeg, 'move')
      this.host.invalidate()
    }
    const onUp = (ev: PointerEvent) => {
      if (!this.active || ev.pointerId !== this.active.pointerId) return
      this.endDrag(true)
    }

    const drag: RotateDrag = {
      kind: 'rotate',
      side,
      axis,
      pivotWorld,
      uWorld,
      vWorld,
      nWorld,
      basisLocalMat,
      plane,
      edgeOn,
      screenTangent,
      prevClient: { x: e.clientX, y: e.clientY },
      startAngleRad,
      prevAngleRad: startAngleRad,
      accumRad: 0,
      startDegValue: this.spec.rotate[axis],
      lastDeltaDeg: 0,
      pointerId: e.pointerId,
      onMove,
      onUp,
    }
    this.active = drag

    // Show the dynamic dashed protractor in the active rotation plane
    this.protractorGroup.quaternion.setFromRotationMatrix(basisLocalMat)
    this.currRayMat.color.setHex(AXIS_COLORS[axis].base)
    this.sectorMat.color.setHex(AXIS_COLORS[axis].base)
    this.protractorGroup.visible = true
    this.updateProtractorVisual(drag)

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    this.refreshVisuals()
    this.onDrag?.(side, 0, 'start')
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
    this.host.setCursor(this.hoveredSide !== null ? 'grab' : '')

    // Immediately hide protractor & floating degree box on release
    this.protractorGroup.visible = false
    this.angleLabel.visible = false

    if (this.field) this.field.input.readOnly = false
    this.refreshVisuals()
    if (notify) {
      const delta = a.kind === 'translate' ? a.lastDelta : a.lastDeltaDeg
      this.onDrag?.(a.side, delta, 'end')
      if (a.kind === 'rotate') {
        this.onFieldClose?.()
      }
    }
    this.host.invalidate()
  }

  layer(): SceneLayer {
    return {
      order: 9,
      covers: true,
      pointerDown: (e) => {
        if (e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false
        const side = this.pickSide(e.clientX, e.clientY)
        if (!side) return false
        return this.beginDrag(e, side)
      },
      hover: (at, covered) => {
        if (this.active) return true
        if (covered || !at || !this.spec) {
          this.setHovered(null)
          return false
        }
        const side = this.pickSide(at.x, at.y)
        this.setHovered(side)
        return side !== null
      },
      tick: (_w, h) => {
        this.viewportH = h
        if (this.spec) this.updateScales()
      },
      themeChanged: (theme) => this.applyTheme(theme),
      dispose: () => this.dispose(),
    }
  }

  dispose(): void {
    this.endDrag(false)
    this.dropField()
    this.angleLabel.element.remove()
    this.host.partGroup.remove(this.root)
    this.host.partGroup.remove(this.fieldGroup)
    for (const a of this.arrows) a.material.dispose()
    for (const arc of this.arcs) arc.material.dispose()
    this.pivotBorderMat.dispose()
    this.pivotFillMat.dispose()
    this.shaftGeo.dispose()
    this.arrowConeGeo.dispose()
    this.arrowHitGeo.dispose()
    this.arcTubeGeo.dispose()
    this.arcConeGeo.dispose()
    this.arcHitGeo.dispose()
    this.borderCircleGeo.dispose()
    this.fillCircleGeo.dispose()
    this.hitMat.dispose()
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
  }
}
