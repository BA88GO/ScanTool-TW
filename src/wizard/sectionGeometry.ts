// SPDX-License-Identifier: AGPL-3.0-only
// 獨立前端 2D 剖面幾何模型與修線演算法（不依賴 DOM、Three.js 或修改 src/core/）。
// 提供：從現有 Section 萃取世界座標對齊 2D 線段、開放端點偵測、自動橋接小缺口、
// Douglas-Peucker 簡化與圓弧／圓形歸整、角度正交吸附、孤立碎線清理與 DXF 圖層命名。

import type { Section } from '../state/sectionModel'
import { isShadow } from '../state/sectionModel'
import { t } from '../i18n'

export interface Vec2D {
  x: number
  y: number
}

export interface LineEntity2D {
  id: number
  kind: 'line'
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface ArcEntity2D {
  id: number
  kind: 'arc'
  cx: number
  cy: number
  r: number
  /** 起始角（弧度） */
  startAngle: number
  /** 終止角（弧度） */
  endAngle: number
  /** true 表示逆時針由 startAngle 掃至 endAngle；false 表示順時針 */
  ccw: boolean
}

export interface CircleEntity2D {
  id: number
  kind: 'circle'
  cx: number
  cy: number
  r: number
}

export type SectionEntity2D = LineEntity2D | ArcEntity2D | CircleEntity2D

export type SectionAxis = 'X' | 'Y' | 'Z'

export interface SectionAxisInfo {
  axis: SectionAxis
  /** 沿法向量軸之世界座標位置（單位 mm） */
  offset: number
  /** 對應 2D 局部座標所屬平面名稱 */
  planeLabel: 'YZ' | 'XZ' | 'XY'
}

export interface Section2DData {
  entities: SectionEntity2D[]
  /** 是否經過使用者於 2D 畫布細修 */
  edited: boolean
  /** 來源 cutKey，若底層剖面重新切割或重新擺正可偵測過期 */
  sourceCutKey: string
  /** 剖面法向量軸向（X / Y / Z） */
  axis?: SectionAxis
  /** 剖面沿法向量軸之位置（單位 mm） */
  offset?: number
}

export interface OpenEndpoint {
  id: string
  x: number
  y: number
  entityId: number
  which: 'start' | 'end'
}

export interface Bounds2D {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

const EPS = 1e-6
const ENDPOINT_MERGE_TOL = 0.05

let nextEntityId = 1
export function allocEntityId(): number {
  return nextEntityId++
}

export function cloneEntities(entities: readonly SectionEntity2D[]): SectionEntity2D[] {
  return entities.map((e) => ({ ...e }))
}

export function entityStartEnd(e: SectionEntity2D): { start: Vec2D; end: Vec2D } | null {
  if (e.kind === 'line') {
    return { start: { x: e.x1, y: e.y1 }, end: { x: e.x2, y: e.y2 } }
  }
  if (e.kind === 'arc') {
    return {
      start: { x: e.cx + e.r * Math.cos(e.startAngle), y: e.cy + e.r * Math.sin(e.startAngle) },
      end: { x: e.cx + e.r * Math.cos(e.endAngle), y: e.cy + e.r * Math.sin(e.endAngle) },
    }
  }
  return null
}

export function entityLength(e: SectionEntity2D): number {
  if (e.kind === 'line') return Math.hypot(e.x2 - e.x1, e.y2 - e.y1)
  if (e.kind === 'circle') return 2 * Math.PI * e.r
  return Math.abs(arcSweep(e)) * e.r
}

/** 回傳圓弧由 startAngle 到 endAngle 的有號掃角（ccw 為正，cw 為負），範圍 (0, 2π] */
export function arcSweep(e: ArcEntity2D): number {
  const twoPi = Math.PI * 2
  if (e.ccw) {
    let d = (e.endAngle - e.startAngle) % twoPi
    if (d <= EPS) d += twoPi
    return d
  }
  let d = (e.startAngle - e.endAngle) % twoPi
  if (d <= EPS) d += twoPi
  return -d
}

/** 計算單一 2D 實體的邊界框 */
export function entityBounds(e: SectionEntity2D): Bounds2D {
  if (e.kind === 'line') {
    return {
      minX: Math.min(e.x1, e.x2),
      minY: Math.min(e.y1, e.y2),
      maxX: Math.max(e.x1, e.x2),
      maxY: Math.max(e.y1, e.y2),
    }
  }
  if (e.kind === 'circle') {
    return { minX: e.cx - e.r, minY: e.cy - e.r, maxX: e.cx + e.r, maxY: e.cy + e.r }
  }
  // 圓弧：取起訖點與落於掃角內的四象限極值點
  const se = entityStartEnd(e)!
  let minX = Math.min(se.start.x, se.end.x)
  let maxX = Math.max(se.start.x, se.end.x)
  let minY = Math.min(se.start.y, se.end.y)
  let maxY = Math.max(se.start.y, se.end.y)
  const cardinals = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]
  for (const ang of cardinals) {
    if (angleOnArc(ang, e)) {
      const x = e.cx + e.r * Math.cos(ang)
      const y = e.cy + e.r * Math.sin(ang)
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  return { minX, minY, maxX, maxY }
}

export function angleOnArc(angle: number, arc: ArcEntity2D): boolean {
  const twoPi = Math.PI * 2
  const norm = (a: number) => ((a % twoPi) + twoPi) % twoPi
  const s = norm(arc.startAngle)
  const t = norm(angle)
  const sweep = arcSweep(arc)
  if (arc.ccw) {
    const dt = norm(t - s)
    return dt <= sweep + 1e-6
  }
  const dt = norm(s - t)
  return dt <= -sweep + 1e-6
}

export function computeBounds2D(entities: readonly SectionEntity2D[]): Bounds2D | null {
  if (entities.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const e of entities) {
    const b = entityBounds(e)
    if (b.minX < minX) minX = b.minX
    if (b.minY < minY) minY = b.minY
    if (b.maxX > maxX) maxX = b.maxX
    if (b.maxY > maxY) maxY = b.maxY
  }
  if (!Number.isFinite(minX)) return null
  return { minX, minY, maxX, maxY }
}

/** 判斷剖面所屬法向量軸向與世界位置（預設退回 Z 軸） */
export function sectionAxisInfo(sec: Section): SectionAxisInfo {
  const [nx, ny, nz] = sec.frame.normal
  if (Math.abs(nx) > 0.99) {
    return { axis: 'X', offset: sec.frame.origin[0], planeLabel: 'YZ' }
  }
  if (Math.abs(ny) > 0.99) {
    return { axis: 'Y', offset: sec.frame.origin[1], planeLabel: 'XZ' }
  }
  if (Math.abs(nz) > 0.99) {
    return { axis: 'Z', offset: sec.frame.origin[2], planeLabel: 'XY' }
  }
  return { axis: 'Z', offset: sec.frame.origin[2], planeLabel: 'XY' }
}

/**
 * 從現有 store 的 Section 萃取對齊該軸向局部 2D (u, v) 座標的線段：
 * - Z 軸（|normal.z| > 0.99）：(u, v) = (x, y)
 * - X 軸（|normal.x| > 0.99）：(u, v) = (y, z)
 * - Y 軸（|normal.y| > 0.99）：(u, v) = (x, z)
 * - 其他任意斜剖面：投影至其自身平面基底 (basisU, basisV)。
 */
export function extractSection2D(sec: Section): Section2DData {
  const cut = sec.cut
  const cutKey = sec.cutKey ?? ''
  const axisInfo = sectionAxisInfo(sec)
  if (!cut || cut.offsets.length < 2) {
    return {
      entities: [],
      edited: false,
      sourceCutKey: cutKey,
      axis: axisInfo.axis,
      offset: axisInfo.offset,
    }
  }

  const pts = cut.points
  const offsets = cut.offsets
  const [nx, ny, nz] = sec.frame.normal
  const isZ = Math.abs(nz) > 0.99
  const isX = Math.abs(nx) > 0.99
  const isY = Math.abs(ny) > 0.99
  const { origin, basisU, basisV } = sec.frame

  const to2D = (idx: number): Vec2D => {
    const x = pts[idx * 3]
    const y = pts[idx * 3 + 1]
    const z = pts[idx * 3 + 2]
    if (isZ) return { x, y }
    if (isX) return { x: y, y: z }
    if (isY) return { x, y: z }
    const dx = x - origin[0]
    const dy = y - origin[1]
    const dz = z - origin[2]
    return {
      x: dx * basisU[0] + dy * basisU[1] + dz * basisU[2],
      y: dx * basisV[0] + dy * basisV[1] + dz * basisV[2],
    }
  }

  const entities: SectionEntity2D[] = []
  const chainCount = offsets.length - 1
  for (let c = 0; c < chainCount; c++) {
    const from = offsets[c]
    const to = offsets[c + 1]
    if (to - from < 2) continue
    let prev = to2D(from)
    for (let i = from + 1; i < to; i++) {
      const cur = to2D(i)
      if (Math.hypot(cur.x - prev.x, cur.y - prev.y) > EPS) {
        entities.push({
          id: allocEntityId(),
          kind: 'line',
          x1: prev.x,
          y1: prev.y,
          x2: cur.x,
          y2: cur.y,
        })
        prev = cur
      }
    }
  }

  return {
    entities,
    edited: false,
    sourceCutKey: cutKey,
    axis: axisInfo.axis,
    offset: axisInfo.offset,
  }
}

/** 計算尚未進入細修編輯器之原始 Section 的線段數 */
export function rawSectionSegmentCount(sec: Section): number {
  const cut = sec.cut
  if (!cut || cut.offsets.length < 2) return 0
  let total = 0
  for (let c = 0; c < cut.offsets.length - 1; c++) {
    const len = cut.offsets[c + 1] - cut.offsets[c]
    if (len >= 2) total += len - 1
  }
  return total
}

/** 取得水平剖面的 Z 高度（單位 mm）；陰影輪廓或非水平剖面回傳 null */
export function sectionZHeight(sec: Section): number | null {
  if (isShadow(sec)) return null
  if (Math.abs(sec.frame.normal[2]) <= 0.99) return null
  return sec.frame.origin[2]
}

/** 依剖面屬性產生標準 CAD 圖層名稱（如 Z_12_5mm、X_0_0mm、Y_-18_0mm、SHADOW_OUTLINE） */
export function buildDxfLayerName(sec: Section): string {
  const [nx, ny, nz] = sec.frame.normal
  const isAxisAligned = Math.abs(nx) > 0.99 || Math.abs(ny) > 0.99 || Math.abs(nz) > 0.99
  const info = sectionAxisInfo(sec)

  if (isShadow(sec)) {
    return info.axis === 'Z' ? 'SHADOW_OUTLINE' : `SHADOW_${info.axis}_OUTLINE`
  }
  if (isAxisAligned) {
    const rounded = Math.round(info.offset * 100) / 100
    const normalized = Math.abs(rounded) < 1e-6 ? 0 : rounded
    const text =
      Math.abs(normalized * 10 - Math.round(normalized * 10)) < 1e-4
        ? normalized.toFixed(1)
        : normalized.toFixed(2)
    // units-ok: DXF layer naming standard always encodes mm offset
    return `${info.axis}_${text.replace('.', '_')}mm`
  }
  const clean = sec.name
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return clean || `SECTION_${sec.id}`
}

// ============================================================================
// 空間端點聚合與開放端點偵測
// ============================================================================

interface EndpointRef {
  entityId: number
  which: 'start' | 'end'
  x: number
  y: number
}

interface EndpointCluster {
  x: number
  y: number
  refs: EndpointRef[]
}

function clusterEndpoints(entities: readonly SectionEntity2D[], tol = ENDPOINT_MERGE_TOL): EndpointCluster[] {
  const cellSize = Math.max(tol * 2, 1e-3)
  const grid = new Map<string, number[]>()
  const clusters: EndpointCluster[] = []
  const keyOf = (cx: number, cy: number) => `${cx},${cy}`

  const addPoint = (ref: EndpointRef) => {
    const gx = Math.floor(ref.x / cellSize)
    const gy = Math.floor(ref.y / cellSize)
    let bestIdx = -1
    let bestDist = tol
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(keyOf(gx + dx, gy + dy))
        if (!bucket) continue
        for (const ci of bucket) {
          const cl = clusters[ci]
          const d = Math.hypot(cl.x - ref.x, cl.y - ref.y)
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
      cl.x = (cl.x * n + ref.x) / (n + 1)
      cl.y = (cl.y * n + ref.y) / (n + 1)
      cl.refs.push(ref)
    } else {
      const idx = clusters.length
      clusters.push({ x: ref.x, y: ref.y, refs: [ref] })
      const k = keyOf(gx, gy)
      const bucket = grid.get(k)
      if (bucket) bucket.push(idx)
      else grid.set(k, [idx])
    }
  }

  for (const e of entities) {
    const se = entityStartEnd(e)
    if (!se) continue
    addPoint({ entityId: e.id, which: 'start', x: se.start.x, y: se.start.y })
    addPoint({ entityId: e.id, which: 'end', x: se.end.x, y: se.end.y })
  }
  return clusters
}

/** 找出所有未閉合（度數為 1）的開放端點 */
export function findOpenEndpoints(
  entities: readonly SectionEntity2D[],
  tol = ENDPOINT_MERGE_TOL,
): OpenEndpoint[] {
  const clusters = clusterEndpoints(entities, tol)
  const open: OpenEndpoint[] = []
  for (const cl of clusters) {
    if (cl.refs.length === 1) {
      const r = cl.refs[0]
      open.push({
        id: `${r.entityId}:${r.which}`,
        x: r.x,
        y: r.y,
        entityId: r.entityId,
        which: r.which,
      })
    }
  }
  return open
}

/**
 * 自動橋接小缺口：以最近距離貪婪配對距離 <= maxGapMm 的開放端點，
 * 避免將單一孤立線段的兩端首尾自連。
 */
export function autoBridgeSmallGaps(
  entities: readonly SectionEntity2D[],
  maxGapMm: number,
  tol = ENDPOINT_MERGE_TOL,
): { entities: SectionEntity2D[]; added: number } {
  const open = findOpenEndpoints(entities, tol)
  if (open.length < 2 || maxGapMm <= 0) {
    return { entities: cloneEntities(entities), added: 0 }
  }

  const pairs: { i: number; j: number; dist: number }[] = []
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      // 不可將同一單一線段的起訖點自連成重疊零面積雙線
      if (open[i].entityId === open[j].entityId) continue
      const d = Math.hypot(open[i].x - open[j].x, open[i].y - open[j].y)
      if (d > EPS && d <= maxGapMm) {
        pairs.push({ i, j, dist: d })
      }
    }
  }
  pairs.sort((a, b) => a.dist - b.dist)

