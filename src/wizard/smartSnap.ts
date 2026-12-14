// SPDX-License-Identifier: AGPL-3.0-only
// 模組 2 智慧歸整純前端演算法（獨立於 src/core/ 與 Worker）：
// 1. 封閉類圓形迴路掃描、幾何最小平方圓擬合與公制標準孔徑表（M3～M12 過孔／銷孔）偵測與一鍵歸整為精準 CIRCLE
// 2. 孔距整數化（0.5 / 1.0 mm 倍數，±0.15 mm）偵測、一鍵微調對齊與圓周陣列（BCD，>=3 孔，半徑誤差 < 0.25 mm）偵測
// 3. 擬合誤差紅黃綠著色（計算簡化／歸整實體與原始未簡化剖面之 2D 最近距離，<0.05 / 0.05~0.15 / >0.15 mm）

import { t } from '../i18n'
import type { Section } from '../state/sectionModel'
import {
  allocEntityId,
  arcSweep,
  cloneEntities,
  entityStartEnd,
  extractSection2D,
  type ArcEntity2D,
  type CircleEntity2D,
  type LineEntity2D,
  type SectionEntity2D,
  type Vec2D,
} from './sectionGeometry'

// ============================================================================
// 常數與公制標準孔表
// ============================================================================

export interface MetricStandardHole {
  /** 公制標準孔徑（mm） */
  diameterMm: number
  /** 工程規格說明（如 M5 標準過孔、Ø6.0 銷孔） */
  spec: string
  category: 'clearance' | 'pin'
}

function pinHole(diameterMm: number): MetricStandardHole {
  const d = diameterMm.toFixed(1)
  return {
    diameterMm,
    category: 'pin',
    get spec(): string {
      return t('wiz.snap.pinHole', { d })
    },
  }
}

function clearanceHole(
  diameterMm: number,
  size: number,
  fit: 'close' | 'standard',
): MetricStandardHole {
  const key = fit === 'close' ? 'wiz.snap.clearanceClose' : 'wiz.snap.clearanceStandard'
  return {
    diameterMm,
    category: 'clearance',
    get spec(): string {
      return t(key, { size })
    },
  }
}

/** 內建公制標準孔表（M3～M12 常用過孔與標準銷孔） */
export const METRIC_STANDARD_HOLES: readonly MetricStandardHole[] = [
  pinHole(3.0),
  clearanceHole(3.2, 3, 'close'),
  clearanceHole(3.4, 3, 'standard'),
  pinHole(4.0),
  clearanceHole(4.2, 4, 'close'),
  clearanceHole(4.5, 4, 'standard'),
  pinHole(5.0),
  clearanceHole(5.2, 5, 'close'),
  clearanceHole(5.5, 5, 'standard'),
  pinHole(6.0),
  clearanceHole(6.3, 6, 'close'),
  clearanceHole(6.6, 6, 'standard'),
  pinHole(8.0),
  clearanceHole(8.4, 8, 'close'),
  clearanceHole(9.0, 8, 'standard'),
  pinHole(10.0),
  clearanceHole(10.5, 10, 'close'),
  clearanceHole(11.0, 10, 'standard'),
  pinHole(12.0),
  clearanceHole(13.0, 12, 'close'),
  clearanceHole(13.5, 12, 'standard'),
]

/** 實測孔徑與公制標準孔表的最大吸附誤差（mm） */
export const METRIC_SNAP_TOL_MM = 0.25
/** 孔距整數化（0.5 / 1.0 mm 倍數）最大容許誤差（mm） */
export const PITCH_SNAP_TOL_MM = 0.15
/** BCD 圓周陣列分度圓最大半徑誤差（mm） */
export const BCD_RADIAL_TOL_MM = 0.25
/** 擬合誤差著色門檻（mm）：綠 < 0.05，黃 0.05~0.15，紅 > 0.15 */
export const DEV_GREEN_MAX_MM = 0.05
export const DEV_YELLOW_MAX_MM = 0.15

const EPS = 1e-6
const LOOP_CONNECT_TOL = 0.08

// ============================================================================
// 公開資料結構
// ============================================================================

export interface DetectedHole {
  /** 穩定識別鍵 */
  id: string
  /** 畫布與清單顯示代號（H1, H2, ...） */
  label: string
  /** 構成此孔洞迴路的所有實體 ID */
  entityIds: number[]
  /** 是否已經是單一 CircleEntity2D */
  isCircleEntity: boolean
  cx: number
  cy: number
  r: number
  diameterMm: number
  rmsErrMm: number
  maxErrMm: number
  /** 距離在 ±0.25 mm 內之最接近公制標準孔建議；無符合則為 null */
  suggestion: MetricStandardHole | null
  /** 實測直徑 - 建議標準直徑（mm） */
  suggestionDeltaMm: number | null
  /** 若已是 CIRCLE 且直徑與標準值誤差 < 0.005 mm，視為已完成歸整 */
  alreadySnapped: boolean
}

export interface HoleDistancePair {
  id: string
  holeAId: string
  holeBId: string
  labelA: string
  labelB: string
  ax: number
  ay: number
  bx: number
  by: number
  measuredMm: number
  /** 整數化目標距離（0.5 或 1.0 mm 整數倍） */
  targetMm: number
  deltaMm: number
  /** 是否已對齊（誤差 < 0.005 mm） */
  alreadyAligned: boolean
}

export interface DetectedBcd {
  id: string
  cx: number
  cy: number
  radiusMm: number
  diameterMm: number
  /** 若直徑接近 0.5 mm 整數倍（±0.25 mm），提供參考標準分度圓直徑 */
  nominalDiameterMm: number | null
  holeIds: string[]
  holeLabels: string[]
  count: number
  avgHoleDiameterMm: number
  maxRadialErrMm: number
}

export interface SmartSnapAnalysis {
  holes: DetectedHole[]
  suggestedHoles: DetectedHole[]
  distancePairs: HoleDistancePair[]
  bcds: DetectedBcd[]
}

export type DeviationBand = 'green' | 'yellow' | 'red'

export interface DeviationSegment {
  x1: number
  y1: number
  x2: number
  y2: number
  errMm: number
  band: DeviationBand
}

export interface EntityDeviationVisual {
  entityId: number
  /** 將線段／圓弧／圓切分為局部著色微段，以精準呈現局部偏差 */
  segments: DeviationSegment[]
  maxErrMm: number
  band: DeviationBand
}

export interface DeviationAnalysis {
  byEntityId: Map<number, EntityDeviationVisual>
  greenCount: number
  yellowCount: number
  redCount: number
  totalSegments: number
  maxErrMm: number
  meanErrMm: number
}

// ============================================================================
// 幾何最小平方圓擬合（Kåsa 初值 + Gauss-Newton 精煉）
// ============================================================================

export interface CircleFitResult {
  cx: number
  cy: number
  r: number
  rmsErr: number
  maxErr: number
}

