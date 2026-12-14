// SPDX-License-Identifier: AGPL-3.0-only
// Independent 3D SceneLayer for Quick Measure tools in Precision Measure:
// 1. 2-point distance (caliper) with total length + ΔX / ΔY / ΔZ breakdown
// 2. 3-point angle (A -> B -> C) with segments, vertex arc, and degree readout
// 3. Continuous perimeter polyline with per-segment midpoints and total length
// 4. Point-to-plane distance with local plane fitting & translucent patch
// 5. Plane-to-plane angle with dual local plane patches & supplementary angle

import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { rigidApplyToPoints, rigidRotateVectors, type Rigid } from '../core/deviation/rigid'
import type { DisplayUnits } from '../core/units'
import { boundLength } from '../app/useUnits'
import {
  peekNextQuickColor,
  useQuickMeasure,
  type QuickAngleItem,
  type QuickDistanceItem,
  type QuickMeasureItem,
  type QuickMeasureMode,
  type QuickPerimeterItem,
  type QuickPlaneAngleItem,
  type QuickPlaneData,
  type QuickPointToPlaneItem,
  type QuickVec3,
} from '../state/quickMeasureStore'
import { fitLocalPlaneFromHit } from './quickMeasureGeometry'
import type { SceneManager } from './SceneManager'
import type { SceneLayer, SceneLayerHost } from './sceneLayers'
import type { ViewTheme } from './viewThemes'
import { t, useI18n } from '../i18n'

const CURSOR_LIGHT = 0x1e6bff
const CURSOR_DARK = 0x38bdf8

const UNIT_Z = new THREE.Vector3(0, 0, 1)

type TrackedMatKind = 'line' | 'marker' | 'patch' | 'border'

interface TrackedMat {
  mat: THREE.Material
  baseOpacity: number
  kind: TrackedMatKind
}

interface ItemVisualRecord {
  group: THREE.Group
  materials: TrackedMat[]
  labelEls: HTMLElement[]
}

function hexToNumber(hex: string): number {
  return parseInt(hex.replace('#', ''), 16)
}

function isDarkTheme(theme: ViewTheme): boolean {
  const c = new THREE.Color(theme.stage)
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.45
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function dist3(a: QuickVec3, b: QuickVec3): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

function mid3(a: QuickVec3, b: QuickVec3): QuickVec3 {
  return [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5]
}

interface QuickLabelOptions {
  kindClass: string
  accentHex: string
  primary: string
  sub?: string
  compact?: boolean
  onHoverEnter?: () => void
  onHoverLeave?: () => void
  onDelete?: () => void
}

function makeQuickLabel(opts: QuickLabelOptions): CSS2DObject {
  const { kindClass, accentHex, primary, sub, compact = false, onHoverEnter, onHoverLeave, onDelete } = opts
  const div = document.createElement('div')
  const draggable = !kindClass.includes('qm-preview')
  div.className = [
    'viewport-label',
    'quick-measure-label',
    kindClass,
    compact ? 'qm-compact' : '',
    draggable ? 'draggable-label' : '',
  ]
    .filter(Boolean)
    .join(' ')
  div.style.setProperty('--qm-accent', accentHex)

  const body = document.createElement('div')
  body.className = 'qm-body'

  const val = document.createElement('div')
  val.className = 'label-value qm-value'
  val.textContent = primary
  body.appendChild(val)

  if (sub) {
    const note = document.createElement('div')
    note.className = 'label-note qm-sub'
    note.textContent = sub
    body.appendChild(note)
  }

  div.appendChild(body)

  if (onDelete) {
    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'qm-del'
    const delLabel = t('ui.quickMeasure.delete')
    delBtn.title = delLabel
    delBtn.setAttribute('aria-label', delLabel)
    delBtn.textContent = '×'
    const stopOnly = (e: Event) => {
      e.stopPropagation()
    }
    delBtn.addEventListener('pointerdown', stopOnly)
    delBtn.addEventListener('mousedown', stopOnly)
    delBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      onDelete()
    })
    div.appendChild(delBtn)
  }

  if (onHoverEnter) {
    div.addEventListener('mouseenter', onHoverEnter)
  }
  if (onHoverLeave) {
    div.addEventListener('mouseleave', onHoverLeave)
  }

  return new CSS2DObject(div)
}