  const used = new Set<number>()
  const out = cloneEntities(entities)
  let added = 0
  for (const p of pairs) {
    if (used.has(p.i) || used.has(p.j)) continue
    used.add(p.i)
    used.add(p.j)
    out.push({
      id: allocEntityId(),
      kind: 'line',
      x1: open[p.i].x,
      y1: open[p.i].y,
      x2: open[p.j].x,
      y2: open[p.j].y,
    })
    added++
  }
  return { entities: out, added }
}

// ============================================================================
// 連通鏈追蹤（供雙擊選取整條輪廓、移除孤立碎線、簡化與淨化使用）
// ============================================================================

/** 找出與指定 entityId 連通的所有實體 ID（BFS） */
export function findConnectedComponentIds(
  entities: readonly SectionEntity2D[],
  seedId: number,
  tol = ENDPOINT_MERGE_TOL,
): Set<number> {
  const adj = new Map<number, Set<number>>()
  for (const e of entities) adj.set(e.id, new Set())
  const clusters = clusterEndpoints(entities, tol)
  for (const cl of clusters) {
    if (cl.refs.length < 2) continue
    for (let i = 0; i < cl.refs.length; i++) {
      for (let j = i + 1; j < cl.refs.length; j++) {
        adj.get(cl.refs[i].entityId)?.add(cl.refs[j].entityId)
        adj.get(cl.refs[j].entityId)?.add(cl.refs[i].entityId)
      }
    }
  }
  const visited = new Set<number>()
  if (!adj.has(seedId)) return visited
  const queue = [seedId]
  visited.add(seedId)
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const nb of adj.get(cur) ?? []) {
      if (!visited.has(nb)) {
        visited.add(nb)
        queue.push(nb)
      }
    }
  }
  return visited
}