export function fitCircleGeometric(points: readonly Vec2D[]): CircleFitResult | null {
  const n = points.length
  if (n < 3) return null

  let mx = 0
  let my = 0
  for (const p of points) {
    mx += p.x
    my += p.y
  }
  mx /= n
  my /= n

  let suu = 0
  let suv = 0
  let svv = 0
  let suuu = 0
  let svvv = 0
  let suvv = 0
  let svuu = 0

  for (const p of points) {
    const u = p.x - mx
    const v = p.y - my
    const uu = u * u
    const vv = v * v
    suu += uu
    suv += u * v
    svv += vv
    suuu += uu * u
    svvv += vv * v
    suvv += u * vv
    svuu += v * uu
  }

  const det = suu * svv - suv * suv
  if (Math.abs(det) < 1e-10) return null
  const rhs1 = 0.5 * (suuu + suvv)
  const rhs2 = 0.5 * (svvv + svuu)
  const uc = (rhs1 * svv - rhs2 * suv) / det
  const vc = (suu * rhs2 - suv * rhs1) / det

  let cx = mx + uc
  let cy = my + vc
  let r = Math.sqrt(Math.max(1e-12, uc * uc + vc * vc + (suu + svv) / n))
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || r <= 1e-3) {
    return null
  }

  // 以 6 步阻尼 Gauss-Newton 最小化真實幾何徑向殘差 sum((d_i - r)^2)
  for (let iter = 0; iter < 6; iter++) {
    let a00 = 0
    let a01 = 0
    let a02 = 0
    let a11 = 0
    let a12 = 0
    const a22 = n
    let b0 = 0
    let b1 = 0
    let b2 = 0

    for (const p of points) {
      const dx = cx - p.x
      const dy = cy - p.y
      const dist = Math.hypot(dx, dy)
      if (dist < 1e-9) continue
      const jx = dx / dist
      const jy = dy / dist
      const jr = -1
      const res = dist - r
      a00 += jx * jx
      a01 += jx * jy
      a02 += jx * jr
      a11 += jy * jy
      a12 += jy * jr
      b0 -= jx * res
      b1 -= jy * res
      b2 -= jr * res
    }

    const sol = solve3x3(a00 + 1e-9, a01, a02, a01, a11 + 1e-9, a12, a02, a12, a22 + 1e-9, b0, b1, b2)
    if (!sol) break
    const [dcx, dcy, dr] = sol
    if (!Number.isFinite(dcx) || !Number.isFinite(dcy) || !Number.isFinite(dr)) break
    cx += dcx
    cy += dcy
    r += dr
    if (r <= 1e-3) return null
    if (Math.hypot(dcx, dcy) < 1e-7 && Math.abs(dr) < 1e-7) break
  }

  let sumSq = 0
  let maxErr = 0
  for (const p of points) {
    const err = Math.abs(Math.hypot(p.x - cx, p.y - cy) - r)
    sumSq += err * err
    if (err > maxErr) maxErr = err
  }
  return { cx, cy, r, rmsErr: Math.sqrt(sumSq / n), maxErr }
}

function solve3x3(
  a00: number,
  a01: number,
  a02: number,
  a10: number,
  a11: number,
  a12: number,
  a20: number,
  a21: number,
  a22: number,
  b0: number,
  b1: number,
  b2: number,
): [number, number, number] | null {
  const det =
    a00 * (a11 * a22 - a12 * a21) -
    a01 * (a10 * a22 - a12 * a20) +
    a02 * (a10 * a21 - a11 * a20)
  if (Math.abs(det) < 1e-12) return null
  const x0 =
    (b0 * (a11 * a22 - a12 * a21) -
      a01 * (b1 * a22 - a12 * b2) +
      a02 * (b1 * a21 - a11 * b2)) /
    det
  const x1 =
    (a00 * (b1 * a22 - a12 * b2) -
      b0 * (a10 * a22 - a12 * a20) +
      a02 * (a10 * b2 - b1 * a20)) /
    det
  const x2 =
    (a00 * (a11 * b2 - b1 * a21) -
      a01 * (a10 * b2 - b1 * a20) +
      b0 * (a10 * a21 - a11 * a20)) /
    det
  return [x0, x1, x2]
}

// ============================================================================
// 1. 封閉類圓形迴路掃描與公制標準孔匹配
// ============================================================================

interface LoopEdge {
  entity: LineEntity2D | ArcEntity2D
  u: number
  v: number
}

interface EndpointCluster {
  x: number
  y: number
  refs: { entityId: number; which: 'start' | 'end' }[]
}

interface OpenMixedChain {
  entities: (LineEntity2D | ArcEntity2D)[]
  startPt: Vec2D
  endPt: Vec2D
  length: number
}

function entityApproxLength(e: LineEntity2D | ArcEntity2D): number {
  if (e.kind === 'line') return Math.hypot(e.x2 - e.x1, e.y2 - e.y1)
  return Math.abs(arcSweep(e)) * e.r
}