function disposeGroupContents(group: THREE.Group): void {
  const toRemove = [...group.children]
  for (const child of toRemove) {
    child.traverse((obj) => {
      if (obj instanceof CSS2DObject) {
        obj.element.remove()
      }
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
        if (obj.userData.ownGeo && obj.geometry) {
          obj.geometry.dispose()
        }
        if (obj.userData.ownMat && obj.material) {
          if (Array.isArray(obj.material)) {
            for (const m of obj.material) m.dispose()
          } else {
            obj.material.dispose()
          }
        }
      }
    })
    group.remove(child)
  }
}

export class QuickMeasureLayer implements SceneLayer {
  readonly order = 12
  readonly covers = true

  private readonly scene: SceneManager
  private readonly host: SceneLayerHost
  private units: DisplayUnits
  private visibleInWorkspace = false
  private dark: boolean

  private readonly rootGroup = new THREE.Group()
  private readonly itemsGroup = new THREE.Group()
  private readonly draftGroup = new THREE.Group()
  private readonly markerSphereGeo = new THREE.SphereGeometry(1, 14, 12)
  private readonly cursorMesh: THREE.Mesh
  private readonly cursorMat: THREE.MeshBasicMaterial

  private hoverPoint: QuickVec3 | null = null
  private hoverPlane: QuickPlaneData | null = null
  private hoveredItemId: number | null = null
  private readonly itemRecords = new Map<number, ItemVisualRecord>()
  private activeRecord: ItemVisualRecord | null = null
  private lastMarkerScale = -1
  private lastClickTime = 0
  private lastClickX = 0
  private lastClickY = 0
  private readonly onDblClick: (e: MouseEvent) => void
  private readonly unsubI18n: () => void

  constructor(scene: SceneManager, host: SceneLayerHost, units: DisplayUnits) {
    this.scene = scene
    this.host = host
    this.units = units
    this.dark = isDarkTheme(host.theme())

    this.rootGroup.name = 'quick-measure-root'
    this.rootGroup.visible = false
    this.rootGroup.add(this.itemsGroup, this.draftGroup)

    this.cursorMat = new THREE.MeshBasicMaterial({
      color: this.dark ? CURSOR_DARK : CURSOR_LIGHT,
      depthTest: false,
      transparent: true,
      opacity: 0.92,
    })
    this.cursorMesh = new THREE.Mesh(this.markerSphereGeo, this.cursorMat)
    this.cursorMesh.renderOrder = 25
    this.cursorMesh.visible = false
    this.rootGroup.add(this.cursorMesh)

    this.host.partGroup.add(this.rootGroup)

    this.onDblClick = (e: MouseEvent) => {
      if (!this.visibleInWorkspace) return
      const st = useQuickMeasure.getState()
      if (st.mode === 'perimeter' && st.draftPoints.length >= 2) {
        e.preventDefault()
        e.stopPropagation()
        st.finishPerimeter()
      }
    }
    this.host.canvas.addEventListener('dblclick', this.onDblClick)
    this.unsubI18n = useI18n.subscribe((state, prev) => {
      if (state.lang !== prev.lang) this.rebuildAll()
    })
  }

  setWorkspaceVisible(visible: boolean): void {
    if (this.visibleInWorkspace === visible) return
    this.visibleInWorkspace = visible
    this.rootGroup.visible = visible
    if (!visible) {
      this.hoverPoint = null
      this.hoverPlane = null
      this.hoveredItemId = null
      this.applyHoverState(false)
      this.cursorMesh.visible = false
      this.host.setCursor('')
      this.rebuildDraft()
    }
    this.host.invalidate()
  }

  setUnits(units: DisplayUnits): void {
    if (this.units === units) return
    this.units = units
    this.rebuildAll()
  }

  syncState(): void {
    this.rebuildAll()
    const active = this.visibleInWorkspace && useQuickMeasure.getState().mode !== null
    if (!active) {
      this.hoverPoint = null
      this.hoverPlane = null
      this.cursorMesh.visible = false
      this.host.setCursor('')
    } else {
      this.host.requestHover()
    }
    this.host.invalidate()
  }