/** 刪除總長度小於 minChainLengthMm 的孤立短碎線連通群 */
export function removeShortFragments(
  entities: readonly SectionEntity2D[],
  minChainLengthMm: number,
  tol = ENDPOINT_MERGE_TOL,
): { entities: SectionEntity2D[]; removed: number } {
  const byId = new Map(entities.map((e) => [e.id, e]))
  const visited = new Set<number>()
  const doomed = new Set<number>()

  for (const e of entities) {
    if (visited.has(e.id)) continue
    if (e.kind === 'circle') {
      visited.add(e.id)
      if (entityLength(e) < minChainLengthMm) doomed.add(e.id)
      continue
    }
    const comp = findConnectedComponentIds(entities, e.id, tol)
    let totalLen = 0
    for (const id of comp) {
      visited.add(id)
      const ent = byId.get(id)
      if (ent) totalLen += entityLength(ent)
    }
    if (totalLen < minChainLengthMm) {
      for (const id of comp) doomed.add(id)
    }
  }

  if (doomed.size === 0) return { entities: cloneEntities(entities), removed: 0 }
  return {
    entities: entities.filter((e) => !doomed.has(e.id)).map((e) => ({ ...e })),
    removed: doomed.size,
  }
}

// ============================================================================
// 折線串接、Douglas-Peucker 簡化與圓弧／圓形歸整
// ============================================================================

export interface PolylineChain {
  points: Vec2D[]
  closed: boolean
}

function polylineArcLength(pts: readonly Vec2D[]): number {
  let len = 0
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  }
  return len
}

/**
 * 僅針對開放折線的「真正端點」進行漸進式縫合與閉合（絕不干擾折線內部短邊頂點）：
 * - 先優先接合距離 <= 1e-4 mm 的分岔共點（兩條長鏈優先互接，避免誤接短毛刺）。
 * - 再依最近距離縫合小缺口（<= maxGapMm），並在首尾距離 <= closeTol 時標記為閉合迴路。
 */
export function stitchPolylineChains(
  chains: readonly PolylineChain[],
  maxGapMm: number,
  maxSelfCloseGapMm = maxGapMm,
): PolylineChain[] {
  const closedOut: PolylineChain[] = []
  const openPts: Vec2D[][] = []
  const openLens: number[] = []

  for (const ch of chains) {
    if (ch.closed) {
      closedOut.push({ points: ch.points.map((p) => ({ ...p })), closed: true })
    } else if (ch.points.length >= 2) {
      const pts = ch.points.map((p) => ({ ...p }))
      openPts.push(pts)
      openLens.push(polylineArcLength(pts))
    }
  }

  const closeOpenAt = (idx: number) => {
    const pts = openPts[idx]
    const first = pts[0]
    const last = pts[pts.length - 1]
    if (Math.hypot(last.x - first.x, last.y - first.y) > 1e-9) {
      pts.push({ ...first })
    } else {
      pts[pts.length - 1] = { ...first }
    }
    closedOut.push({ points: pts, closed: true })
    openPts.splice(idx, 1)
    openLens.splice(idx, 1)
  }

  const EXACT_TOL = 1e-4

  while (openPts.length > 0) {
    // 尋找最佳跨鏈接合候選
    let bestJoin: {
      i: number
      j: number
      revA: boolean
      revB: boolean
      dist: number
      exact: boolean
      minLen: number
    } | null = null

    for (let i = 0; i < openPts.length; i++) {
      const a = openPts[i]
      const aS = a[0]
      const aE = a[a.length - 1]
      const lenA = openLens[i]
      for (let j = i + 1; j < openPts.length; j++) {
        const b = openPts[j]
        const bS = b[0]
        const bE = b[b.length - 1]
        const lenB = openLens[j]

        const combos: [number, boolean, boolean][] = [
          [Math.hypot(aE.x - bS.x, aE.y - bS.y), false, false],
          [Math.hypot(aE.x - bE.x, aE.y - bE.y), false, true],
          [Math.hypot(aS.x - bS.x, aS.y - bS.y), true, false],
          [Math.hypot(aS.x - bE.x, aS.y - bE.y), true, true],
        ]

        let bestD = Infinity
        let bestRevA = false
        let bestRevB = false
        for (const [d, rA, rB] of combos) {
          if (d < bestD) {
            bestD = d
            bestRevA = rA
            bestRevB = rB
          }
        }
        if (bestD > maxGapMm) continue

        const exact = bestD <= EXACT_TOL
        const minLen = Math.min(lenA, lenB)
        if (!bestJoin) {
          bestJoin = { i, j, revA: bestRevA, revB: bestRevB, dist: bestD, exact, minLen }
        } else if (exact && !bestJoin.exact) {
          bestJoin = { i, j, revA: bestRevA, revB: bestRevB, dist: bestD, exact, minLen }
        } else if (exact && bestJoin.exact) {
          if (minLen > bestJoin.minLen + 1e-6 || (Math.abs(minLen - bestJoin.minLen) <= 1e-6 && bestD < bestJoin.dist)) {
            bestJoin = { i, j, revA: bestRevA, revB: bestRevB, dist: bestD, exact, minLen }
          }
        } else if (!exact && !bestJoin.exact && bestD < bestJoin.dist) {
          bestJoin = { i, j, revA: bestRevA, revB: bestRevB, dist: bestD, exact, minLen }
        }
      }
    }

    // 尋找最佳自閉合候選（首尾相近且折線至少 3 點）
    let bestClose: { idx: number; dist: number; exact: boolean; len: number } | null = null
    for (let i = 0; i < openPts.length; i++) {
      const pts = openPts[i]
      if (pts.length < 3) continue
      const d = Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y)
      if (d > maxSelfCloseGapMm) continue
      // 避免把幾乎是直線的短折線強行折成零面積閉合環
      if (openLens[i] <= Math.max(d * 2.2, EPS)) continue
      const exact = d <= EXACT_TOL
      if (!bestClose) {
        bestClose = { idx: i, dist: d, exact, len: openLens[i] }
      } else if (exact && !bestClose.exact) {
        bestClose = { idx: i, dist: d, exact, len: openLens[i] }
      } else if (exact === bestClose.exact && d < bestClose.dist) {
        bestClose = { idx: i, dist: d, exact, len: openLens[i] }
      }
    }

    if (!bestJoin && !bestClose) break

    const shouldClose =
      bestClose !== null &&
      (bestJoin === null ||
        (bestClose.exact && !bestJoin.exact) ||
        (bestClose.exact === bestJoin.exact &&
          (bestClose.exact ? bestClose.len >= bestJoin.minLen : bestClose.dist <= bestJoin.dist)))

    if (shouldClose && bestClose) {
      closeOpenAt(bestClose.idx)
      continue
    }

    if (bestJoin) {
      const a = bestJoin.revA ? [...openPts[bestJoin.i]].reverse() : openPts[bestJoin.i]
      const b = bestJoin.revB ? [...openPts[bestJoin.j]].reverse() : openPts[bestJoin.j]
      const merged = bestJoin.dist <= 1e-5 ? [...a, ...b.slice(1)] : [...a, ...b]
      openPts[bestJoin.i] = merged
      openLens[bestJoin.i] = polylineArcLength(merged)
      openPts.splice(bestJoin.j, 1)
      openLens.splice(bestJoin.j, 1)

      // 若剛接好的鏈首尾已精確閉合，立即轉為閉合迴路
      if (merged.length >= 3) {
        const closeD = Math.hypot(
          merged[0].x - merged[merged.length - 1].x,
          merged[0].y - merged[merged.length - 1].y,
        )
        if (closeD <= EXACT_TOL && openLens[bestJoin.i] > closeD * 2.2) {
          closeOpenAt(bestJoin.i)
        }
      }
    }
  }

  for (const pts of openPts) {
    closedOut.push({ points: pts, closed: false })
  }
  return closedOut
}

/**
 * 將純線段集合串接成最大連續折線：
 * - 第一階段採極嚴格容差（<= 5e-7 mm，小於 EPS=1e-6 mm）建立拓樸鄰接，確保未減面高密度網格的
 *   大量極短切片邊（< 0.05 mm）絕不會自我塌縮成假分岔點而把封閉輪廓碎裂成上百段開放線。
 * - 第二階段僅針對剩餘開放折線的真正端點進行 <= tol 的漸進式縫合與閉合。
 */