function buildMixedLoops(entities: readonly (LineEntity2D | ArcEntity2D)[]): (LineEntity2D | ArcEntity2D)[][] {
  if (entities.length === 0) return []

  // 第一階段：採極嚴格容差（5e-7 mm，小於 EPS=1e-6）做無損頭尾拓樸串接，
  // 確保未簡化高密度掃描剖面的極短線段（< 0.08 mm）絕不會誤併成假分岔點。
  const tightTol = 5e-7
  const cellSize = 0.05
  const grid = new Map<string, number[]>()
  const clusters: EndpointCluster[] = []
  const keyOf = (gx: number, gy: number) => `${gx},${gy}`

  const addEp = (entityId: number, which: 'start' | 'end', x: number, y: number): number => {
    const gx = Math.floor(x / cellSize)
    const gy = Math.floor(y / cellSize)
    let bestIdx = -1
    let bestDist = tightTol
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(keyOf(gx + dx, gy + dy))
        if (!bucket) continue
        for (const ci of bucket) {
          const cl = clusters[ci]
          const d = Math.hypot(cl.x - x, cl.y - y)
          if (d <= bestDist) {
            bestDist = d
            bestIdx = ci
          }
        }
      }
    }
    if (bestIdx >= 0) {
      const cl = clusters[bestIdx]
      const n = cl.refs.length
      cl.x = (cl.x * n + x) / (n + 1)
      cl.y = (cl.y * n + y) / (n + 1)
      cl.refs.push({ entityId, which })
      return bestIdx
    }
    const idx = clusters.length
    clusters.push({ x, y, refs: [{ entityId, which }] })
    const k = keyOf(gx, gy)
    const bucket = grid.get(k)
    if (bucket) bucket.push(idx)
    else grid.set(k, [idx])
    return idx
  }

  const edges: LoopEdge[] = []
  const edgeLens: number[] = []
  const nodeEdges: number[][] = []
  const ensureNode = (ci: number) => {
    while (nodeEdges.length <= ci) nodeEdges.push([])
  }

  for (const e of entities) {
    const len = entityApproxLength(e)
    if (len <= EPS) continue
    const se = entityStartEnd(e)
    if (!se) continue
    const u = addEp(e.id, 'start', se.start.x, se.start.y)
    const v = addEp(e.id, 'end', se.end.x, se.end.y)
    ensureNode(Math.max(u, v))
    const edgeIdx = edges.length
    edges.push({ entity: e, u, v })
    edgeLens.push(len)
    nodeEdges[u].push(edgeIdx)
    if (v !== u) nodeEdges[v].push(edgeIdx)
  }

  const usedEdge = new Uint8Array(edges.length)
  const closedLoops: (LineEntity2D | ArcEntity2D)[][] = []
  const openChains: OpenMixedChain[] = []

  const traceFrom = (startNode: number, firstEdgeIdx: number) => {
    const first = edges[firstEdgeIdx]
    usedEdge[firstEdgeIdx] = 1
    if (first.u === first.v) {
      closedLoops.push([first.entity])
      return
    }
    const collected: (LineEntity2D | ArcEntity2D)[] = [first.entity]
    let totalLen = edgeLens[firstEdgeIdx]
    let curNode = first.u === startNode ? first.v : first.u

    while (true) {
      if (curNode === startNode) {
        closedLoops.push(collected)
        return
      }
      if (nodeEdges[curNode].length !== 2) break
      const nextEdge = nodeEdges[curNode].find((ei) => !usedEdge[ei])
      if (nextEdge === undefined) break
      usedEdge[nextEdge] = 1
      const ed = edges[nextEdge]
      collected.push(ed.entity)
      totalLen += edgeLens[nextEdge]
      curNode = ed.u === curNode ? ed.v : ed.u
    }

    const sCl = clusters[startNode]
    const eCl = clusters[curNode]
    openChains.push({
      entities: collected,
      startPt: { x: sCl.x, y: sCl.y },
      endPt: { x: eCl.x, y: eCl.y },
      length: totalLen,
    })
  }

  // 先從所有非度數-2 的節點（端點與分岔點）追蹤
  for (let ni = 0; ni < nodeEdges.length; ni++) {
    if (nodeEdges[ni].length === 2) continue
    for (const ei of nodeEdges[ni]) {
      if (!usedEdge[ei]) traceFrom(ni, ei)
    }
  }

  // 再追蹤剩餘全為度數-2 的純封閉迴路
  for (let ei = 0; ei < edges.length; ei++) {
    if (!usedEdge[ei]) traceFrom(edges[ei].u, ei)
  }

  // 第二階段：僅針對剩餘開放鏈的真正端點做漸進式縫合與閉合（保留所有原始 entity 參考）
  if (openChains.length > 0) {
    const stages = [1e-4, 1e-2, LOOP_CONNECT_TOL, 0.15]
    let active = openChains

    const tryCloseSelf = (tol: number) => {
      const next: OpenMixedChain[] = []
      for (const ch of active) {
        const d = Math.hypot(ch.endPt.x - ch.startPt.x, ch.endPt.y - ch.startPt.y)
        if (d <= tol && ch.length > d * 2.2 && ch.entities.length >= 2) {
          closedLoops.push(ch.entities)
        } else {
          next.push(ch)
        }
      }
      active = next
    }

    for (const tol of stages) {
      tryCloseSelf(tol)
      let mergedAny = true
      while (mergedAny && active.length >= 2) {
        mergedAny = false
        let bestI = -1
        let bestJ = -1
        let bestMode = 0 // 0: endI-startJ, 1: endI-endJ, 2: startI-startJ, 3: startI-endJ
        let bestDist = tol

        for (let i = 0; i < active.length; i++) {
          const a = active[i]
          for (let j = i + 1; j < active.length; j++) {
            const b = active[j]
            const d0 = Math.hypot(a.endPt.x - b.startPt.x, a.endPt.y - b.startPt.y)
            if (d0 <= bestDist) {
              bestDist = d0
              bestI = i
              bestJ = j
              bestMode = 0
            }
            const d1 = Math.hypot(a.endPt.x - b.endPt.x, a.endPt.y - b.endPt.y)
            if (d1 <= bestDist) {
              bestDist = d1
              bestI = i
              bestJ = j
              bestMode = 1
            }
            const d2 = Math.hypot(a.startPt.x - b.startPt.x, a.startPt.y - b.startPt.y)
            if (d2 <= bestDist) {
              bestDist = d2
              bestI = i
              bestJ = j
              bestMode = 2
            }
            const d3 = Math.hypot(a.startPt.x - b.endPt.x, a.startPt.y - b.endPt.y)
            if (d3 <= bestDist) {
              bestDist = d3
              bestI = i
              bestJ = j
              bestMode = 3
            }
          }
        }

        if (bestI >= 0 && bestJ >= 0) {
          const a = active[bestI]
          const b = active[bestJ]
          let mergedEntities: (LineEntity2D | ArcEntity2D)[]
          let startPt: Vec2D
          let endPt: Vec2D
          if (bestMode === 0) {
            mergedEntities = [...a.entities, ...b.entities]
            startPt = a.startPt
            endPt = b.endPt
          } else if (bestMode === 1) {
            mergedEntities = [...a.entities, ...[...b.entities].reverse()]
            startPt = a.startPt
            endPt = b.startPt
          } else if (bestMode === 2) {
            mergedEntities = [...[...a.entities].reverse(), ...b.entities]
            startPt = a.endPt
            endPt = b.endPt
          } else {
            mergedEntities = [...b.entities, ...a.entities]
            startPt = b.startPt
            endPt = a.endPt
          }
          const mergedLen = a.length + b.length + bestDist
          active.splice(bestJ, 1)
          const closeD = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y)
          if (closeD <= tol && mergedLen > closeD * 2.2 && mergedEntities.length >= 2) {
            closedLoops.push(mergedEntities)
            active.splice(bestI, 1)
          } else {
            active[bestI] = { entities: mergedEntities, startPt, endPt, length: mergedLen }
          }
          mergedAny = true
        }
      }
    }
  }

  return closedLoops
}

/** 依弧長均勻取樣封閉迴路上的點列（避免點密度不均導致圓心偏移） */
function sampleLoopUniform(loop: readonly (LineEntity2D | ArcEntity2D)[], targetCount = 72): {
  samples: Vec2D[]
  perimeter: number
  area: number
} {
  // 先將每條實體依順序串接成有序多邊形頂點
  const orderedPts: Vec2D[] = []
  let prevEnd: Vec2D | null = null

  // 若有 >= 2 條實體，先對齊第一條的方向使其終點銜接第二條，避免首段反轉造成跳線
  let firstReverse = false
  if (loop.length >= 2) {
    const se0 = entityStartEnd(loop[0])
    const se1 = entityStartEnd(loop[1])
    if (se0 && se1) {
      const distEnd = Math.min(
        Math.hypot(se0.end.x - se1.start.x, se0.end.y - se1.start.y),
        Math.hypot(se0.end.x - se1.end.x, se0.end.y - se1.end.y),
      )
      const distStart = Math.min(
        Math.hypot(se0.start.x - se1.start.x, se0.start.y - se1.start.y),
        Math.hypot(se0.start.x - se1.end.x, se0.start.y - se1.end.y),
      )
      if (distStart < distEnd) firstReverse = true
    }
  }

  const pushEntityPts = (e: LineEntity2D | ArcEntity2D, forceReverse = false) => {
    if (e.kind === 'line') {
      const s = { x: e.x1, y: e.y1 }
      const t = { x: e.x2, y: e.y2 }
      const reverse =
        prevEnd === null
          ? forceReverse
          : Math.hypot(t.x - prevEnd.x, t.y - prevEnd.y) < Math.hypot(s.x - prevEnd.x, s.y - prevEnd.y)
      const a = reverse ? t : s
      const b = reverse ? s : t
      if (orderedPts.length === 0) orderedPts.push(a)
      orderedPts.push(b)
      prevEnd = b
    } else {
      const se = entityStartEnd(e)!
      const sweep = arcSweep(e)
      const reverse =
        prevEnd === null
          ? forceReverse
          : Math.hypot(se.end.x - prevEnd.x, se.end.y - prevEnd.y) <
            Math.hypot(se.start.x - prevEnd.x, se.start.y - prevEnd.y)
      const steps = Math.max(6, Math.ceil((Math.abs(sweep) * 36) / (Math.PI * 2)))
      for (let i = 0; i <= steps; i++) {
        const frac = reverse ? 1 - i / steps : i / steps
        const ang = e.startAngle + sweep * frac
        const pt = { x: e.cx + e.r * Math.cos(ang), y: e.cy + e.r * Math.sin(ang) }
        if (i === 0 && orderedPts.length > 0) continue
        orderedPts.push(pt)
      }
      prevEnd = reverse ? se.start : se.end
    }
  }

  for (let i = 0; i < loop.length; i++) pushEntityPts(loop[i], i === 0 && firstReverse)

  if (orderedPts.length < 3) return { samples: orderedPts, perimeter: 0, area: 0 }

  // 計算周長與有號面積（Shoelace）
  let perimeter = 0
  let area2 = 0
  const m = orderedPts.length
  const segLens: number[] = []
  for (let i = 0; i < m - 1; i++) {
    const a = orderedPts[i]
    const b = orderedPts[i + 1]
    const d = Math.hypot(b.x - a.x, b.y - a.y)
    segLens.push(d)
    perimeter += d
    area2 += a.x * b.y - b.x * a.y
  }
  const area = Math.abs(area2) * 0.5
  if (perimeter <= EPS) return { samples: orderedPts, perimeter: 0, area: 0 }

  // 依固定弧長間距均勻取樣，讓最小平方擬合不受掃描三角網格疏密影響
  const count = Math.max(24, Math.min(120, targetCount))
  const step = perimeter / count
  const samples: Vec2D[] = []
  let segIdx = 0
  let accum = 0

  for (let k = 0; k < count; k++) {
    const targetDist = k * step
    while (segIdx < segLens.length - 1 && accum + segLens[segIdx] < targetDist) {
      accum += segLens[segIdx]
      segIdx++
    }
    const len = segLens[segIdx]
    const t = len > EPS ? Math.max(0, Math.min(1, (targetDist - accum) / len)) : 0
    const a = orderedPts[segIdx]
    const b = orderedPts[segIdx + 1]
    samples.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
  }

  return { samples, perimeter, area }
}