  hover = (at: { x: number; y: number } | null): boolean => {
    const st = useQuickMeasure.getState()
    const mode = st.mode
    if (!this.visibleInWorkspace || !mode) return false
    if (!at) {
      if (this.hoverPoint !== null || this.hoverPlane !== null) {
        this.hoverPoint = null
        this.hoverPlane = null
        this.cursorMesh.visible = false
        this.rebuildDraft()
        this.host.invalidate()
      }
      this.host.setCursor('')
      return false
    }
    const hit = this.host.pickScan(at.x, at.y)
    if (!hit) {
      if (this.hoverPoint !== null || this.hoverPlane !== null) {
        this.hoverPoint = null
        this.hoverPlane = null
        this.cursorMesh.visible = false
        this.rebuildDraft()
        this.host.invalidate()
      }
      this.host.setCursor('crosshair')
      return false
    }
    const p: QuickVec3 = [hit.point[0], hit.point[1], hit.point[2]]
    this.hoverPoint = p

    const needsPlaneHover =
      mode === 'planeAngle' || (mode === 'pointToPlane' && st.draftPoints.length === 1)
    if (needsPlaneHover) {
      this.hoverPlane = fitLocalPlaneFromHit(
        this.scene.scanGeometry(),
        this.scene.scanMesh(),
        hit,
        this.host.modelRadius(),
      )
      this.cursorMesh.visible = false
    } else {
      this.hoverPlane = null
      this.cursorMesh.position.set(p[0], p[1], p[2])
      this.cursorMesh.visible = true
    }

    this.updateMarkerScales(true)
    this.rebuildDraft()
    this.host.setCursor('crosshair')
    this.host.invalidate()
    return true
  }

  click = (clientX: number, clientY: number): boolean => {
    const st = useQuickMeasure.getState()
    if (!this.visibleInWorkspace || !st.mode) return false

    const now = performance.now()
    const isRapidSecondClick =
      st.mode === 'perimeter' &&
      st.draftPoints.length >= 2 &&
      now - this.lastClickTime < 360 &&
      Math.hypot(clientX - this.lastClickX, clientY - this.lastClickY) < 6

    this.lastClickTime = now
    this.lastClickX = clientX
    this.lastClickY = clientY

    if (isRapidSecondClick) {
      st.finishPerimeter()
      return true
    }

    const hit = this.host.pickScan(clientX, clientY)
    if (!hit) return true

    if (st.mode === 'pointToPlane') {
      if (st.draftPoints.length === 0) {
        st.addDraftPoint([hit.point[0], hit.point[1], hit.point[2]])
      } else {
        const plane = fitLocalPlaneFromHit(
          this.scene.scanGeometry(),
          this.scene.scanMesh(),
          hit,
          this.host.modelRadius(),
        )
        st.addDraftPlane(plane)
      }
      return true
    }

    if (st.mode === 'planeAngle') {
      const plane = fitLocalPlaneFromHit(
        this.scene.scanGeometry(),
        this.scene.scanMesh(),
        hit,
        this.host.modelRadius(),
      )
      st.addDraftPlane(plane)
      return true
    }

    st.addDraftPoint([hit.point[0], hit.point[1], hit.point[2]])
    return true
  }

  tick = (): void => {
    if (!this.visibleInWorkspace) return
    this.updateMarkerScales(false)
  }

  themeChanged = (theme: ViewTheme): void => {
    const nextDark = isDarkTheme(theme)
    if (nextDark === this.dark) return
    this.dark = nextDark
    this.cursorMat.color.setHex(this.dark ? CURSOR_DARK : CURSOR_LIGHT)
    this.rebuildAll()
  }

  partMoved = (transform: Rigid): void => {
    useQuickMeasure.getState().transformAll(
      (p) => {
        const buf = new Float32Array(p)
        rigidApplyToPoints(transform, buf)
        return [buf[0], buf[1], buf[2]]
      },
      (n) => {
        const buf = new Float32Array(n)
        rigidRotateVectors(transform, buf)
        const len = Math.hypot(buf[0], buf[1], buf[2]) || 1
        return [buf[0] / len, buf[1] / len, buf[2] / len]
      },
    )
    this.hoverPoint = null
    this.hoverPlane = null
    this.cursorMesh.visible = false
    this.rebuildAll()
  }

  scanReplaced = (): void => {
    useQuickMeasure.getState().clearAll()
    this.hoverPoint = null
    this.hoverPlane = null
    this.cursorMesh.visible = false
    this.rebuildAll()
  }

  dispose = (): void => {
    this.unsubI18n()
    this.host.canvas.removeEventListener('dblclick', this.onDblClick)
    this.host.setCursor('')
    disposeGroupContents(this.itemsGroup)
    disposeGroupContents(this.draftGroup)
    this.host.partGroup.remove(this.rootGroup)
    this.markerSphereGeo.dispose()
    this.cursorMat.dispose()
  }