export function buildLineChains(
  lines: readonly LineEntity2D[],
  tol = ENDPOINT_MERGE_TOL,
): PolylineChain[] {
  if (lines.length === 0) return []

  const validLines: LineEntity2D[] = []
  const lineById = new Map<number, LineEntity2D>()
  for (const l of lines) {
    if (Math.hypot(l.x2 - l.x1, l.y2 - l.y1) > EPS) {
      validLines.push(l)
      lineById.set(l.id, l)
    }
  }
  if (validLines.length === 0) return []

  // 第一階段：嚴格低於最小線段長度（EPS = 1e-6）之精確共點聚類，杜絕短邊誤併
  const tightTol = Math.min(Math.max(tol, 0), 5e-7)
  const clusters = clusterEndpoints(validLines, tightTol)
  const segNodes = new Map<number, { u: number; v: number; line: LineEntity2D }>()
  const nodeSegs: number[][] = clusters.map(() => [])

  for (let ci = 0; ci < clusters.length; ci++) {
    for (const ref of clusters[ci].refs) {
      const existing = segNodes.get(ref.entityId)
      if (!existing) {
        const line = lineById.get(ref.entityId)!
        segNodes.set(ref.entityId, {
          u: ref.which === 'start' ? ci : -1,
          v: ref.which === 'end' ? ci : -1,
          line,
        })
      } else {
        if (ref.which === 'start') existing.u = ci
        else existing.v = ci
      }
      nodeSegs[ci].push(ref.entityId)
    }
  }

  const used = new Set<number>()
  const rawChains: PolylineChain[] = []

  const traceFrom = (startNode: number, firstSegId: number) => {
    const pts: Vec2D[] = [{ x: clusters[startNode].x, y: clusters[startNode].y }]
    let curNode = startNode
    let curSegId: number | null = firstSegId

    while (curSegId !== null && !used.has(curSegId)) {
      used.add(curSegId)
      const sn = segNodes.get(curSegId)!
      const nextNode = sn.u === curNode ? sn.v : sn.u
      if (nextNode < 0 || nextNode === curNode) break
      pts.push({ x: clusters[nextNode].x, y: clusters[nextNode].y })
      curNode = nextNode
      if (curNode === startNode) {
        // 回到起點 -> 閉合迴圈
        rawChains.push({ points: pts, closed: true })
        return
      }
      // 度數 !== 2（端點或分岔點）則停止延伸
      if (nodeSegs[curNode].length !== 2) break
      const nextSeg = nodeSegs[curNode].find((id) => !used.has(id)) ?? null
      curSegId = nextSeg
    }
    if (pts.length >= 2) {
      rawChains.push({ points: pts, closed: false })
    }
  }

  // 先從所有非度數-2 的節點（端點與分岔點）開始追蹤開放折線
  for (let ci = 0; ci < clusters.length; ci++) {
    if (nodeSegs[ci].length === 2) continue
    for (const segId of nodeSegs[ci]) {
      if (!used.has(segId)) traceFrom(ci, segId)
    }
  }

  // 再追蹤剩餘全為度數-2 的純閉合迴圈
  for (let ci = 0; ci < clusters.length; ci++) {
    for (const segId of nodeSegs[ci]) {
      if (!used.has(segId)) traceFrom(ci, segId)
    }
  }

  // 第二階段：僅針對剩餘開放折線端點進行 <= tol 的縫合與閉合
  if (tol > tightTol && rawChains.some((ch) => !ch.closed)) {
    return stitchPolylineChains(rawChains, tol, tol)
  }
  return rawChains
}

/**
 * 無損頭尾串接（不做簡化降點）：
 * 將散裝 2 點線段依極嚴格容差串接為連續折線並縫合開放端點微缺口（<= tol），
 * 輸出保留所有原始頂點、且相鄰線段共享精確端點座標的連續 LineEntity2D 陣列。
 */
export function chainLineEntitiesLossless(
  entities: readonly SectionEntity2D[],
  tol = ENDPOINT_MERGE_TOL,
): SectionEntity2D[] {
  const lines: LineEntity2D[] = []
  const others: SectionEntity2D[] = []
  for (const e of entities) {
    if (e.kind === 'line') lines.push(e)
    else others.push({ ...e })
  }
  if (lines.length <= 1) return cloneEntities(entities)

  const chains = buildLineChains(lines, tol)
  const out: SectionEntity2D[] = [...others]
  for (const ch of chains) {
    const pts = ch.points
    if (pts.length < 2) continue
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]
      const b = pts[i + 1]
      if (Math.hypot(b.x - a.x, b.y - a.y) > EPS) {
        out.push({
          id: allocEntityId(),
          kind: 'line',
          x1: a.x,
          y1: a.y,
          x2: b.x,
          y2: b.y,
        })
      }
    }
  }
  return out
}

function pointToSegDist(p: Vec2D, a: Vec2D, b: Vec2D): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq <= EPS * EPS) return Math.hypot(p.x - a.x, p.y - a.y)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** 迭代式 Douglas-Peucker 折線簡化（避免深層遞迴堆疊溢位） */
export function douglasPeucker(points: readonly Vec2D[], tol: number): Vec2D[] {
  const n = points.length
  if (n <= 2 || tol <= 0) return points.map((p) => ({ ...p }))
  const keep = new Uint8Array(n)
  keep[0] = 1
  keep[n - 1] = 1
  const stack: [number, number][] = [[0, n - 1]]

  while (stack.length > 0) {
    const [s, e] = stack.pop()!
    if (e - s <= 1) continue
    let maxDist = -1
    let maxIdx = -1
    for (let i = s + 1; i < e; i++) {
      const d = pointToSegDist(points[i], points[s], points[e])
      if (d > maxDist) {
        maxDist = d
        maxIdx = i
      }
    }
    if (maxDist > tol && maxIdx > s) {
      keep[maxIdx] = 1
      stack.push([s, maxIdx], [maxIdx, e])
    }
  }

  const out: Vec2D[] = []
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push({ ...points[i] })
  }
  return out
}

function simplifyPolyline(pts: readonly Vec2D[], closed: boolean, tol: number): Vec2D[] {
  if (!closed || pts.length <= 4) return douglasPeucker(pts, tol)
  // 閉合迴圈：移除重複尾點，找出最遠兩點切分兩段各自 DP，避免退化成單點
  const ring = pts.slice(0, pts.length - 1)
  const m = ring.length
  let farIdx = Math.floor(m / 2)
  let farDist = -1
  for (let i = 1; i < m; i++) {
    const d = Math.hypot(ring[i].x - ring[0].x, ring[i].y - ring[0].y)
    if (d > farDist) {
      farDist = d
      farIdx = i
    }
  }
  const part1 = douglasPeucker(ring.slice(0, farIdx + 1), tol)
  const part2 = douglasPeucker([...ring.slice(farIdx), ring[0]], tol)
  return [...part1, ...part2.slice(1)]
}

/** 最小平方法代數圓擬合（Kåsa fit），回傳圓心、半徑與最大徑向誤差 */
function fitCircle2D(points: readonly Vec2D[]): { cx: number; cy: number; r: number; maxErr: number } | null {
  const n = points.length
  if (n < 4) return null
  // 先平移至質心改善數值條件數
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
  const cx = mx + uc
  const cy = my + vc
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n)
  if (!Number.isFinite(r) || r < 0.4 || r > 5000) return null

  let maxErr = 0
  for (const p of points) {
    const err = Math.abs(Math.hypot(p.x - cx, p.y - cy) - r)
    if (err > maxErr) maxErr = err
  }
  return { cx, cy, r, maxErr }
}

/** 檢查折線片段是否形成平滑同向圓弧，若是則回傳 ArcEntity2D */
function tryFitArc(pts: readonly Vec2D[], tol: number): ArcEntity2D | null {
  if (pts.length < 5) return null
  // 確認並非幾乎共線的直線
  const start = pts[0]
  const end = pts[pts.length - 1]
  const chord = Math.hypot(end.x - start.x, end.y - start.y)
  let maxChordDev = 0
  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointToSegDist(pts[i], start, end)
    if (d > maxChordDev) maxChordDev = d
  }
  if (maxChordDev <= tol * 1.15) return null

  const fit = fitCircle2D(pts)
  if (!fit || fit.maxErr > tol) return null
  if (fit.r > 500 || fit.r < 0.4) return null
  // 過小弦角容易把微彎雜訊誤判成超大圓弧
  if (chord < 0.2) return null

  // 驗證點列沿圓心角度單調變化（無反折且覆蓋角度 >= 22°）
  const angles = pts.map((p) => Math.atan2(p.y - fit.cy, p.x - fit.cx))
  let totalDelta = 0
  let sign = 0
  for (let i = 1; i < angles.length; i++) {
    let d = angles[i] - angles[i - 1]
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    if (Math.abs(d) > Math.PI * 0.6) return null
    if (Math.abs(d) > 1e-4) {
      const s = d > 0 ? 1 : -1
      if (sign === 0) sign = s
      else if (s !== sign && Math.abs(d) > 0.08) return null
    }
    totalDelta += d
  }
  const absSweep = Math.abs(totalDelta)
  if (absSweep < (22 * Math.PI) / 180 || absSweep > Math.PI * 1.95) return null

  return {
    id: allocEntityId(),
    kind: 'arc',
    cx: fit.cx,
    cy: fit.cy,
    r: fit.r,
    startAngle: angles[0],
    endAngle: angles[angles.length - 1],
    ccw: totalDelta > 0,
  }
}