/** 尋找距離實測直徑在 ±METRIC_SNAP_TOL_MM 內最接近的公制標準孔 */
export function matchMetricStandardHole(diameterMm: number): {
  suggestion: MetricStandardHole
  deltaMm: number
} | null {
  let best: MetricStandardHole | null = null
  let bestAbs = METRIC_SNAP_TOL_MM + 1e-9
  for (const spec of METRIC_STANDARD_HOLES) {
    const abs = Math.abs(diameterMm - spec.diameterMm)
    if (abs <= bestAbs) {
      bestAbs = abs
      best = spec
    }
  }
  if (!best) return null
  return { suggestion: best, deltaMm: diameterMm - best.diameterMm }
}

/** 偵測目前 2D 實體中的所有封閉類圓形孔洞（包含已轉為 CircleEntity2D 與尚未歸整的折線／圓弧封閉迴路） */
export function detectCircularHoles(entities: readonly SectionEntity2D[]): DetectedHole[] {
  const circles: CircleEntity2D[] = []
  const openKind: (LineEntity2D | ArcEntity2D)[] = []

  for (const e of entities) {
    if (e.kind === 'circle') circles.push(e)
    else openKind.push(e)
  }

  const found: Omit<DetectedHole, 'label'>[] = []

  // 1. 既有的標準圓（CircleEntity2D）
  for (const c of circles) {
    const d = c.r * 2
    if (d < 1.5 || d > 120) continue
    const match = matchMetricStandardHole(d)
    const alreadySnapped = match !== null && Math.abs(match.deltaMm) < 0.005
    found.push({
      id: `c:${c.id}`,
      entityIds: [c.id],
      isCircleEntity: true,
      cx: c.cx,
      cy: c.cy,
      r: c.r,
      diameterMm: d,
      rmsErrMm: 0,
      maxErrMm: 0,
      suggestion: match?.suggestion ?? null,
      suggestionDeltaMm: match?.deltaMm ?? null,
      alreadySnapped,
    })
  }

  // 2. 掃描由線段／圓弧組成的封閉類圓形迴路
  const loops = buildMixedLoops(openKind)
  for (const loop of loops) {
    // 僅由少於 8 條純直線組成的多邊形（如三角形、矩形、六邊形）非掃描圓孔
    const hasArc = loop.some((e) => e.kind === 'arc')
    if (!hasArc && loop.length < 8) continue

    const { samples, perimeter, area } = sampleLoopUniform(loop, 72)
    if (samples.length < 8 || perimeter < 4.5 || area <= EPS) continue

    // 等周圓度（正圓 = 1.0，正方形 = 0.785，正六邊形 = 0.907）
    const circularity = (4 * Math.PI * area) / (perimeter * perimeter)
    if (circularity < 0.86) continue

    const fit = fitCircleGeometric(samples)
    if (!fit) continue
    const diameter = fit.r * 2
    if (diameter < 1.5 || diameter > 120) continue

    // 確認徑向誤差符合類圓形條件（同時相容小孔掃描雜訊與大孔比例精度）
    const maxAllowedErr = Math.max(0.24, fit.r * 0.08)
    const rmsAllowedErr = Math.max(0.11, fit.r * 0.04)
    if (fit.maxErr > maxAllowedErr || fit.rmsErr > rmsAllowedErr) continue

    // 確認 8 個方位象限至少覆蓋 7 個（避免 C 形或壓扁輪廓誤判）
    let octantMask = 0
    for (const p of samples) {
      const ang = Math.atan2(p.y - fit.cy, p.x - fit.cx)
      const oct = Math.floor((((ang + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2)) * 8) & 7
      octantMask |= 1 << oct
    }
    let octCount = 0
    for (let b = 0; b < 8; b++) if (octantMask & (1 << b)) octCount++
    if (octCount < 7) continue

    const ids = loop.map((e) => e.id).sort((a, b) => a - b)
    const match = matchMetricStandardHole(diameter)
    found.push({
      id: `l:${ids[0]}:${ids.length}`,
      entityIds: ids,
      isCircleEntity: false,
      cx: fit.cx,
      cy: fit.cy,
      r: fit.r,
      diameterMm: diameter,
      rmsErrMm: fit.rmsErr,
      maxErrMm: fit.maxErr,
      suggestion: match?.suggestion ?? null,
      suggestionDeltaMm: match?.deltaMm ?? null,
      alreadySnapped: false,
    })
  }

  // 依由上而下（Y 遞減，2 mm 容許同列）、由左而右（X 遞增）排序並賦予 H1, H2, ...
  found.sort((a, b) => {
    if (Math.abs(a.cy - b.cy) > 2.0) return b.cy - a.cy
    return a.cx - b.cx
  })

  return found.map((h, i) => ({ ...h, label: `H${i + 1}` }))
}

/** 將指定孔位集合歸整為精準公制標準圓（CircleEntity2D），匯出 DXF 時即為標準 CIRCLE */
export function snapHolesToMetricCircles(
  entities: readonly SectionEntity2D[],
  holes: readonly DetectedHole[],
  targetHoleIds: ReadonlySet<string>,
): { entities: SectionEntity2D[]; snappedCount: number } {
  const removeIds = new Set<number>()
  const added: CircleEntity2D[] = []

  for (const h of holes) {
    if (!targetHoleIds.has(h.id)) continue
    if (!h.suggestion || h.alreadySnapped) continue
    for (const eid of h.entityIds) removeIds.add(eid)
    added.push({
      id: allocEntityId(),
      kind: 'circle',
      cx: h.cx,
      cy: h.cy,
      r: h.suggestion.diameterMm / 2,
    })
  }

  if (added.length === 0) {
    return { entities: cloneEntities(entities), snappedCount: 0 }
  }

  const next = entities.filter((e) => !removeIds.has(e.id)).map((e) => ({ ...e }))
  next.push(...added)
  return { entities: next, snappedCount: added.length }
}

// ============================================================================
// 2. 孔距整數化偵測、一鍵微調對齊與圓周陣列（BCD）偵測
// ============================================================================

/** 偵測落在 0.5 / 1.0 mm 整數倍 ±0.15 mm 內的孔心距，並透過 MST + 正交邊精簡顯示避免畫面雜亂 */
export function detectHoleDistances(holes: readonly DetectedHole[]): HoleDistancePair[] {
  const k = holes.length
  if (k < 2) return []

  interface RawPair {
    i: number
    j: number
    measured: number
    target: number
    delta: number
    axisAligned: boolean
  }

  const allQualifying: RawPair[] = []
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const dx = holes[j].cx - holes[i].cx
      const dy = holes[j].cy - holes[i].cy
      const dist = Math.hypot(dx, dy)
      if (dist < 2.0) continue
      const target = Math.round(dist * 2) / 2
      const delta = dist - target
      if (Math.abs(delta) > PITCH_SNAP_TOL_MM) continue
      const ang = Math.atan2(Math.abs(dy), Math.abs(dx))
      const axisAligned = ang < (3.5 * Math.PI) / 180 || Math.abs(Math.PI / 2 - ang) < (3.5 * Math.PI) / 180
      allQualifying.push({ i, j, measured: dist, target, delta, axisAligned })
    }
  }

  if (allQualifying.length === 0) return []

  // 若符合條件的孔對數較少（<= 6），全部保留；否則取 MST + 水平／垂直相鄰邊，避免對角線過度重疊
  let picked: RawPair[]
  if (allQualifying.length <= 6) {
    picked = [...allQualifying].sort((a, b) => a.measured - b.measured)
  } else {
    const sorted = [...allQualifying].sort((a, b) => {
      if (a.axisAligned !== b.axisAligned) return a.axisAligned ? -1 : 1
      return a.measured - b.measured
    })
    const parent = Array.from({ length: k }, (_, i) => i)
    const find = (x: number): number => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]]
        x = parent[x]
      }
      return x
    }
    const kept: RawPair[] = []
    const usedKey = new Set<string>()
    const keyOf = (i: number, j: number) => `${i}:${j}`

    // 第一輪：Kruskal 最小生成樹（優先正交邊與較短邊）
    for (const p of sorted) {
      const ra = find(p.i)
      const rb = find(p.j)
      if (ra !== rb) {
        parent[rb] = ra
        kept.push(p)
        usedKey.add(keyOf(p.i, p.j))
      }
    }
    // 第二輪：補入額外短距正交邊（例如矩形四孔封閉的第四條邊），總數上限 12 條
    for (const p of sorted) {
      if (kept.length >= 12) break
      if (usedKey.has(keyOf(p.i, p.j))) continue
      if (p.axisAligned) {
        // 排除與中間點幾乎共線的跨孔重複尺寸
        const collinearMid = holes.some((mid, idx) => {
          if (idx === p.i || idx === p.j) return false
          const d1 = Math.hypot(mid.cx - holes[p.i].cx, mid.cy - holes[p.i].cy)
          const d2 = Math.hypot(mid.cx - holes[p.j].cx, mid.cy - holes[p.j].cy)
          return Math.abs(d1 + d2 - p.measured) < 0.25
        })
        if (!collinearMid) {
          kept.push(p)
          usedKey.add(keyOf(p.i, p.j))
        }
      }
    }
    picked = kept.sort((a, b) => a.measured - b.measured)
  }

  return picked.map((p) => {
    const a = holes[p.i]
    const b = holes[p.j]
    return {
      id: `${a.id}|${b.id}`,
      holeAId: a.id,
      holeBId: b.id,
      labelA: a.label,
      labelB: b.label,
      ax: a.cx,
      ay: a.cy,
      bx: b.cx,
      by: b.cy,
      measuredMm: p.measured,
      targetMm: p.target,
      deltaMm: p.delta,
      alreadyAligned: Math.abs(p.delta) < 0.005,
    }
  })
}