  // ---- Geometry & Label Builders -------------------------------------------

  private updateMarkerScales(force: boolean): void {
    const wpp = Math.max(this.host.worldPerPixel(), 1e-5)
    const r = wpp * 4.2
    if (!force && this.lastMarkerScale > 0 && Math.abs(r - this.lastMarkerScale) / this.lastMarkerScale < 0.04) {
      return
    }
    this.lastMarkerScale = r
    this.cursorMesh.scale.setScalar(r * 1.1)
    const scaleMarkers = (group: THREE.Group) => {
      group.traverse((obj) => {
        if (obj.userData.isQuickMarker) {
          obj.scale.setScalar(r)
        }
      })
    }
    scaleMarkers(this.itemsGroup)
    scaleMarkers(this.draftGroup)
  }

  private rebuildAll(): void {
    this.rebuildItems()
    this.rebuildDraft()
    this.updateMarkerScales(true)
    this.host.invalidate()
  }

  private setHoveredItem(id: number | null): void {
    if (this.hoveredItemId === id) return
    this.hoveredItemId = id
    this.applyHoverState(true)
  }

  private applyHoverState(invalidate: boolean): void {
    const hovered = this.hoveredItemId
    for (const [id, rec] of this.itemRecords) {
      const isHovered = hovered !== null && id === hovered
      const isDimmed = hovered !== null && id !== hovered
      for (const m of rec.materials) {
        if (isHovered) {
          m.mat.opacity =
            m.kind === 'patch' ? Math.min(0.65, m.baseOpacity + 0.25) : 1.0
        } else if (isDimmed) {
          m.mat.opacity = m.baseOpacity * 0.25
        } else {
          m.mat.opacity = m.baseOpacity
        }
      }
      for (const el of rec.labelEls) {
        el.classList.toggle('qm-hovered', isHovered)
        el.classList.toggle('qm-dimmed', isDimmed)
      }
    }
    if (invalidate) {
      this.host.invalidate()
    }
  }

  private trackMaterial(mat: THREE.Material, baseOpacity: number, kind: TrackedMatKind): void {
    if (this.activeRecord) {
      this.activeRecord.materials.push({ mat, baseOpacity, kind })
    }
  }

  private createLabel(
    kindClass: string,
    accentHex: string,
    primary: string,
    sub: string | undefined,
    compact: boolean,
    itemId?: number,
    deletable = false,
  ): CSS2DObject {
    const label = makeQuickLabel({
      kindClass,
      accentHex,
      primary,
      sub,
      compact,
      onHoverEnter: itemId !== undefined ? () => this.setHoveredItem(itemId) : undefined,
      onHoverLeave:
        itemId !== undefined
          ? () => {
              if (this.hoveredItemId === itemId) this.setHoveredItem(null)
            }
          : undefined,
      onDelete:
        deletable && itemId !== undefined
          ? () => {
              if (this.hoveredItemId === itemId) this.hoveredItemId = null
              useQuickMeasure.getState().removeItem(itemId)
            }
          : undefined,
    })
    if (this.activeRecord) {
      this.activeRecord.labelEls.push(label.element)
    }
    return label
  }

  private rebuildItems(): void {
    disposeGroupContents(this.itemsGroup)
    this.itemRecords.clear()
    const { items } = useQuickMeasure.getState()
    for (const item of items) {
      const group = new THREE.Group()
      const rec: ItemVisualRecord = { group, materials: [], labelEls: [] }
      this.activeRecord = rec
      this.renderItem(group, item)
      this.activeRecord = null
      this.itemsGroup.add(group)
      this.itemRecords.set(item.id, rec)
    }
    if (this.hoveredItemId !== null && !this.itemRecords.has(this.hoveredItemId)) {
      this.hoveredItemId = null
    }
    if (this.hoveredItemId !== null) {
      this.applyHoverState(false)
    }
  }