/**
 * 簡化與淨化：
 * 1. 將既有線段串成連續折線，保留已存在的圓與圓弧。
 * 2. 閉合迴圈先嘗試整圓擬合（誤差 <= tolMm 轉為標準 Circle2D）。
 * 3. 其餘折線先偵測連續平滑圓弧段（轉為 ArcEntity2D），直線段以 Douglas-Peucker 簡化。
 */
export function simplifyAndRegularize(
  entities: readonly SectionEntity2D[],
  tolMm: number,
): SectionEntity2D[] {
  const tol = Math.max(0.005, tolMm)
  const lines: LineEntity2D[] = []
  const keptCurves: SectionEntity2D[] = []

  for (const e of entities) {
    if (e.kind === 'line') lines.push(e)
    else keptCurves.push({ ...e })
  }

  const chains = buildLineChains(lines)
  const out: SectionEntity2D[] = [...keptCurves]

  for (const chain of chains) {
    let pts = chain.points
    if (pts.length < 2) continue

    // 0. 清理自交微環與局部回折尖刺（Micro-Loop Killer）
    if (chain.closed && pts.length >= 4) {
      const cleanedRing = removeSelfIntersectionsAndSpikes(pts.slice(0, pts.length - 1), true)
      if (cleanedRing.length < 3) continue
      pts = [...cleanedRing, { ...cleanedRing[0] }]
    } else if (!chain.closed && pts.length >= 3) {
      pts = removeSelfIntersectionsAndSpikes(pts, false)
      if (pts.length < 2) continue
    }

    // 1. 閉合迴圈優先測試整圓擬合
    if (chain.closed && pts.length >= 9) {
      const ring = pts.slice(0, pts.length - 1)
      const fit = fitCircle2D(ring)
      if (fit && fit.maxErr <= tol) {
        // 確認點列涵蓋接近完整 360°（避免把短 C 形或扁長孔誤判為圓）
        const angles = ring.map((p) => Math.atan2(p.y - fit.cy, p.x - fit.cx))
        let total = 0
        for (let i = 1; i < angles.length; i++) {
          let d = angles[i] - angles[i - 1]
          while (d > Math.PI) d -= Math.PI * 2
          while (d < -Math.PI) d += Math.PI * 2
          total += d
        }
        let dLast = angles[0] - angles[angles.length - 1]
        while (dLast > Math.PI) dLast -= Math.PI * 2
        while (dLast < -Math.PI) dLast += Math.PI * 2
        total += dLast
        if (Math.abs(Math.abs(total) - Math.PI * 2) < 0.35) {
          out.push({ id: allocEntityId(), kind: 'circle', cx: fit.cx, cy: fit.cy, r: fit.r })
          continue
        }
      }
    }

    // 2. 掃描圓弧段 + 其餘區段以 Douglas-Peucker 簡化為直線
    const emitLineRun = (run: Vec2D[], isClosedRun: boolean) => {
      const simplified = simplifyPolyline(run, isClosedRun, tol)
      for (let i = 0; i < simplified.length - 1; i++) {
        const a = simplified[i]
        const b = simplified[i + 1]
        if (Math.hypot(b.x - a.x, b.y - a.y) > EPS) {
          out.push({ id: allocEntityId(), kind: 'line', x1: a.x, y1: a.y, x2: b.x, y2: b.y })
        }
      }
    }

    // 先做微幅去噪（0.25 * tol），再偵測圓弧段
    if (pts.length < 6) {
      emitLineRun(pts, chain.closed)
      continue
    }

    let cursor = 0
    let straightStart = 0
    let emittedAnyArc = false
    const n = pts.length

    while (cursor <= n - 5) {
      // 貪婪嘗試從 cursor 開始延伸最長合法圓弧
      let bestEnd = -1
      let bestArc: ArcEntity2D | null = null
      // 先看最小 5 點視窗是否有機會成弧
      const probe = tryFitArc(pts.slice(cursor, cursor + 5), tol)
      if (probe) {
        bestEnd = cursor + 4
        bestArc = probe
        // 倍增＋線性延伸找最長弧段
        let end = cursor + 5
        while (end < n) {
          const cand = tryFitArc(pts.slice(cursor, end + 1), tol)
          if (!cand) break
          bestEnd = end
          bestArc = cand
          end++
        }
      }

      if (bestArc && bestEnd > cursor + 3) {
        // 先輸出前面的直線段
        if (cursor > straightStart) {
          emitLineRun(pts.slice(straightStart, cursor + 1), false)
        }
        // 讓弧段精確貼齊原始端點座標，避免產生微縫
        const pStart = pts[cursor]
        const pEnd = pts[bestEnd]
        bestArc.startAngle = Math.atan2(pStart.y - bestArc.cy, pStart.x - bestArc.cx)
        bestArc.endAngle = Math.atan2(pEnd.y - bestArc.cy, pEnd.x - bestArc.cx)
        out.push(bestArc)
        emittedAnyArc = true
        cursor = bestEnd
        straightStart = bestEnd
      } else {
        cursor++
      }
    }

    if (!emittedAnyArc) {
      emitLineRun(pts, chain.closed)
    } else if (straightStart < n - 1) {
      emitLineRun(pts.slice(straightStart), false)
    }
  }

  return out
}

// ============================================================================
// 角度正交吸附（保持角點閉合不裂開）
// ============================================================================

class UnionFind {
  parent: number[]
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i)
  }
  find(x: number): number {
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]]
      x = this.parent[x]
    }
    return x
  }
  union(a: number, b: number): void {
    const ra = this.find(a)
    const rb = this.find(b)
    if (ra !== rb) this.parent[rb] = ra
  }
}

/**
 * 將與水平（0°/180°）或垂直（90°/270°）夾角小於等於 maxAngleDeg（預設 2°）的線段拉正，
 * 透過共用頂點聚類＋並查集聯合求解 X / Y 座標，確保相鄰轉角完全密合不撕裂。
 */
