// SPDX-License-Identifier: AGPL-3.0-only
// Shapr3D-style interactive ViewCube in the top-right corner of the 3D viewport.
// Renders a true 26-facet chamfered cube (6 main faces, 12 45-degree beveled edges,
// 8 triangular corners) with enlarged anti-occluded XYZ axes on its own transparent
// 2D canvas (never captured in WebGL PNG snapshots). Stays in zero-latency lockstep
// with the main camera, supports dragging to orbit, independent hover highlights on
// all 26 facets, 250ms smooth view transitions, and 90-degree clockwise roll when
// aligned to a principal face.

import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { usePrefs } from '../state/prefsStore'
import type { SceneManager } from '../viewer/SceneManager'
import { useT } from '../i18n'

const CANVAS_SIZE = 136
const CUBE_HALF = 1.0
const CHAMFER = 0.25 // True 3D chamfer width; inner flat square half-size = 0.75
const INNER = CUBE_HALF - CHAMFER
const DRAG_THRESHOLD_PX = 4
const ORBIT_SENSITIVITY = 0.011

type RegionKind = 'face' | 'edge' | 'corner'

interface ViewTarget {
  id: string
  kind: RegionKind
  dir: THREE.Vector3
  up: THREE.Vector3
  /** For main face targets only. */
  faceId?: string
}

interface FaceDef {
  id: string
  labelKey: string
  normal: THREE.Vector3
  right: THREE.Vector3
  up: THREE.Vector3
}

/** Z-up principal faces matching STANDARD_VIEWS in orthoViewport.ts. */
const FACES: FaceDef[] = [
  { id: 'top', labelKey: 'coord.viewcube.top', normal: new THREE.Vector3(0, 0, 1), right: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 1, 0) },
  { id: 'bottom', labelKey: 'coord.viewcube.bottom', normal: new THREE.Vector3(0, 0, -1), right: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, -1, 0) },
  { id: 'front', labelKey: 'coord.viewcube.front', normal: new THREE.Vector3(0, -1, 0), right: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 0, 1) },
  { id: 'rear', labelKey: 'coord.viewcube.rear', normal: new THREE.Vector3(0, 1, 0), right: new THREE.Vector3(-1, 0, 0), up: new THREE.Vector3(0, 0, 1) },
  { id: 'left', labelKey: 'coord.viewcube.left', normal: new THREE.Vector3(-1, 0, 0), right: new THREE.Vector3(0, -1, 0), up: new THREE.Vector3(0, 0, 1) },
  { id: 'right', labelKey: 'coord.viewcube.right', normal: new THREE.Vector3(1, 0, 0), right: new THREE.Vector3(0, 1, 0), up: new THREE.Vector3(0, 0, 1) },
]

interface ChamferFacet {
  target: ViewTarget
  /** Outward unit normal of this planar facet. */
  normal: THREE.Vector3
  /** Ordered 3D vertices (CCW when viewed from outside). */
  verts: THREE.Vector3[]
  /** Present only for the 6 principal faces (used to orient the label). */
  face?: FaceDef
}

function defaultUpForDir(dir: THREE.Vector3): THREE.Vector3 {
  const n = dir.clone().normalize()
  if (Math.abs(n.z) > 0.99) {
    return n.z > 0 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, -1, 0)
  }
  return new THREE.Vector3(0, 0, 1)
}

function makeTargetId(v: THREE.Vector3): string {
  const sx = Math.sign(Math.round(v.x * 10))
  const sy = Math.sign(Math.round(v.y * 10))
  const sz = Math.sign(Math.round(v.z * 10))
  return `${sx},${sy},${sz}`
}

/** Order coplanar vertices CCW around `normal` so winding is guaranteed outward. */
function orderCCW(verts: THREE.Vector3[], normal: THREE.Vector3): THREE.Vector3[] {
  const center = new THREE.Vector3()
  for (const v of verts) center.add(v)
  center.multiplyScalar(1 / verts.length)

  const ref = Math.abs(normal.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0)
  const uAxis = new THREE.Vector3().crossVectors(ref, normal).normalize()
  const vAxis = new THREE.Vector3().crossVectors(normal, uAxis).normalize()

  return [...verts].sort((a, b) => {
    const da = new THREE.Vector3().subVectors(a, center)
    const db = new THREE.Vector3().subVectors(b, center)
    const angA = Math.atan2(da.dot(vAxis), da.dot(uAxis))
    const angB = Math.atan2(db.dot(vAxis), db.dot(uAxis))
    return angA - angB
  })
}