  private rebuildDraft(): void {
    disposeGroupContents(this.draftGroup)
    this.activeRecord = null
    const { mode, draftPoints, draftPlanes } = useQuickMeasure.getState()
    if (!this.visibleInWorkspace || !mode) return

    const hex = peekNextQuickColor()
    const color = hexToNumber(hex)

    if (mode === 'distance') {
      if (draftPoints.length === 0) return
      const p1 = draftPoints[0]
      this.addMarker(this.draftGroup, p1, color)
      if (this.hoverPoint && dist3(p1, this.hoverPoint) > 1e-4) {
        this.renderDistanceGeometry(this.draftGroup, p1, this.hoverPoint, color, hex, true)
      }
      return
    }

    if (mode === 'angle') {
      if (draftPoints.length === 0) return
      const a = draftPoints[0]
      this.addMarker(this.draftGroup, a, color)
      if (draftPoints.length === 1) {
        if (this.hoverPoint && dist3(a, this.hoverPoint) > 1e-4) {
          this.addLine(this.draftGroup, [a, this.hoverPoint], color, 0.72)
        }
      } else {
        const b = draftPoints[1]
        this.addMarker(this.draftGroup, b, color)
        this.addLine(this.draftGroup, [a, b], color, 0.96)
        if (this.hoverPoint && dist3(b, this.hoverPoint) > 1e-4) {
          this.renderAngleGeometry(this.draftGroup, a, b, this.hoverPoint, color, hex, true)
        }
      }
      return
    }

    if (mode === 'pointToPlane') {
      if (draftPoints.length === 0) return
      const p1 = draftPoints[0]
      this.addMarker(this.draftGroup, p1, color)
      if (this.hoverPlane) {
        this.renderPointToPlaneGeometry(
          this.draftGroup,
          p1,
          this.hoverPlane,
          color,
          hex,
          true,
        )
      }
      return
    }

    if (mode === 'planeAngle') {
      if (draftPlanes.length === 0) {
        if (this.hoverPlane) {
          this.addPlanePatch(this.draftGroup, this.hoverPlane, color, 0.28)
        }
        return
      }
      const pl1 = draftPlanes[0]
      this.addPlanePatch(this.draftGroup, pl1, color, 0.36)
      if (this.hoverPlane) {
        this.renderPlaneAngleGeometry(
          this.draftGroup,
          pl1,
          this.hoverPlane,
          color,
          hex,
          true,
        )
      }
      return
    }

    // perimeter draft
    if (draftPoints.length === 0) return
    this.renderPerimeterGeometry(this.draftGroup, draftPoints, color, hex, false)
    if (this.hoverPoint) {
      const last = draftPoints[draftPoints.length - 1]
      if (dist3(last, this.hoverPoint) > 1e-4) {
        this.addLine(this.draftGroup, [last, this.hoverPoint], color, 0.65)
      }
    }
  }

  private renderItem(target: THREE.Group, item: QuickMeasureItem): void {
    const hex = item.color
    const color = hexToNumber(hex)
    if (item.kind === 'distance') {
      this.renderDistanceItem(target, item, color, hex)
    } else if (item.kind === 'angle') {
      this.renderAngleItem(target, item, color, hex)
    } else if (item.kind === 'perimeter') {
      this.renderPerimeterItem(target, item, color, hex)
    } else if (item.kind === 'pointToPlane') {
      this.renderPointToPlaneItem(target, item, color, hex)
    } else {
      this.renderPlaneAngleItem(target, item, color, hex)
    }
  }

  private renderDistanceItem(
    target: THREE.Group,
    item: QuickDistanceItem,
    color: number,
    hex: string,
  ): void {
    this.renderDistanceGeometry(target, item.p1, item.p2, color, hex, false, item.id)
  }

  private renderDistanceGeometry(
    target: THREE.Group,
    p1: QuickVec3,
    p2: QuickVec3,
    color: number,
    hex: string,
    preview: boolean,
    itemId?: number,
  ): void {
    this.addMarker(target, p1, color)
    this.addMarker(target, p2, color)
    this.addLine(target, [p1, p2], color, preview ? 0.72 : 0.98)

    const len = boundLength(this.units)
    const d = dist3(p1, p2)
    const dec = len.decimals(2)
    const dx = len.toDisplay(Math.abs(p2[0] - p1[0])).toFixed(dec)
    const dy = len.toDisplay(Math.abs(p2[1] - p1[1])).toFixed(dec)
    const dz = len.toDisplay(Math.abs(p2[2] - p1[2])).toFixed(dec)

    const primary = len.fmt(d, 2)
    const sub = `ΔX ${dx}  ΔY ${dy}  ΔZ ${dz}`
    const label = this.createLabel(
      preview ? 'qm-distance qm-preview' : 'qm-distance',
      hex,
      primary,
      sub,
      false,
      itemId,
      !preview,
    )
    const m = mid3(p1, p2)
    label.position.set(m[0], m[1], m[2])
    target.add(label)
  }