export function snapOrthogonal(
  entities: readonly SectionEntity2D[],
  maxAngleDeg = 2,
  tol = ENDPOINT_MERGE_TOL,
): { entities: SectionEntity2D[]; snappedCount: number } {
  const maxRad = (maxAngleDeg * Math.PI) / 180
  const clusters = clusterEndpoints(entities, tol)
  const nNodes = clusters.length
  if (nNodes === 0) return { entities: cloneEntities(entities), snappedCount: 0 }

  // 建立每個實體兩端點對應的頂點群索引
  const startNodeOf = new Map<number, number>()
  const endNodeOf = new Map<number, number>()
  for (let ci = 0; ci < nNodes; ci++) {
    for (const ref of clusters[ci].refs) {
      if (ref.which === 'start') startNodeOf.set(ref.entityId, ci)
      else endNodeOf.set(ref.entityId, ci)
    }
  }

  // 若頂點連到圓弧，標記為不可漂移過多（避免破壞圓弧半徑一致性）
  const arcTouched = new Set<number>()
  for (const e of entities) {
    if (e.kind === 'arc') {
      const s = startNodeOf.get(e.id)
      const t = endNodeOf.get(e.id)
      if (s !== undefined) arcTouched.add(s)
      if (t !== undefined) arcTouched.add(t)
    }
  }

  const ufX = new UnionFind(nNodes)
  const ufY = new UnionFind(nNodes)
  let snappedCount = 0

  for (const e of entities) {
    if (e.kind !== 'line') continue
    const u = startNodeOf.get(e.id)
    const v = endNodeOf.get(e.id)
    if (u === undefined || v === undefined || u === v) continue
    if (arcTouched.has(u) || arcTouched.has(v)) continue

    const dx = e.x2 - e.x1
    const dy = e.y2 - e.y1
    const len = Math.hypot(dx, dy)
    if (len < EPS) continue

    const angleH = Math.atan2(Math.abs(dy), Math.abs(dx)) // 0 表示水平，π/2 表示垂直
    if (angleH <= maxRad) {
      ufY.union(u, v)
      snappedCount++
    } else if (Math.abs(Math.PI / 2 - angleH) <= maxRad) {
      ufX.union(u, v)
      snappedCount++
    }
  }

  if (snappedCount === 0) {
    return { entities: cloneEntities(entities), snappedCount: 0 }
  }

  // 計算每個並查集群組的平均 X 與平均 Y
  const sumX = new Map<number, { sum: number; count: number }>()
  const sumY = new Map<number, { sum: number; count: number }>()
  for (let i = 0; i < nNodes; i++) {
    const rx = ufX.find(i)
    const entryX = sumX.get(rx)
    if (entryX) {
      entryX.sum += clusters[i].x
      entryX.count++
    } else {
      sumX.set(rx, { sum: clusters[i].x, count: 1 })
    }
    const ry = ufY.find(i)
    const entryY = sumY.get(ry)
    if (entryY) {
      entryY.sum += clusters[i].y
      entryY.count++
    } else {
      sumY.set(ry, { sum: clusters[i].y, count: 1 })
    }
  }

  const nextX = (ci: number) => {
    const g = sumX.get(ufX.find(ci))!
    return g.count > 1 ? g.sum / g.count : clusters[ci].x
  }
  const nextY = (ci: number) => {
    const g = sumY.get(ufY.find(ci))!
    return g.count > 1 ? g.sum / g.count : clusters[ci].y
  }

  const out: SectionEntity2D[] = entities.map((e) => {
    if (e.kind !== 'line') return { ...e }
    const u = startNodeOf.get(e.id)
    const v = endNodeOf.get(e.id)
    if (u === undefined || v === undefined) return { ...e }
    return {
      ...e,
      x1: nextX(u),
      y1: nextY(u),
      x2: nextX(v),
      y2: nextY(v),
    }
  })

  return { entities: out, snappedCount }
}

// ============================================================================
// 畫布點擊命中與框選判定
// ============================================================================

export function distanceToEntity(p: Vec2D, e: SectionEntity2D): number {
  if (e.kind === 'line') {
    return pointToSegDist(p, { x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 })
  }
  if (e.kind === 'circle') {
    return Math.abs(Math.hypot(p.x - e.cx, p.y - e.cy) - e.r)
  }
  const ang = Math.atan2(p.y - e.cy, p.x - e.cx)
  if (angleOnArc(ang, e)) {
    return Math.abs(Math.hypot(p.x - e.cx, p.y - e.cy) - e.r)
  }
  const se = entityStartEnd(e)!
  return Math.min(Math.hypot(p.x - se.start.x, p.y - se.start.y), Math.hypot(p.x - se.end.x, p.y - se.end.y))
}

export function entityIntersectsBox(e: SectionEntity2D, box: Bounds2D): boolean {
  const b = entityBounds(e)
  if (b.maxX < box.minX || b.minX > box.maxX || b.maxY < box.minY || b.minY > box.maxY) {
    return false
  }
  if (e.kind === 'line') {
    // 若任一端點在框內則命中；否則以梁-巴斯基裁剪測試線段是否穿越框
    if (
      (e.x1 >= box.minX && e.x1 <= box.maxX && e.y1 >= box.minY && e.y1 <= box.maxY) ||
      (e.x2 >= box.minX && e.x2 <= box.maxX && e.y2 >= box.minY && e.y2 <= box.maxY)
    ) {
      return true
    }
    const dx = e.x2 - e.x1
    const dy = e.y2 - e.y1
    let t0 = 0
    let t1 = 1
    const clip = (p: number, q: number): boolean => {
      if (Math.abs(p) < 1e-12) return q >= 0
      const r = q / p
      if (p < 0) {
        if (r > t1) return false
        if (r > t0) t0 = r
      } else {
        if (r < t0) return false
        if (r < t1) t1 = r
      }
      return true
    }
    return (
      clip(-dx, e.x1 - box.minX) &&
      clip(dx, box.maxX - e.x1) &&
      clip(-dy, e.y1 - box.minY) &&
      clip(dy, box.maxY - e.y1)
    )
  }
  // 圓或圓弧：檢查邊界框相交（對框選刪除直覺足夠且無遺漏）
  return true
}

// ============================================================================
// 自交微環與回折尖刺清理（Micro-Loop Killer）
// ============================================================================

/** 計算封閉多邊形有號面積 */
function polygonSignedArea2D(ring: readonly Vec2D[]): number {
  const n = ring.length
  if (n < 3) return 0
  let sum = 0
  for (let i = 0; i < n; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % n]
    sum += a.x * b.y - b.x * a.y
  }
  return 0.5 * sum
}

/**
 * 計算兩線段 AB 與 CD 的嚴格相交點（含端點容差過濾，排除共線或極端點重疊）。
 * 若相交回傳交點座標，否則回傳 null。
 */
function segmentIntersectionStrict(a: Vec2D, b: Vec2D, c: Vec2D, d: Vec2D): Vec2D | null {
  // 快速包圍盒剔除
  if (
    Math.max(a.x, b.x) < Math.min(c.x, d.x) - EPS ||
    Math.max(c.x, d.x) < Math.min(a.x, b.x) - EPS ||
    Math.max(a.y, b.y) < Math.min(c.y, d.y) - EPS ||
    Math.max(c.y, d.y) < Math.min(a.y, b.y) - EPS
  ) {
    return null
  }
  const rX = b.x - a.x
  const rY = b.y - a.y
  const sX = d.x - c.x
  const sY = d.y - c.y
  const denom = rX * sY - rY * sX
  if (Math.abs(denom) < 1e-11) return null

  const qpX = c.x - a.x
  const qpY = c.y - a.y
  const t = (qpX * sY - qpY * sX) / denom
  const u = (qpX * rY - qpY * rX) / denom

  // 允許微幅容差以捕捉幾乎貼合的微環交點
  if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) {
    return { x: a.x + t * rX, y: a.y + t * rY }
  }
  return null
}

/** 去除相鄰重複點（距離 <= minDist） */
function dedupeSequentialPoints(pts: readonly Vec2D[], closed: boolean, minDist = 1e-4): Vec2D[] {
  const out: Vec2D[] = []
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue
    if (out.length === 0 || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) > minDist) {
      out.push({ x: p.x, y: p.y })
    }
  }
  if (closed && out.length > 1) {
    if (Math.hypot(out[out.length - 1].x - out[0].x, out[out.length - 1].y - out[0].y) <= minDist) {
      out.pop()
    }
  }
  return out
}

/**
 * 自動偵測並移除封閉輪廓或開放折線中的自交微環（Micro-Loop）與局部回折尖刺（Hairpin Spike）：
 * 1. 封閉輪廓：若非相鄰兩邊相交，於交點切分為兩個封閉子環，保留面積較大的主輪廓並丟棄微迴圈。
 * 2. 局部回折尖刺：若相鄰兩邊夾角幾乎 180° 回折（cos < -0.94），移除該回折頂點。
 */