/** Build the true 26-facet watertight chamfered cube:
 *  - 6 main square faces at ±H with extent [-INNER, +INNER]
 *  - 12 planar 45° beveled rectangular edge faces
 *  - 8 equilateral triangular corner faces */
function buildChamferedFacets(): ChamferFacet[] {
  const facets: ChamferFacet[] = []

  // 1. 6 main square faces
  for (const face of FACES) {
    const dir = face.normal.clone().normalize()
    const target: ViewTarget = {
      id: makeTargetId(dir),
      kind: 'face',
      dir,
      up: defaultUpForDir(dir),
      faceId: face.id,
    }
    const pt = (u: number, v: number) =>
      face.normal
        .clone()
        .multiplyScalar(CUBE_HALF)
        .addScaledVector(face.right, u)
        .addScaledVector(face.up, v)

    facets.push({
      target,
      normal: dir,
      verts: [pt(-INNER, -INNER), pt(INNER, -INNER), pt(INNER, INNER), pt(-INNER, INNER)],
      face,
    })
  }

  // 2. 12 planar 45° beveled edge faces
  const axisPairs: [number, number, number][] = [
    [0, 1, 2], // X-Y edges running along Z
    [0, 2, 1], // X-Z edges running along Y
    [1, 2, 0], // Y-Z edges running along X
  ]
  for (const [a, b, free] of axisPairs) {
    for (const sa of [-1, 1]) {
      for (const sb of [-1, 1]) {
        const normal = new THREE.Vector3()
        normal.setComponent(a, sa)
        normal.setComponent(b, sb)
        normal.normalize()

        const mk = (va: number, vb: number, vf: number) => {
          const v = new THREE.Vector3()
          v.setComponent(a, va)
          v.setComponent(b, vb)
          v.setComponent(free, vf)
          return v
        }
        const rawVerts = [
          mk(sa * CUBE_HALF, sb * INNER, -INNER),
          mk(sa * CUBE_HALF, sb * INNER, INNER),
          mk(sa * INNER, sb * CUBE_HALF, INNER),
          mk(sa * INNER, sb * CUBE_HALF, -INNER),
        ]
        facets.push({
          target: {
            id: makeTargetId(normal),
            kind: 'edge',
            dir: normal,
            up: defaultUpForDir(normal),
          },
          normal,
          verts: orderCCW(rawVerts, normal),
        })
      }
    }
  }

  // 3. 8 triangular corner faces
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const normal = new THREE.Vector3(sx, sy, sz).normalize()
        const rawVerts = [
          new THREE.Vector3(sx * CUBE_HALF, sy * INNER, sz * INNER),
          new THREE.Vector3(sx * INNER, sy * CUBE_HALF, sz * INNER),
          new THREE.Vector3(sx * INNER, sy * INNER, sz * CUBE_HALF),
        ]
        facets.push({
          target: {
            id: makeTargetId(normal),
            kind: 'corner',
            dir: normal,
            up: defaultUpForDir(normal),
          },
          normal,
          verts: orderCCW(rawVerts, normal),
        })
      }
    }
  }

  return facets
}

const CHAMFER_FACETS = buildChamferedFacets()

interface ProjectedFacet {
  facet: ChamferFacet
  pts: [number, number][]
  depth: number
}

interface AxisDef {
  label: string
  dir: THREE.Vector3
  color: string
}

const AXES: AxisDef[] = [
  { label: 'X', dir: new THREE.Vector3(1, 0, 0), color: '#E5484D' },
  { label: 'Y', dir: new THREE.Vector3(0, 1, 0), color: '#2FA84F' },
  { label: 'Z', dir: new THREE.Vector3(0, 0, 1), color: '#2480EA' },
]

// Offset outside the (-X, -Y, -Z) corner; length 2.65 is > 1.3x the cube side length (2.0)
const AXIS_ORIGIN = new THREE.Vector3(-1.26, -1.26, -1.26)
const AXIS_LEN = 2.65
const AXIS_LABEL_OFFSET = 2.98

function pointInPolygon(px: number, py: number, pts: [number, number][]): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]
    const [xj, yj] = pts[j]
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/** Rotate the camera 90 degrees clockwise or counter-clockwise around its current view axis. */
function rollCamera(scene: SceneManager, direction: 'cw' | 'ccw'): void {
  const q = scene.getCameraOrientation()
  const camDir = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize()
  const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(q).normalize()
  const angle = direction === 'cw' ? Math.PI / 2 : -Math.PI / 2
  const nextUp = camUp.clone().applyAxisAngle(camDir, angle).normalize()
  scene.animateViewTo(camDir, nextUp, 250)
}

function RotateCcwIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M3.5 5.5A5 5 0 1 1 3 9" />
      <path d="M3.5 2.5v3h3" />
    </svg>
  )
}

function RotateCwIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M12.5 5.5A5 5 0 1 0 13 9" />
      <path d="M12.5 2.5v3h-3" />
    </svg>
  )
}

export function ViewCube({ scene }: { scene: SceneManager | null }) {
  const dark = usePrefs((s) => s.dark)
  const { lang, t } = useT()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const quatRef = useRef(new THREE.Quaternion())
  const hoveredIdRef = useRef<string | null>(null)
  const projectedRef = useRef<ProjectedFacet[]>([])
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    lastX: number
    lastY: number
    dragging: boolean
  } | null>(null)

  const [isDragging, setIsDragging] = useState(false)
  const [hasHover, setHasHover] = useState(false)
  const alignedFaceRef = useRef<string | null>(null)

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const targetW = Math.round(CANVAS_SIZE * dpr)
    if (canvas.width !== targetW || canvas.height !== targetW) {
      canvas.width = targetW
      canvas.height = targetW
    }

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE)

    const invQ = quatRef.current.clone().invert()
    const cx = CANVAS_SIZE * 0.5
    const cy = CANVAS_SIZE * 0.5
    const scale = 25.5
    const persp = 9.5

    const project = (v: THREE.Vector3): [number, number, number] => {
      const p = v.clone().applyQuaternion(invQ)
      const f = persp / (persp - p.z)
      return [cx + p.x * scale * f, cy - p.y * scale * f, p.z]
    }

    // Check if camera is currently aligned to one of the 6 principal faces
    const camDir = new THREE.Vector3(0, 0, 1).applyQuaternion(quatRef.current).normalize()
    let currentAligned: string | null = null
    for (const face of FACES) {
      if (camDir.dot(face.normal) > 0.995) {
        currentAligned = face.id
        break
      }
    }
    if (alignedFaceRef.current !== currentAligned) {
      alignedFaceRef.current = currentAligned
    }

    // Palette matching ScanTool-TW Shapr3D light / dark themes
    const palette = dark
      ? {
          faceBase: [52, 56, 65] as [number, number, number],
          edgeBase: [44, 48, 56] as [number, number, number],
          cornerBase: [40, 44, 52] as [number, number, number],
          outline: 'rgba(148, 163, 184, 0.36)',
          text: '#F3F4F6',
          hoverFill: 'rgba(46, 123, 255, 0.78)',
          hoverStroke: '#93C5FD',
          hoverText: '#FFFFFF',
          labelHalo: 'rgba(20, 22, 26, 0.92)',
          originDot: '#94A3B8',
        }
      : {
          faceBase: [240, 243, 248] as [number, number, number],
          edgeBase: [224, 229, 237] as [number, number, number],
          cornerBase: [212, 219, 230] as [number, number, number],
          outline: 'rgba(71, 85, 105, 0.42)',
          text: '#18181B',
          hoverFill: 'rgba(30, 107, 255, 0.82)',
          hoverStroke: '#1D4ED8',
          hoverText: '#FFFFFF',
          labelHalo: 'rgba(248, 250, 252, 0.94)',
          originDot: '#475569',
        }

    // Prepare axis projections
    const axisOriginProj = project(AXIS_ORIGIN)
    const axisItems = AXES.map((a) => {
      const end3 = AXIS_ORIGIN.clone().addScaledVector(a.dir, AXIS_LEN)
      const label3 = AXIS_ORIGIN.clone().addScaledVector(a.dir, AXIS_LABEL_OFFSET)
      const endProj = project(end3)
      const labelProj = project(label3)
      return { axis: a, endProj, labelProj, depth: (axisOriginProj[2] + endProj[2]) * 0.5 }
    }).sort((a, b) => a.depth - b.depth)

    const drawAxisShaftAndArrow = (item: (typeof axisItems)[number]) => {
      const [ox, oy] = axisOriginProj
      const [ex, ey] = item.endProj
      const dx = ex - ox
      const dy = ey - oy
      const len = Math.hypot(dx, dy)

      ctx.save()
      ctx.strokeStyle = item.axis.color
      ctx.fillStyle = item.axis.color
      ctx.lineWidth = 2.8
      ctx.lineCap = 'round'

      if (len > 4) {
        const ux = dx / len
        const uy = dy / len
        const headLen = Math.min(7.5, len * 0.35)
        const headHalfW = 3.4
        const shaftEndX = ex - ux * (headLen * 0.65)
        const shaftEndY = ey - uy * (headLen * 0.65)

        ctx.beginPath()
        ctx.moveTo(ox, oy)
        ctx.lineTo(shaftEndX, shaftEndY)
        ctx.stroke()

        // Solid cone-like arrowhead
        const bx = ex - ux * headLen
        const by = ey - uy * headLen
        ctx.beginPath()
        ctx.moveTo(ex, ey)
        ctx.lineTo(bx - uy * headHalfW, by + ux * headHalfW)
        ctx.lineTo(bx + uy * headHalfW, by - ux * headHalfW)
        ctx.closePath()
        ctx.fill()
      } else {
        ctx.beginPath()
        ctx.arc(ex, ey, 2.2, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
    }

    const drawAxesLayer = (front: boolean) => {
      for (const item of axisItems) {
        const isFront = item.depth >= -0.25
        if (isFront !== front) continue
        drawAxisShaftAndArrow(item)
      }
      // Draw origin sphere on whichever layer the origin belongs to
      const originIsFront = axisOriginProj[2] >= -0.25
      if (originIsFront === front) {
        ctx.save()
        ctx.fillStyle = palette.originDot
        ctx.beginPath()
        ctx.arc(axisOriginProj[0], axisOriginProj[1], 2.5, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
    }

    // 1. Draw axes that sit behind the cube first
    drawAxesLayer(false)

    // 2. Project & depth-sort all visible facets of the 26-facet chamfered cube
    const lightDir = new THREE.Vector3(-0.38, 0.58, 0.72).normalize()
    const hoveredId = hoveredIdRef.current
    const visibleFacets: {
      facet: ChamferFacet
      nCam: THREE.Vector3
      pts: [number, number][]
      depth: number
    }[] = []

    for (const facet of CHAMFER_FACETS) {
      const nCam = facet.normal.clone().applyQuaternion(invQ)
      if (nCam.z <= 0.002) continue

      const projVerts = facet.verts.map(project)
      const pts: [number, number][] = projVerts.map(([x, y]) => [x, y])
      let sumZ = 0
      for (const p of projVerts) sumZ += p[2]
      const depth = sumZ / projVerts.length

      visibleFacets.push({ facet, nCam, pts, depth })
    }

    // Painter's algorithm: back-to-front
    visibleFacets.sort((a, b) => a.depth - b.depth)

    const hitList: ProjectedFacet[] = []

    for (const { facet, nCam, pts, depth } of visibleFacets) {
      hitList.push({ facet, pts, depth })
      const isHovered = hoveredId !== null && facet.target.id === hoveredId

      ctx.beginPath()
      ctx.moveTo(pts[0][0], pts[0][1])
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
      ctx.closePath()

      if (isHovered) {
        ctx.fillStyle = palette.hoverFill
        ctx.fill()
        ctx.strokeStyle = palette.hoverStroke
        ctx.lineWidth = 1.35
        ctx.lineJoin = 'round'
        ctx.stroke()
      } else {
        const base =
          facet.target.kind === 'face'
            ? palette.faceBase
            : facet.target.kind === 'edge'
              ? palette.edgeBase
              : palette.cornerBase
        const diffuse = Math.max(0, nCam.dot(lightDir))
        const shade = dark ? 0.76 + diffuse * 0.42 : 0.85 + diffuse * 0.17
        const r = Math.min(255, Math.round(base[0] * shade))
        const g = Math.min(255, Math.round(base[1] * shade))
        const b = Math.min(255, Math.round(base[2] * shade))
        ctx.fillStyle = `rgb(${r},${g},${b})`
        ctx.fill()
        ctx.strokeStyle = palette.outline
        ctx.lineWidth = 0.95
        ctx.lineJoin = 'round'
        ctx.stroke()
      }

      // Draw 3D-projected Traditional Chinese label on the 6 principal faces
      if (facet.face) {
        const face = facet.face
        const cProj = project(face.normal)
        const rProj = project(face.normal.clone().addScaledVector(face.right, 0.5))
        const uProj = project(face.normal.clone().addScaledVector(face.up, 0.5))
        const ax = (rProj[0] - cProj[0]) * 2
        const ay = (rProj[1] - cProj[1]) * 2
        const bx = (uProj[0] - cProj[0]) * 2
        const by = (uProj[1] - cProj[1]) * 2

        ctx.save()
        ctx.transform(ax / 36, ay / 36, -bx / 36, -by / 36, cProj[0], cProj[1])
        ctx.font =
          lang === 'en'
            ? '700 13px "Barlow", system-ui, sans-serif'
            : '700 20px "Microsoft JhengHei", "Noto Sans TC", "Barlow", system-ui, sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillStyle = isHovered ? palette.hoverText : palette.text
        ctx.fillText(t(face.labelKey), 0, 1)
        ctx.restore()
      }
    }

    // 3. Draw axes in front of the cube
    drawAxesLayer(true)

    // 4. Always draw X / Y / Z labels on top of everything (never occluded by cube)
    ctx.save()
    ctx.font = '800 12px "Barlow", system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    for (const item of axisItems) {
      const [lx, ly] = item.labelProj
      ctx.strokeStyle = palette.labelHalo
      ctx.lineWidth = 3.2
      ctx.strokeText(item.axis.label, lx, ly)
      ctx.fillStyle = item.axis.color
      ctx.fillText(item.axis.label, lx, ly)
    }
    ctx.restore()

    // Store hit list sorted front-to-back for pointer hit-testing
    projectedRef.current = hitList.sort((a, b) => b.depth - a.depth)
    ctx.restore()
  }, [dark, lang])

  // Subscribe to SceneManager camera updates (zero-latency lockstep)
  useEffect(() => {
    if (!scene) return
    scene.getCameraOrientation(quatRef.current)
    draw()
    const prev = scene.onCameraUpdate
    scene.onCameraUpdate = (q) => {
      prev?.(q)
      quatRef.current.copy(q)
      draw()
    }
    return () => {
      if (scene.onCameraUpdate) scene.onCameraUpdate = prev
    }
  }, [scene, draw])

  // Redraw when theme changes
  useEffect(() => {
    draw()
  }, [dark, draw])

  const hitTest = (clientX: number, clientY: number): ViewTarget | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const px = clientX - rect.left
    const py = clientY - rect.top
    for (const item of projectedRef.current) {
      if (pointInPolygon(px, py, item.pts)) return item.facet.target
    }
    return null
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || !scene) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      dragging: false,
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current
    if (drag && drag.pointerId === e.pointerId && scene) {
      e.stopPropagation()
      const totalDist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY)
      if (!drag.dragging && totalDist >= DRAG_THRESHOLD_PX) {
        drag.dragging = true
        setIsDragging(true)
        if (hoveredIdRef.current !== null) {
          hoveredIdRef.current = null
          setHasHover(false)
        }
      }
      if (drag.dragging) {
        const dx = e.clientX - drag.lastX
        const dy = e.clientY - drag.lastY
        drag.lastX = e.clientX
        drag.lastY = e.clientY
        scene.orbitByDelta(dx * ORBIT_SENSITIVITY, dy * ORBIT_SENSITIVITY)
      }
      return
    }

    const hit = hitTest(e.clientX, e.clientY)
    const nextId = hit ? hit.id : null
    if (hoveredIdRef.current !== nextId) {
      hoveredIdRef.current = nextId
      setHasHover(nextId !== null)
      draw()
    }
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    e.stopPropagation()
    dragRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }

    if (drag.dragging) {
      setIsDragging(false)
      return
    }

    if (!scene) return
    const hit = hitTest(e.clientX, e.clientY)
    if (!hit) return

    // If clicking the face we are already looking straight at, roll 90° clockwise
    if (hit.kind === 'face' && hit.faceId && alignedFaceRef.current === hit.faceId) {
      rollCamera(scene, 'cw')
      return
    }

    scene.animateViewTo(hit.dir, hit.up, 250)
  }

  const handlePointerLeave = () => {
    if (dragRef.current?.dragging) return
    if (hoveredIdRef.current !== null) {
      hoveredIdRef.current = null
      setHasHover(false)
      draw()
    }
  }

  return (
    <div className="viewcube-wrap" data-test="viewcube">
      <canvas
        ref={canvasRef}
        className={`viewcube-canvas${isDragging ? ' is-dragging' : hasHover ? ' is-hover' : ''}`}
        style={{ width: CANVAS_SIZE, height: CANVAS_SIZE }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
      />
      {scene && (
        <>
          <button
            type="button"
            className="viewcube-roll-btn is-left"
            data-test="viewcube-roll-ccw"
            title={t('coord.viewcube.rollCcw')}
            aria-label={t('coord.viewcube.rollCcwAria')}
            onClick={(e) => {
              e.stopPropagation()
              rollCamera(scene, 'ccw')
            }}
          >
            <RotateCcwIcon />
          </button>
          <button
            type="button"
            className="viewcube-roll-btn is-right"
            data-test="viewcube-roll-cw"
            title={t('coord.viewcube.rollCw')}
            aria-label={t('coord.viewcube.rollCwAria')}
            onClick={(e) => {
              e.stopPropagation()
              rollCamera(scene, 'cw')
            }}
          >
            <RotateCwIcon />
          </button>
        </>
      )}
    </div>
  )
}