  private renderAngleItem(
    target: THREE.Group,
    item: QuickAngleItem,
    color: number,
    hex: string,
  ): void {
    this.renderAngleGeometry(target, item.a, item.b, item.c, color, hex, false, item.id)
  }

  private renderAngleGeometry(
    target: THREE.Group,
    a: QuickVec3,
    b: QuickVec3,
    c: QuickVec3,
    color: number,
    hex: string,
    preview: boolean,
    itemId?: number,
  ): void {
    this.addMarker(target, a, color)
    this.addMarker(target, b, color)
    this.addMarker(target, c, color)
    this.addLine(target, [a, b, c], color, preview ? 0.72 : 0.98)

    const va = new THREE.Vector3(a[0] - b[0], a[1] - b[1], a[2] - b[2])
    const vc = new THREE.Vector3(c[0] - b[0], c[1] - b[1], c[2] - b[2])
    const lenA = va.length()
    const lenC = vc.length()
    if (lenA < 1e-6 || lenC < 1e-6) return

    const ua = va.clone().divideScalar(lenA)
    const uc = vc.clone().divideScalar(lenC)
    const dot = clamp(ua.dot(uc), -1, 1)
    const rad = Math.acos(dot)
    const deg = THREE.MathUtils.radToDeg(rad)

    const arcR = clamp(Math.min(lenA, lenC) * 0.3, Math.min(lenA, lenC) * 0.15, Math.min(lenA, lenC) * 0.45)

    // Construct orthonormal basis (ua, w) in the plane spanned by BA and BC
    const w = uc.clone().addScaledVector(ua, -dot)
    const wLen = w.length()
    const bv = new THREE.Vector3(b[0], b[1], b[2])

    let labelPos = bv.clone()
    if (wLen > 1e-5 && rad > 1e-4) {
      w.divideScalar(wLen)
      const segs = Math.max(12, Math.round((deg / 180) * 36))
      const arcPts: QuickVec3[] = []
      for (let i = 0; i <= segs; i++) {
        const t = (i / segs) * rad
        const pt = bv
          .clone()
          .addScaledVector(ua, Math.cos(t) * arcR)
          .addScaledVector(w, Math.sin(t) * arcR)
        arcPts.push([pt.x, pt.y, pt.z])
      }
      this.addLine(target, arcPts, color, preview ? 0.65 : 0.92)

      // Subtle translucent angle sector
      const sectorPositions = new Float32Array(segs * 9)
      for (let i = 0; i < segs; i++) {
        const p0 = arcPts[i]
        const p1 = arcPts[i + 1]
        const o = i * 9
        sectorPositions[o] = b[0]
        sectorPositions[o + 1] = b[1]
        sectorPositions[o + 2] = b[2]
        sectorPositions[o + 3] = p0[0]
        sectorPositions[o + 4] = p0[1]
        sectorPositions[o + 5] = p0[2]
        sectorPositions[o + 6] = p1[0]
        sectorPositions[o + 7] = p1[1]
        sectorPositions[o + 8] = p1[2]
      }
      const sectorGeo = new THREE.BufferGeometry()
      sectorGeo.setAttribute('position', new THREE.BufferAttribute(sectorPositions, 3))
      const sectorOpacity = preview ? 0.1 : 0.16
      const sectorMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: sectorOpacity,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      })
      this.trackMaterial(sectorMat, sectorOpacity, 'patch')
      const sectorMesh = new THREE.Mesh(sectorGeo, sectorMat)
      sectorMesh.renderOrder = 21
      sectorMesh.userData.ownGeo = true
      sectorMesh.userData.ownMat = true
      target.add(sectorMesh)