export function removeSelfIntersectionsAndSpikes(
  points: readonly Vec2D[],
  closed: boolean,
): Vec2D[] {
  let pts = dedupeSequentialPoints(points, closed, 1e-4)
  if (closed && pts.length < 4) return pts
  if (!closed && pts.length < 3) return pts

  // 1. 移除局部 180° 回折尖刺（最多 4 輪）
  for (let pass = 0; pass < 4; pass++) {
    const n = pts.length
    if ((closed && n < 4) || (!closed && n < 3)) break
    const kept: Vec2D[] = []
    let removedAny = false
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) {
        kept.push(pts[i])
        continue
      }
      const prev = pts[(i - 1 + n) % n]
      const cur = pts[i]
      const next = pts[(i + 1) % n]
      const ux = cur.x - prev.x
      const uy = cur.y - prev.y
      const vx = next.x - cur.x
      const vy = next.y - cur.y
      const lu = Math.hypot(ux, uy)
      const lv = Math.hypot(vx, vy)
      if (lu < 1e-5 || lv < 1e-5) {
        removedAny = true
        continue
      }
      const cosAngle = (ux * vx + uy * vy) / (lu * lv)
      // 回折超過 ~160°（cos < -0.94）視為掃描毛刺尖刺，直接剔除該回折頂點
      if (cosAngle < -0.94) {
        removedAny = true
        continue
      }
      kept.push(cur)
    }
    pts = dedupeSequentialPoints(kept, closed, 1e-4)
    if (!removedAny) break
  }

  // 2. 封閉輪廓自交微環切斷（保留面積較大的主外輪廓，徹底杜絕 0.0023 mm² 類微小打結）
  if (closed && pts.length >= 4) {
    const MAX_LOOP_KILLS = 64
    for (let iter = 0; iter < MAX_LOOP_KILLS; iter++) {
      const n = pts.length
      if (n < 4) break
      let found = false

      for (let i = 0; i < n && !found; i++) {
        const a = pts[i]
        const b = pts[(i + 1) % n]
        // 非相鄰邊 j >= i + 2，且若 i === 0 則跳過最後一條相鄰邊 j === n - 1
        const jEnd = i === 0 ? n - 1 : n
        for (let j = i + 2; j < jEnd; j++) {
          const c = pts[j]
          const d = pts[(j + 1) % n]
          const hit = segmentIntersectionStrict(a, b, c, d)
          if (!hit) continue

          // 在交點處拆成兩個閉合子環：loopA 與 loopB，保留面積較大者
          const loopA: Vec2D[] = [hit, ...pts.slice(i + 1, j + 1)]
          const loopB: Vec2D[] = [hit, ...pts.slice(j + 1), ...pts.slice(0, i + 1)]
          const areaA = Math.abs(polygonSignedArea2D(loopA))
          const areaB = Math.abs(polygonSignedArea2D(loopB))
          pts = dedupeSequentialPoints(areaA >= areaB ? loopA : loopB, true, 1e-4)
          found = true
          break
        }
      }

      if (!found) break
    }
  }

  return pts
}

// ============================================================================
// 修平凹槽（抹除並以 3 次 Hermite 曲線切線順接橋接）
// ============================================================================

/**
 * 沿保留輪廓從指定開放端點向內追蹤約 3 mm 取得平滑切線方向（指向缺口外側）。
 */
function computeOutwardTangent(
  ep: OpenEndpoint,
  remaining: readonly SectionEntity2D[],
  tol = ENDPOINT_MERGE_TOL,
): Vec2D {
  const byId = new Map(remaining.map((e) => [e.id, e]))
  const ent = byId.get(ep.entityId)
  if (!ent) return { x: 1, y: 0 }

  if (ent.kind === 'arc') {
    const ang = ep.which === 'start' ? ent.startAngle : ent.endAngle
    // 沿圓弧切線方向，並確保指向端點外側（進入缺口）
    const tx = -Math.sin(ang)
    const ty = Math.cos(ang)
    const dirSign = ep.which === 'end' ? (ent.ccw ? 1 : -1) : ent.ccw ? -1 : 1
    return { x: tx * dirSign, y: ty * dirSign }
  }

  if (ent.kind !== 'line') return { x: 1, y: 0 }

  // 沿著連通線段往輪廓內部回溯最多 3.0 mm（或 6 段），避免單一極短碎線造成切線抖動
  const visited = new Set<number>([ent.id])
  let curPt: Vec2D = { x: ep.x, y: ep.y }
  let innerPt: Vec2D = ep.which === 'start' ? { x: ent.x2, y: ent.y2 } : { x: ent.x1, y: ent.y1 }
  let accLen = Math.hypot(innerPt.x - curPt.x, innerPt.y - curPt.y)
  curPt = innerPt

  const TARGET_LOOKBACK_MM = 3.0
  for (let step = 0; step < 64 && accLen < TARGET_LOOKBACK_MM; step++) {
    let nextLine: LineEntity2D | null = null
    let nextPt: Vec2D | null = null
    for (const cand of remaining) {
      if (cand.kind !== 'line' || visited.has(cand.id)) continue
      const d1 = Math.hypot(cand.x1 - curPt.x, cand.y1 - curPt.y)
      if (d1 <= tol) {
        nextLine = cand
        nextPt = { x: cand.x2, y: cand.y2 }
        break
      }
      const d2 = Math.hypot(cand.x2 - curPt.x, cand.y2 - curPt.y)
      if (d2 <= tol) {
        nextLine = cand
        nextPt = { x: cand.x1, y: cand.y1 }
        break
      }
    }
    if (!nextLine || !nextPt) break
    visited.add(nextLine.id)
    accLen += Math.hypot(nextPt.x - curPt.x, nextPt.y - curPt.y)
    curPt = nextPt
    innerPt = nextPt
  }

  const dx = ep.x - innerPt.x
  const dy = ep.y - innerPt.y
  const len = Math.hypot(dx, dy)
  if (len <= EPS) return { x: 1, y: 0 }
  return { x: dx / len, y: dy / len }
}

export interface EraseAndBridgeResult {
  entities: SectionEntity2D[]
  removedCount: number
  bridgedCount: number
  warning?: string
}

/**
 * 將具有起終點的實體（直線與圓弧）依端點聚類串接為有序折線或閉合迴路，
 * 同時保留每段的 entityId 與總長度，供跨起點（wrap-around）刪段與選區比例檢查使用。
 */
function buildOrderedEntityChains(
  entities: readonly SectionEntity2D[],
  tol = ENDPOINT_MERGE_TOL,
): { segIds: number[]; closed: boolean; totalLength: number }[] {
  const openable = entities.filter((e) => e.kind === 'line' || e.kind === 'arc')
  if (openable.length === 0) return []

  const clusters = clusterEndpoints(openable, tol)
  const byId = new Map(openable.map((e) => [e.id, e]))
  const segNodes = new Map<number, { u: number; v: number }>()
  const nodeSegs: number[][] = clusters.map(() => [])

  for (let ci = 0; ci < clusters.length; ci++) {
    for (const ref of clusters[ci].refs) {
      const existing = segNodes.get(ref.entityId)
      if (!existing) {
        segNodes.set(ref.entityId, {
          u: ref.which === 'start' ? ci : -1,
          v: ref.which === 'end' ? ci : -1,
        })
      } else {
        if (ref.which === 'start') existing.u = ci
        else existing.v = ci
      }
      nodeSegs[ci].push(ref.entityId)
    }
  }

  const used = new Set<number>()
  const chains: { segIds: number[]; closed: boolean; totalLength: number }[] = []

  const traceFrom = (startNode: number, firstSegId: number) => {
    const segIds: number[] = []
    let totalLength = 0
    let curNode = startNode
    let curSegId: number | null = firstSegId

    while (curSegId !== null && !used.has(curSegId)) {
      used.add(curSegId)
      segIds.push(curSegId)
      const ent = byId.get(curSegId)
      if (ent) totalLength += entityLength(ent)
      const sn = segNodes.get(curSegId)
      if (!sn) break
      const nextNode = sn.u === curNode ? sn.v : sn.u
      if (nextNode < 0) break
      curNode = nextNode
      if (curNode === startNode) {
        chains.push({ segIds, closed: true, totalLength })
        return
      }
      if (nodeSegs[curNode].length !== 2) break
      curSegId = nodeSegs[curNode].find((id) => !used.has(id)) ?? null
    }
    if (segIds.length > 0) {
      chains.push({ segIds, closed: false, totalLength })
    }
  }

  // 先從端點與分岔點追蹤開放折線
  for (let ci = 0; ci < clusters.length; ci++) {
    if (nodeSegs[ci].length === 2) continue
    for (const segId of nodeSegs[ci]) {
      if (!used.has(segId)) traceFrom(ci, segId)
    }
  }
  // 再追蹤純閉合迴路
  for (let ci = 0; ci < clusters.length; ci++) {
    for (const segId of nodeSegs[ci]) {
      if (!used.has(segId)) traceFrom(ci, segId)
    }
  }

  return chains
}

export type SmoothEraseMode = 'line' | 'curve'

/**
 * 刪除使用者塗抹選取的區段（eraseIds），並自動偵測新產生的前後斷點，
 * 依模式以單一直線段（line）或 3 次 Hermite 曲線（curve，切線順接）橋接回完整輪廓。
 * 支援：
 * 1. 封閉輪廓跨起點（index 0 / N-1 wrap-around）刪段：找出最長連續未塗抹保留區段並橋接首尾。
 * 2. 跨兩條斷開線段（開放折線）缺口橋接：刪除筆刷內側毛刺端點並將兩條線段平滑合併為一條連續線。
 * 3. 選取範圍過大（超過整圈 60%）防呆提示，不靜默失敗。
 */