/**
 * 一鍵微調對齊孔距：
 * 保持整體孔群質心不漂移，以阻尼彈簧鬆弛求解各孔新圓心座標，
 * 再將每個孔所屬的實體（圓或未簡化迴路）做剛體平移。
 */
export function alignHoleDistances(
  entities: readonly SectionEntity2D[],
  holes: readonly DetectedHole[],
  pairs: readonly HoleDistancePair[],
): { entities: SectionEntity2D[]; adjustedHoles: number } {
  const activePairs = pairs.filter((p) => !p.alreadyAligned)
  if (activePairs.length === 0) {
    return { entities: cloneEntities(entities), adjustedHoles: 0 }
  }

  const idxById = new Map<string, number>()
  holes.forEach((h, i) => idxById.set(h.id, i))

  const pos = holes.map((h) => ({ x: h.cx, y: h.cy }))
  const orig = holes.map((h) => ({ x: h.cx, y: h.cy }))
  const edges = activePairs
    .map((p) => ({
      i: idxById.get(p.holeAId) ?? -1,
      j: idxById.get(p.holeBId) ?? -1,
      target: p.targetMm,
    }))
    .filter((e) => e.i >= 0 && e.j >= 0)

  if (edges.length === 0) {
    return { entities: cloneEntities(entities), adjustedHoles: 0 }
  }

  // 記錄參與孔位的初始質心，迭代後固定質心避免整體偏移
  const touched = new Set<number>()
  for (const e of edges) {
    touched.add(e.i)
    touched.add(e.j)
  }
  const touchedArr = Array.from(touched)
  let initCx = 0
  let initCy = 0
  for (const idx of touchedArr) {
    initCx += orig[idx].x
    initCy += orig[idx].y
  }
  initCx /= touchedArr.length
  initCy /= touchedArr.length

  const MAX_SHIFT = 0.25
  for (let iter = 0; iter < 50; iter++) {
    let maxStep = 0
    for (const e of edges) {
      const a = pos[e.i]
      const b = pos[e.j]
      const dx = b.x - a.x
      const dy = b.y - a.y
      const dist = Math.hypot(dx, dy)
      if (dist < EPS) continue
      const diff = dist - e.target
      const move = 0.45 * 0.5 * diff
      const ux = dx / dist
      const uy = dy / dist
      a.x += ux * move
      a.y += uy * move
      b.x -= ux * move
      b.y -= uy * move
      if (Math.abs(move) > maxStep) maxStep = Math.abs(move)
    }
    // 回拉質心並限制單孔最大微調幅度
    let curCx = 0
    let curCy = 0
    for (const idx of touchedArr) {
      curCx += pos[idx].x
      curCy += pos[idx].y
    }
    curCx /= touchedArr.length
    curCy /= touchedArr.length
    const shiftX = initCx - curCx
    const shiftY = initCy - curCy
    for (const idx of touchedArr) {
      pos[idx].x += shiftX
      pos[idx].y += shiftY
      const ox = pos[idx].x - orig[idx].x
      const oy = pos[idx].y - orig[idx].y
      const r = Math.hypot(ox, oy)
      if (r > MAX_SHIFT) {
        pos[idx].x = orig[idx].x + (ox * MAX_SHIFT) / r
        pos[idx].y = orig[idx].y + (oy * MAX_SHIFT) / r
      }
    }
    if (maxStep < 1e-5) break
  }

  // 建立 entityId -> (dx, dy) 位移表；若目標孔位尚未歸整為 CIRCLE，直接將整圈原始碎線段替換為乾淨標準圓
  const shiftByEntityId = new Map<number, Vec2D>()
  const removeIds = new Set<number>()
  const addedCircles: CircleEntity2D[] = []
  let adjustedHoles = 0
  for (let i = 0; i < holes.length; i++) {
    const dx = pos[i].x - orig[i].x
    const dy = pos[i].y - orig[i].y
    if (Math.hypot(dx, dy) < 1e-4) continue
    adjustedHoles++
    const h = holes[i]
    if (!h.isCircleEntity) {
      for (const eid of h.entityIds) removeIds.add(eid)
      addedCircles.push({
        id: allocEntityId(),
        kind: 'circle',
        cx: pos[i].x,
        cy: pos[i].y,
        r: h.suggestion ? h.suggestion.diameterMm / 2 : h.r,
      })
    } else {
      for (const eid of h.entityIds) {
        shiftByEntityId.set(eid, { x: dx, y: dy })
      }
    }
  }

  if (adjustedHoles === 0) {
    return { entities: cloneEntities(entities), adjustedHoles: 0 }
  }

  const next: SectionEntity2D[] = entities
    .filter((e) => !removeIds.has(e.id))
    .map((e) => {
      const d = shiftByEntityId.get(e.id)
      if (!d) return { ...e }
      if (e.kind === 'line') {
        return { ...e, x1: e.x1 + d.x, y1: e.y1 + d.y, x2: e.x2 + d.x, y2: e.y2 + d.y }
      }
      return { ...e, cx: e.cx + d.x, cy: e.cy + d.y }
    })
  next.push(...addedCircles)

  return { entities: next, adjustedHoles }
}