      const half = rad * 0.5
      const bisector = ua
        .clone()
        .multiplyScalar(Math.cos(half))
        .addScaledVector(w, Math.sin(half))
        .normalize()
      labelPos = bv.clone().addScaledVector(bisector, arcR * 1.38)
    } else {
      labelPos = bv.clone().addScaledVector(ua, arcR)
    }

    const label = this.createLabel(
      preview ? 'qm-angle qm-preview' : 'qm-angle',
      hex,
      `${deg.toFixed(1)}°`,
      undefined,
      false,
      itemId,
      !preview,
    )
    label.position.copy(labelPos)
    target.add(label)
  }

  private renderPerimeterItem(
    target: THREE.Group,
    item: QuickPerimeterItem,
    color: number,
    hex: string,
  ): void {
    this.renderPerimeterGeometry(target, item.points, color, hex, true, item.id)
  }

  private renderPerimeterGeometry(
    target: THREE.Group,
    points: QuickVec3[],
    color: number,
    hex: string,
    committed: boolean,
    itemId?: number,
  ): void {
    if (points.length === 0) return
    for (const p of points) {
      this.addMarker(target, p, color)
    }
    if (points.length < 2) return

    this.addLine(target, points, color, committed ? 0.98 : 0.85)

    const len = boundLength(this.units)
    let total = 0
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]
      const b = points[i + 1]
      const seg = dist3(a, b)
      total += seg
      const m = mid3(a, b)
      const segLabel = this.createLabel('qm-perimeter-seg', hex, len.fmt(seg, 2), undefined, true, itemId, false)
      segLabel.position.set(m[0], m[1], m[2])
      target.add(segLabel)
    }

    const last = points[points.length - 1]
    const totalLabel = this.createLabel(
      committed ? 'qm-perimeter-total' : 'qm-perimeter-total qm-preview',
      hex,
      t('ui.quickMeasure.totalPerimeter', { value: len.fmt(total, 2) }),
      undefined,
      false,
      itemId,
      committed,
    )
    totalLabel.position.set(last[0], last[1], last[2])
    target.add(totalLabel)
  }

  private renderPointToPlaneItem(
    target: THREE.Group,
    item: QuickPointToPlaneItem,
    color: number,
    hex: string,
  ): void {
    this.renderPointToPlaneGeometry(target, item.point, item.plane, color, hex, false, item.id)
  }

  private renderPointToPlaneGeometry(
    target: THREE.Group,
    p1: QuickVec3,
    plane: QuickPlaneData,
    color: number,
    hex: string,
    preview: boolean,
    itemId?: number,
  ): void {
    this.addPlanePatch(target, plane, color, preview ? 0.24 : 0.3)

    const nx = plane.normal[0]
    const ny = plane.normal[1]
    const nz = plane.normal[2]
    const signedDist =
      (p1[0] - plane.origin[0]) * nx +
      (p1[1] - plane.origin[1]) * ny +
      (p1[2] - plane.origin[2]) * nz
    const proj: QuickVec3 = [
      p1[0] - signedDist * nx,
      p1[1] - signedDist * ny,
      p1[2] - signedDist * nz,
    ]
    const perpDist = Math.abs(signedDist)

    this.addMarker(target, p1, color)
    this.addMarker(target, proj, color)
    this.addLine(target, [p1, proj], color, preview ? 0.72 : 0.98)

    // Subtle reference line on the plane from projection foot to the fitted patch center
    if (dist3(proj, plane.origin) > plane.patchSize * 0.25) {
      this.addLine(target, [proj, plane.origin], color, 0.42)
    }

    const len = boundLength(this.units)
    const dec = len.decimals(2)
    const dx = len.toDisplay(Math.abs(proj[0] - p1[0])).toFixed(dec)
    const dy = len.toDisplay(Math.abs(proj[1] - p1[1])).toFixed(dec)
    const dz = len.toDisplay(Math.abs(proj[2] - p1[2])).toFixed(dec)

    const label = this.createLabel(
      preview ? 'qm-p2p qm-preview' : 'qm-p2p',
      hex,
      len.fmt(perpDist, 2),
      `ΔX ${dx}  ΔY ${dy}  ΔZ ${dz}`,
      false,
      itemId,
      !preview,
    )
    const m = mid3(p1, proj)
    label.position.set(m[0], m[1], m[2])
    target.add(label)
  }

  private renderPlaneAngleItem(
    target: THREE.Group,
    item: QuickPlaneAngleItem,
    color: number,
    hex: string,
  ): void {
    this.renderPlaneAngleGeometry(target, item.plane1, item.plane2, color, hex, false, item.id)
  }

  private renderPlaneAngleGeometry(
    target: THREE.Group,
    plane1: QuickPlaneData,
    plane2: QuickPlaneData,
    color: number,
    hex: string,
    preview: boolean,
    itemId?: number,
  ): void {
    this.addPlanePatch(target, plane1, color, 0.3)
    this.addPlanePatch(target, plane2, color, preview ? 0.24 : 0.3)
    this.addLine(target, [plane1.origin, plane2.origin], color, preview ? 0.65 : 0.9)

    const dot = clamp(
      plane1.normal[0] * plane2.normal[0] +
        plane1.normal[1] * plane2.normal[1] +
        plane1.normal[2] * plane2.normal[2],
      -1,
      1,
    )
    const deg = THREE.MathUtils.radToDeg(Math.acos(dot))
    const supp = Math.max(0, 180 - deg)

    const label = this.createLabel(
      preview ? 'qm-plane-angle qm-preview' : 'qm-plane-angle',
      hex,
      `${deg.toFixed(1)}°`,
      t('ui.quickMeasure.supplementary', { deg: supp.toFixed(1) }),
      false,
      itemId,
      !preview,
    )
    const m = mid3(plane1.origin, plane2.origin)
    label.position.set(m[0], m[1], m[2])
    target.add(label)
  }

  private addPlanePatch(
    target: THREE.Group,
    plane: QuickPlaneData,
    color: number,
    opacity: number,
  ): void {
    const n = new THREE.Vector3(plane.normal[0], plane.normal[1], plane.normal[2]).normalize()
    const quat = new THREE.Quaternion().setFromUnitVectors(UNIT_Z, n)
    const lift = Math.max(0.02, plane.patchSize * 0.005)
    const pos = new THREE.Vector3(
      plane.origin[0] + n.x * lift,
      plane.origin[1] + n.y * lift,
      plane.origin[2] + n.z * lift,
    )

    const geo = new THREE.PlaneGeometry(plane.patchSize, plane.patchSize)
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    })
    this.trackMaterial(mat, opacity, 'patch')
    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.copy(pos)
    mesh.quaternion.copy(quat)
    mesh.renderOrder = 21
    mesh.userData.ownGeo = true
    mesh.userData.ownMat = true
    target.add(mesh)

    const half = plane.patchSize * 0.5
    const borderBuf = new Float32Array([
      -half, -half, 0,
      half, -half, 0,
      half, half, 0,
      -half, half, 0,
      -half, -half, 0,
    ])
    const borderGeo = new THREE.BufferGeometry()
    borderGeo.setAttribute('position', new THREE.BufferAttribute(borderBuf, 3))
    const borderOpacity = Math.min(1, opacity + 0.55)
    const borderMat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: borderOpacity,
      depthTest: false,
      depthWrite: false,
    })
    this.trackMaterial(borderMat, borderOpacity, 'border')
    const border = new THREE.Line(borderGeo, borderMat)
    border.position.copy(pos)
    border.quaternion.copy(quat)
    border.renderOrder = 22
    border.userData.ownGeo = true
    border.userData.ownMat = true
    target.add(border)
  }

  private addMarker(target: THREE.Group, p: QuickVec3, color: number): void {
    const markerOpacity = 0.98
    const mat = new THREE.MeshBasicMaterial({
      color,
      depthTest: false,
      transparent: true,
      opacity: markerOpacity,
    })
    this.trackMaterial(mat, markerOpacity, 'marker')
    const mesh = new THREE.Mesh(this.markerSphereGeo, mat)
    mesh.position.set(p[0], p[1], p[2])
    mesh.renderOrder = 23
    mesh.userData.isQuickMarker = true
    mesh.userData.ownMat = true
    if (this.lastMarkerScale > 0) {
      mesh.scale.setScalar(this.lastMarkerScale)
    }
    target.add(mesh)
  }

  private addLine(target: THREE.Group, pts: QuickVec3[], color: number, opacity: number): void {
    const buf = new Float32Array(pts.length * 3)
    for (let i = 0; i < pts.length; i++) {
      buf[i * 3] = pts[i][0]
      buf[i * 3 + 1] = pts[i][1]
      buf[i * 3 + 2] = pts[i][2]
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(buf, 3))
    const mat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthTest: false,
      depthWrite: false,
    })
    this.trackMaterial(mat, opacity, 'line')
    const line = new THREE.Line(geo, mat)
    line.renderOrder = 22
    line.userData.ownGeo = true
    line.userData.ownMat = true
    target.add(line)
  }
}

export function quickMeasureModeActive(mode: QuickMeasureMode): boolean {
  return mode !== null
}