export function eraseAndSmoothBridge(
  entities: readonly SectionEntity2D[],
  eraseIds: ReadonlySet<number>,
  tol = ENDPOINT_MERGE_TOL,
  mode: SmoothEraseMode = 'curve',
): EraseAndBridgeResult {
  if (eraseIds.size === 0) {
    return { entities: cloneEntities(entities), removedCount: 0, bridgedCount: 0 }
  }

  const MAX_ERASE_RATIO = 0.6
  // 若包含未簡化的極短線段（< tol * 2），改用嚴格拓樸容差避免短邊兩端點在聚類時塌縮而漏抓新斷點
  const hasShortSeg = entities.some((e) => e.kind === 'line' && entityLength(e) < tol * 2)
  const topoTol = hasShortSeg ? Math.min(Math.max(tol, 0), 5e-7) : tol

  const byId = new Map(entities.map((e) => [e.id, e]))
  const chains = buildOrderedEntityChains(entities, topoTol)
  const effectiveEraseIds = new Set<number>(eraseIds)

  for (const chain of chains) {
    let paintedCount = 0
    let paintedLen = 0
    for (const id of chain.segIds) {
      if (eraseIds.has(id)) {
        paintedCount++
        const ent = byId.get(id)
        if (ent) paintedLen += entityLength(ent)
      }
    }
    if (paintedCount === 0) continue

    const lenRatio = chain.totalLength > EPS ? paintedLen / chain.totalLength : paintedCount / chain.segIds.length

    if (chain.closed) {
      // 封閉輪廓防呆：塗抹超過整圈 60% 或剩餘不足 2 段時拒絕刪除並回傳明確提示
      if (lenRatio > MAX_ERASE_RATIO || chain.segIds.length - paintedCount < 2) {
        return {
          entities: cloneEntities(entities),
          removedCount: 0,
          bridgedCount: 0,
          warning: t('coord.secgeom.eraseTooLarge'),
        }
      }

      // 跨起點（Wrap-around）處理：找出循環陣列中最長的一段「連續未塗抹保留區段」
      const n = chain.segIds.length
      const firstPainted = chain.segIds.findIndex((id) => eraseIds.has(id))
      let bestStart = -1
      let bestCount = 0
      let bestLen = -1

      let runStart = -1
      let runCount = 0
      let runLen = 0

      for (let step = 1; step <= n; step++) {
        const idx = (firstPainted + step) % n
        const id = chain.segIds[idx]
        if (!eraseIds.has(id)) {
          if (runStart < 0) {
            runStart = idx
            runCount = 0
            runLen = 0
          }
          runCount++
          const ent = byId.get(id)
          if (ent) runLen += entityLength(ent)
        } else {
          if (runStart >= 0 && runLen > bestLen) {
            bestStart = runStart
            bestCount = runCount
            bestLen = runLen
          }
          runStart = -1
          runCount = 0
          runLen = 0
        }
      }
      if (runStart >= 0 && runLen > bestLen) {
        bestStart = runStart
        bestCount = runCount
        bestLen = runLen
      }

      if (bestStart < 0 || bestCount < 1) {
        return {
          entities: cloneEntities(entities),
          removedCount: 0,
          bridgedCount: 0,
          warning: t('coord.secgeom.eraseTooLarge'),
        }
      }

      // 保留最長連續未塗抹區段，將其餘被塗抹（含中間夾雜的孤立碎段）一併標記刪除
      const keptSet = new Set<number>()
      for (let k = 0; k < bestCount; k++) {
        keptSet.add(chain.segIds[(bestStart + k) % n])
      }
      for (const id of chain.segIds) {
        if (keptSet.has(id)) effectiveEraseIds.delete(id)
        else effectiveEraseIds.add(id)
      }
    } else if (chains.length === 1 && lenRatio > MAX_ERASE_RATIO && paintedCount === chain.segIds.length) {
      // 唯一開放折線整條都被塗抹時防呆
      return {
        entities: cloneEntities(entities),
        removedCount: 0,
        bridgedCount: 0,
        warning: t('coord.secgeom.eraseTooLarge'),
      }
    }
  }

  const openBefore = new Set(findOpenEndpoints(entities, topoTol).map((e) => e.id))
  const remaining = entities.filter((e) => !effectiveEraseIds.has(e.id)).map((e) => ({ ...e }))
  const removedCount = entities.length - remaining.length
  if (removedCount === 0) {
    return { entities: remaining, removedCount: 0, bridgedCount: 0 }
  }

  const openAfter = findOpenEndpoints(remaining, topoTol)
  const newlyOpened = openAfter.filter((ep) => !openBefore.has(ep.id))

  if (newlyOpened.length < 2) {
    return { entities: remaining, removedCount, bridgedCount: 0 }
  }

  // 配對新斷點：若剛好 2 個直接配對；若 > 2 個則依距離由近到遠貪婪配對（排除同一線段自連）
  const pairs: [OpenEndpoint, OpenEndpoint][] = []
  if (newlyOpened.length === 2) {
    if (newlyOpened[0].entityId !== newlyOpened[1].entityId) {
      pairs.push([newlyOpened[0], newlyOpened[1]])
    }
  } else {
    const cands: { i: number; j: number; d: number }[] = []
    for (let i = 0; i < newlyOpened.length; i++) {
      for (let j = i + 1; j < newlyOpened.length; j++) {
        if (newlyOpened[i].entityId === newlyOpened[j].entityId) continue
        const d = Math.hypot(newlyOpened[i].x - newlyOpened[j].x, newlyOpened[i].y - newlyOpened[j].y)
        if (d > EPS) cands.push({ i, j, d })
      }
    }
    cands.sort((a, b) => a.d - b.d)
    const used = new Set<number>()
    for (const c of cands) {
      if (used.has(c.i) || used.has(c.j)) continue
      used.add(c.i)
      used.add(c.j)
      pairs.push([newlyOpened[c.i], newlyOpened[c.j]])
    }
  }

  let bridgedCount = 0
  for (const [epA, epB] of pairs) {
    const chordX = epB.x - epA.x
    const chordY = epB.y - epA.y
    const chordLen = Math.hypot(chordX, chordY)
    if (chordLen <= EPS) continue

    if (mode === 'line') {
      remaining.push({
        id: allocEntityId(),
        kind: 'line',
        x1: epA.x,
        y1: epA.y,
        x2: epB.x,
        y2: epB.y,
      })
      bridgedCount++
      continue
    }

    const tA = computeOutwardTangent(epA, remaining, topoTol)
    const tB = computeOutwardTangent(epB, remaining, topoTol)
    const dirX = chordX / chordLen
    const dirY = chordY / chordLen

    // 若切線與連線方向夾角過大（例如深凹槽側壁），自動阻尼切線張力避免曲線過度外凸或自交
    const alignA = tA.x * dirX + tA.y * dirY
    const alignB = -(tB.x * dirX + tB.y * dirY)
    const scaleA = chordLen * (alignA > 0 ? 0.75 : 0.45)
    const scaleB = chordLen * (alignB > 0 ? 0.75 : 0.45)

    const m0x = tA.x * scaleA
    const m0y = tA.y * scaleA
    const m1x = -tB.x * scaleB
    const m1y = -tB.y * scaleB

    const segCount = Math.max(6, Math.min(32, Math.ceil(chordLen / 0.8)))
    let prev: Vec2D = { x: epA.x, y: epA.y }
    for (let s = 1; s <= segCount; s++) {
      const t = s / segCount
      const t2 = t * t
      const t3 = t2 * t
      const h00 = 2 * t3 - 3 * t2 + 1
      const h10 = t3 - 2 * t2 + t
      const h01 = -2 * t3 + 3 * t2
      const h11 = t3 - t2
      const cur: Vec2D =
        s === segCount
          ? { x: epB.x, y: epB.y }
          : {
              x: h00 * epA.x + h10 * m0x + h01 * epB.x + h11 * m1x,
              y: h00 * epA.y + h10 * m0y + h01 * epB.y + h11 * m1y,
            }
      if (Math.hypot(cur.x - prev.x, cur.y - prev.y) > EPS) {
        remaining.push({
          id: allocEntityId(),
          kind: 'line',
          x1: prev.x,
          y1: prev.y,
          x2: cur.x,
          y2: cur.y,
        })
        prev = cur
      }
    }
    bridgedCount++
  }

  return { entities: remaining, removedCount, bridgedCount }
}