/** 計算 3 點外接圓（若近乎共線則回傳 null） */
function circumcircle3(a: Vec2D, b: Vec2D, c: Vec2D): { cx: number; cy: number; r: number } | null {
  const ax = a.x
  const ay = a.y
  const bx = b.x
  const by = b.y
  const cx = c.x
  const cy = c.y
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
  if (Math.abs(d) < 1e-6) return null
  const a2 = ax * ax + ay * ay
  const b2 = bx * bx + by * by
  const c2 = cx * cx + cy * cy
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d
  const r = Math.hypot(ax - ux, ay - uy)
  if (!Number.isFinite(r) || r <= 0) return null
  return { cx: ux, cy: uy, r }
}

/**
 * 偵測圓周陣列（BCD）：
 * 將相近直徑（差異 <= 0.45 mm）的圓孔分群，在群內以三點共圓共識搜尋 3 孔以上
 * 圓心共圓且半徑誤差 < 0.25 mm 之分度圓（並排除近似共線假圓）。
 */
export function detectBoltCircles(holes: readonly DetectedHole[]): DetectedBcd[] {
  if (holes.length < 3) return []

  // 依直徑排序並切分為相近直徑群組
  const sorted = [...holes].sort((a, b) => a.diameterMm - b.diameterMm)
  const groups: DetectedHole[][] = []
  let current: DetectedHole[] = [sorted[0]]
  for (let i = 1; i < sorted.length; i++) {
    const anchor = current[0].diameterMm
    if (sorted[i].diameterMm - anchor <= 0.45) {
      current.push(sorted[i])
    } else {
      if (current.length >= 3) groups.push(current)
      current = [sorted[i]]
    }
  }
  if (current.length >= 3) groups.push(current)

  const bcds: DetectedBcd[] = []
  let bcdSeq = 1

  for (const group of groups) {
    let remaining = [...group]

    while (remaining.length >= 3) {
      const m = remaining.length
      const maxHoleR = Math.max(...remaining.map((h) => h.r))
      let bestInliers: DetectedHole[] = []
      let bestFit: CircleFitResult | null = null

      const evaluateCandidate = (cand: { cx: number; cy: number; r: number }) => {
        if (cand.r < maxHoleR * 1.4 || cand.r > 600) return
        const inliers = remaining.filter(
          (h) => Math.abs(Math.hypot(h.cx - cand.cx, h.cy - cand.cy) - cand.r) < BCD_RADIAL_TOL_MM,
        )
        if (inliers.length < 3) return
        // 必須大於現有最佳孔數，或同孔數但誤差更小
        if (inliers.length < bestInliers.length) return

        // 驗證非近共線：孔群最大弦長須 >= R（涵蓋角至少 60°），且 3 孔時避免大弧度假圓
        let maxChord = 0
        for (let p = 0; p < inliers.length; p++) {
          for (let q = p + 1; q < inliers.length; q++) {
            const d = Math.hypot(inliers[p].cx - inliers[q].cx, inliers[p].cy - inliers[q].cy)
            if (d > maxChord) maxChord = d
          }
        }
        const fit = fitCircleGeometric(inliers.map((h) => ({ x: h.cx, y: h.cy })))
        if (!fit) return
        if (fit.maxErr >= BCD_RADIAL_TOL_MM) return
        if (fit.r < maxHoleR * 1.4 || maxChord < fit.r * 1.05) return

        // 3 孔時額外驗證相鄰孔距不能過於懸殊或幾乎平直（避免隨意 3 孔皆誤報 BCD）
        if (inliers.length === 3) {
          const angles = inliers
            .map((h) => Math.atan2(h.cy - fit.cy, h.cx - fit.cx))
            .sort((a, b) => a - b)
          const gaps = [
            angles[1] - angles[0],
            angles[2] - angles[1],
            angles[0] + Math.PI * 2 - angles[2],
          ].sort((a, b) => a - b)
          // 若最小夾角與次小夾角過於失衡（非等分陣列如 120°/120°/120° 或 90°/90°/180° 或 60°/60°/240°）則略過
          if (gaps[0] < (28 * Math.PI) / 180) return
          const ratio = gaps[1] / Math.max(gaps[0], 1e-4)
          const regularLike = Math.abs(ratio - 1) < 0.14 || Math.abs(ratio - 2) < 0.18
          if (!regularLike) return
        }

        if (
          inliers.length > bestInliers.length ||
          (inliers.length === bestInliers.length && (!bestFit || fit.rmsErr < bestFit.rmsErr))
        ) {
          bestInliers = inliers
          bestFit = fit
        }
      }

      if (m <= 16) {
        for (let a = 0; a < m; a++) {
          for (let b = a + 1; b < m; b++) {
            for (let c = b + 1; c < m; c++) {
              const cc = circumcircle3(
                { x: remaining[a].cx, y: remaining[a].cy },
                { x: remaining[b].cx, y: remaining[b].cy },
                { x: remaining[c].cx, y: remaining[c].cy },
              )
              if (cc) evaluateCandidate(cc)
            }
          }
        }
      } else {
        // 孔數 > 16 時先全體擬合，再抽樣三元組
        const full = fitCircleGeometric(remaining.map((h) => ({ x: h.cx, y: h.cy })))
        if (full) evaluateCandidate(full)
        for (let a = 0; a < m; a++) {
          const b = (a + Math.floor(m / 3)) % m
          const c = (a + Math.floor((2 * m) / 3)) % m
          if (a === b || b === c || a === c) continue
          const cc = circumcircle3(
            { x: remaining[a].cx, y: remaining[a].cy },
            { x: remaining[b].cx, y: remaining[b].cy },
            { x: remaining[c].cx, y: remaining[c].cy },
          )
          if (cc) evaluateCandidate(cc)
        }
      }

      if (!bestFit || bestInliers.length < 3) break
      const acceptedFit: CircleFitResult = bestFit

      const bcdDiameter = acceptedFit.r * 2
      const nearestHalf = Math.round(bcdDiameter * 2) / 2
      const nominalDiameterMm = Math.abs(bcdDiameter - nearestHalf) <= 0.25 ? nearestHalf : null
      const avgHoleDiameterMm = bestInliers.reduce((s, h) => s + h.diameterMm, 0) / bestInliers.length

      bcds.push({
        id: `bcd-${bcdSeq++}`,
        cx: acceptedFit.cx,
        cy: acceptedFit.cy,
        radiusMm: acceptedFit.r,
        diameterMm: bcdDiameter,
        nominalDiameterMm,
        holeIds: bestInliers.map((h) => h.id),
        holeLabels: bestInliers.map((h) => h.label),
        count: bestInliers.length,
        avgHoleDiameterMm,
        maxRadialErrMm: acceptedFit.maxErr,
      })

      const used = new Set(bestInliers.map((h) => h.id))
      remaining = remaining.filter((h) => !used.has(h.id))
    }
  }

  return bcds
}

/** 一次執行模組 2 完整智慧歸整分析 */
export function analyzeSmartSnap(entities: readonly SectionEntity2D[]): SmartSnapAnalysis {
  const holes = detectCircularHoles(entities)
  const suggestedHoles = holes.filter((h) => h.suggestion !== null)
  const distancePairs = detectHoleDistances(holes)
  const bcds = detectBoltCircles(holes)
  return { holes, suggestedHoles, distancePairs, bcds }
}

// ============================================================================
// 3. 擬合誤差紅黃綠著色（2D 空間雜湊網格加速最近距離計算）
// ============================================================================

export interface RawSectionReference {
  segments: { x1: number; y1: number; x2: number; y2: number }[]
  points: Vec2D[]
  cellSize: number
  segGrid: Map<string, number[]>
}

function pointToSegDist2D(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1
  const dy = y2 - y1
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-12) return Math.hypot(px - x1, py - y1)
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq))
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

function insertSegmentIntoGrid(
  grid: Map<string, number[]>,
  cellSize: number,
  segIdx: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bboxLimit = 400,
) {
  const minGx = Math.floor(Math.min(x1, x2) / cellSize)
  const maxGx = Math.floor(Math.max(x1, x2) / cellSize)
  const minGy = Math.floor(Math.min(y1, y2) / cellSize)
  const maxGy = Math.floor(Math.max(y1, y2) / cellSize)
  if ((maxGx - minGx + 1) * (maxGy - minGy + 1) > bboxLimit) {
    const len = Math.hypot(x2 - x1, y2 - y1)
    const steps = Math.max(64, Math.ceil(len / (cellSize * 0.5)))
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const gx = Math.floor((x1 + (x2 - x1) * t) / cellSize)
      const gy = Math.floor((y1 + (y2 - y1) * t) / cellSize)
      const k = `${gx},${gy}`
      const bucket = grid.get(k)
      if (bucket) {
        if (bucket[bucket.length - 1] !== segIdx) bucket.push(segIdx)
      } else {
        grid.set(k, [segIdx])
      }
    }
    return
  }
  for (let gx = minGx; gx <= maxGx; gx++) {
    for (let gy = minGy; gy <= maxGy; gy++) {
      const k = `${gx},${gy}`
      const bucket = grid.get(k)
      if (bucket) bucket.push(segIdx)
      else grid.set(k, [segIdx])
    }
  }
}

/**
 * 從 2D 基準實體集合（與畫布座標系 100% 一致）建立空間雜湊索引，供點到線段最短距離查詢。
 */
export function buildBaselineReference(baselineEntities: readonly SectionEntity2D[]): RawSectionReference {
  const cellSize = 0.3
  const segGrid = new Map<string, number[]>()
  const segments: { x1: number; y1: number; x2: number; y2: number }[] = []
  const points: Vec2D[] = []

  const addSeg = (x1: number, y1: number, x2: number, y2: number) => {
    if (Math.hypot(x2 - x1, y2 - y1) <= EPS) return
    const idx = segments.length
    segments.push({ x1, y1, x2, y2 })
    insertSegmentIntoGrid(segGrid, cellSize, idx, x1, y1, x2, y2)
    points.push({ x: x1, y: y1 }, { x: x2, y: y2 })
  }

  for (const e of baselineEntities) {
    if (e.kind === 'line') {
      addSeg(e.x1, e.y1, e.x2, e.y2)
    } else if (e.kind === 'circle') {
      const steps = Math.max(36, Math.min(180, Math.ceil((2 * Math.PI * e.r) / 0.5)))
      for (let i = 0; i < steps; i++) {
        const a0 = (i / steps) * Math.PI * 2
        const a1 = ((i + 1) / steps) * Math.PI * 2
        addSeg(
          e.cx + e.r * Math.cos(a0),
          e.cy + e.r * Math.sin(a0),
          e.cx + e.r * Math.cos(a1),
          e.cy + e.r * Math.sin(a1),
        )
      }
    } else {
      const sweep = arcSweep(e)
      const arcLen = Math.abs(sweep) * e.r
      const steps = Math.max(8, Math.min(120, Math.ceil(arcLen / 0.5)))
      for (let i = 0; i < steps; i++) {
        const a0 = e.startAngle + (sweep * i) / steps
        const a1 = e.startAngle + (sweep * (i + 1)) / steps
        addSeg(
          e.cx + e.r * Math.cos(a0),
          e.cy + e.r * Math.sin(a0),
          e.cx + e.r * Math.cos(a1),
          e.cy + e.r * Math.sin(a1),
        )
      }
    }
  }

  return { segments, points, cellSize, segGrid }
}

/**
 * 從原始未簡化 Section 建立 2D 空間索引（與 extractSection2D 採用相同三軸 2D 座標映射）。
 */
export function buildRawSectionReference(sec: Section): RawSectionReference {
  return buildBaselineReference(extractSection2D(sec).entities)
}

/** 查詢 2D 點到原始未簡化剖面線段的最近距離（超過搜尋半徑 0.9 mm 即視為 > 0.9 mm 紅區） */
function nearestRawDistance(ref: RawSectionReference, x: number, y: number): number {
  if (ref.segments.length === 0) return 0
  const cs = ref.cellSize
  const gx = Math.floor(x / cs)
  const gy = Math.floor(y / cs)
  let best = 0.95

  // 依同心環擴展搜尋（ring 0..3 涵蓋 ±0.9 mm，涵蓋綠/黃/紅全門檻且極快）
  for (let ring = 0; ring <= 3; ring++) {
    if (ring > 0 && best < (ring - 0.5) * cs) break
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        if (ring > 0 && Math.abs(dx) !== ring && Math.abs(dy) !== ring) continue
        const bucket = ref.segGrid.get(`${gx + dx},${gy + dy}`)
        if (!bucket) continue
        for (const si of bucket) {
          const s = ref.segments[si]
          const d = pointToSegDist2D(x, y, s.x1, s.y1, s.x2, s.y2)
          if (d < best) best = d
        }
      }
    }
  }
  return best
}

export function classifyDeviation(errMm: number): DeviationBand {
  if (errMm < DEV_GREEN_MAX_MM) return 'green'
  if (errMm <= DEV_YELLOW_MAX_MM) return 'yellow'
  return 'red'
}

export const DEVIATION_COLORS: Record<DeviationBand, string> = {
  green: '#22c55e',
  yellow: '#eab308',
  red: '#ef4444',
}

/**
 * 計算目前 2D 幾何實體相對於「原始未簡化剖面」的紅黃綠誤差分佈：
 * - 正向：將每條線段／圓弧／圓切分為微段，測量中點與端點到原始未簡化剖面的最近距離。
 * - 反向：將鄰近的原始剖面點投影回目前微段（距離 < 0.6 mm），確保被簡化拉平的局部凸起／凹陷也能如實顯紅／黃。
 */
export function computeFittingDeviations(
  entities: readonly SectionEntity2D[],
  rawRef: RawSectionReference,
): DeviationAnalysis {
  const byEntityId = new Map<number, EntityDeviationVisual>()
  if (entities.length === 0 || rawRef.segments.length === 0) {
    return {
      byEntityId,
      greenCount: 0,
      yellowCount: 0,
      redCount: 0,
      totalSegments: 0,
      maxErrMm: 0,
      meanErrMm: 0,
    }
  }

  // 1. 將每個實體拆解為微段並計算正向最近距離
  interface FlatSegRef {
    entityId: number
    seg: DeviationSegment
  }
  const allSegs: FlatSegRef[] = []
  const segCellSize = 0.6
  const curSegGrid = new Map<string, number[]>()

  const registerCurSeg = (flatIdx: number, s: DeviationSegment) => {
    insertSegmentIntoGrid(curSegGrid, segCellSize, flatIdx, s.x1, s.y1, s.x2, s.y2, 120)
  }

  for (const e of entities) {
    const segs: DeviationSegment[] = []
    if (e.kind === 'line') {
      const len = Math.hypot(e.x2 - e.x1, e.y2 - e.y1)
      const chunks = Math.max(1, Math.min(28, Math.ceil(len / 1.5)))
      for (let i = 0; i < chunks; i++) {
        const t0 = i / chunks
        const t1 = (i + 1) / chunks
        const x1 = e.x1 + (e.x2 - e.x1) * t0
        const y1 = e.y1 + (e.y2 - e.y1) * t0
        const x2 = e.x1 + (e.x2 - e.x1) * t1
        const y2 = e.y1 + (e.y2 - e.y1) * t1
        const mx = (x1 + x2) * 0.5
        const my = (y1 + y2) * 0.5
        const errMm = Math.max(
          nearestRawDistance(rawRef, mx, my),
          nearestRawDistance(rawRef, x1, y1),
          nearestRawDistance(rawRef, x2, y2),
        )
        const seg: DeviationSegment = { x1, y1, x2, y2, errMm, band: classifyDeviation(errMm) }
        const flatIdx = allSegs.length
        allSegs.push({ entityId: e.id, seg })
        registerCurSeg(flatIdx, seg)
        segs.push(seg)
      }
    } else if (e.kind === 'circle') {
      const chunks = Math.max(24, Math.min(48, Math.ceil((2 * Math.PI * e.r) / 0.8)))
      for (let i = 0; i < chunks; i++) {
        const a0 = (i / chunks) * Math.PI * 2
        const a1 = ((i + 1) / chunks) * Math.PI * 2
        const am = (a0 + a1) * 0.5
        const x1 = e.cx + e.r * Math.cos(a0)
        const y1 = e.cy + e.r * Math.sin(a0)
        const x2 = e.cx + e.r * Math.cos(a1)
        const y2 = e.cy + e.r * Math.sin(a1)
        const mx = e.cx + e.r * Math.cos(am)
        const my = e.cy + e.r * Math.sin(am)
        const errMm = nearestRawDistance(rawRef, mx, my)
        const seg: DeviationSegment = { x1, y1, x2, y2, errMm, band: classifyDeviation(errMm) }
        const flatIdx = allSegs.length
        allSegs.push({ entityId: e.id, seg })
        registerCurSeg(flatIdx, seg)
        segs.push(seg)
      }
    } else {
      const sweep = arcSweep(e)
      const arcLen = Math.abs(sweep) * e.r
      const chunks = Math.max(6, Math.min(36, Math.ceil(arcLen / 0.9)))
      for (let i = 0; i < chunks; i++) {
        const a0 = e.startAngle + (sweep * i) / chunks
        const a1 = e.startAngle + (sweep * (i + 1)) / chunks
        const am = (a0 + a1) * 0.5
        const x1 = e.cx + e.r * Math.cos(a0)
        const y1 = e.cy + e.r * Math.sin(a0)
        const x2 = e.cx + e.r * Math.cos(a1)
        const y2 = e.cy + e.r * Math.sin(a1)
        const mx = e.cx + e.r * Math.cos(am)
        const my = e.cy + e.r * Math.sin(am)
        const errMm = nearestRawDistance(rawRef, mx, my)
        const seg: DeviationSegment = { x1, y1, x2, y2, errMm, band: classifyDeviation(errMm) }
        const flatIdx = allSegs.length
        allSegs.push({ entityId: e.id, seg })
        registerCurSeg(flatIdx, seg)
        segs.push(seg)
      }
    }

    byEntityId.set(e.id, { entityId: e.id, segments: segs, maxErrMm: 0, band: 'green' })
  }

  // 2. 反向投影：將原始未簡化剖面點比對至鄰近目前微段（0.6 mm 內），捕捉被簡化削平的凸起或凹陷
  const reverseCap = 0.6
  for (const p of rawRef.points) {
    const gx = Math.floor(p.x / segCellSize)
    const gy = Math.floor(p.y / segCellSize)
    let bestIdx = -1
    let bestDist = reverseCap
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = curSegGrid.get(`${gx + dx},${gy + dy}`)
        if (!bucket) continue
        for (const fi of bucket) {
          const s = allSegs[fi].seg
          const d = pointToSegDist2D(p.x, p.y, s.x1, s.y1, s.x2, s.y2)
          if (d < bestDist) {
            bestDist = d
            bestIdx = fi
          }
        }
      }
    }
    if (bestIdx >= 0) {
      const seg = allSegs[bestIdx].seg
      if (bestDist > seg.errMm) {
        seg.errMm = bestDist
        seg.band = classifyDeviation(bestDist)
      }
    }
  }

  // 3. 彙整每個實體與全域統計
  let greenCount = 0
  let yellowCount = 0
  let redCount = 0
  let maxErrMm = 0
  let sumErr = 0

  for (const vis of byEntityId.values()) {
    let entMax = 0
    for (const s of vis.segments) {
      if (s.errMm < 1e-9) s.errMm = 0
      if (s.errMm > entMax) entMax = s.errMm
      if (s.errMm > maxErrMm) maxErrMm = s.errMm
      sumErr += s.errMm
      if (s.band === 'green') greenCount++
      else if (s.band === 'yellow') yellowCount++
      else redCount++
    }
    vis.maxErrMm = entMax
    vis.band = classifyDeviation(entMax)
  }

  const totalSegments = greenCount + yellowCount + redCount
  return {
    byEntityId,
    greenCount,
    yellowCount,
    redCount,
    totalSegments,
    maxErrMm,
    meanErrMm: totalSegments > 0 ? sumErr / totalSegments : 0,
  }
}
