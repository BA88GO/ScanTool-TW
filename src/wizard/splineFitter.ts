// SPDX-License-Identifier: AGPL-3.0-only
// 純前端 2D 剖面平滑樣條曲線擬合模組（不依賴 DOM、Three.js 或修改 src/core/）。
// 提供：
// 1. 封閉迴路輕量平均濾波（去除掃描鋸齒與毛刺）＋依公差自動決定關鍵點數之等弧長重採樣（約 20～48 點）。
// 2. 多層放樣「起點同相位對齊」：統一繞行方向為逆時針（CCW），並循環位移使起點對齊局部 +U 軸（0°）。
// 3. 封閉式 3 次 B-Spline 週期插值並精確轉換為 Clamped（首尾端點重複節點、P_0 = P_n 且 C2 連續）形式，
//    以及開放線段之標準 Clamped 3 次 B-Spline 插值，供 IGES Entity 126 與 DXF SPLINE 匯出。

import {
  douglasPeucker,
  removeSelfIntersectionsAndSpikes,
  type PolylineChain,
  type Vec2D,
} from './sectionGeometry'

export type ExportCurveMode = 'spline' | 'sharp' | 'polyline'

export interface SmoothSplineOptions {
  /** 平滑強度／簡化公差（單位 mm，建議 0.1～1.5，預設 0.4） */
  toleranceMm: number
  /** 選用：所有剖面層的整體平均質心，供多層放樣統一 +U 起點參考 */
  globalCentroid?: Vec2D
  /** 選用：上一層對應輪廓的起點座標，優先選擇距離上一層起點最近之點避免放樣 S 型扭轉 */
  prevStartPoint?: Vec2D
}

export interface PhaseAlignOptions {
  /** 所有剖面層的整體平均質心（未提供時退回該環自身質心） */
  globalCentroid?: Vec2D
  /** 上一層對應輪廓的起點座標（提供時優先選取距離最近點以確保多層起點不漂移） */
  prevStartPoint?: Vec2D
}

export type FittedPolylineResult =
  | { kind: 'polyline'; points: Vec2D[]; closed: boolean }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }

export interface FittedBSpline2D {
  /** B-Spline 次數（固定為 3） */
  degree: 3
  /** 是否為封閉曲線（P_0 === P_K 且切線／曲率連續） */
  closed: boolean
  /** 標準化 Clamped 節點向量，範圍 [0.0, 1.0]，長度 = controlPoints.length + degree + 1 */
  knots: number[]
  /** 2D 控制點序列（單位 mm） */
  controlPoints: Vec2D[]
  /** 重採樣後的關鍵插值點數 */
  keyPointCount: number
}

export type FittedChainResult =
  | { kind: 'spline'; spline: FittedBSpline2D }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }

const EPS = 1e-6

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/** 去除相鄰重複點（距離 <= EPS）；若為封閉環則同時去除與首點重疊的尾點 */
function cleanPoints(points: readonly Vec2D[], closed: boolean): Vec2D[] {
  const out: Vec2D[] = []
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue
    if (out.length === 0 || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) > EPS) {
      out.push({ x: p.x, y: p.y })
    }
  }
  if (closed && out.length > 1) {
    const first = out[0]
    const last = out[out.length - 1]
    if (Math.hypot(last.x - first.x, last.y - first.y) <= EPS) {
      out.pop()
    }
  }
  return out
}

/** 計算折線或封閉環總弧長 */
function polylineLength(pts: readonly Vec2D[], closed: boolean): number {
  const n = pts.length
  if (n < 2) return 0
  let total = 0
  for (let i = 1; i < n; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  }
  if (closed) {
    total += Math.hypot(pts[0].x - pts[n - 1].x, pts[0].y - pts[n - 1].y)
  }
  return total
}

/** 計算封閉多邊形有號面積（> 0 為逆時針 CCW，< 0 為順時針 CW） */
function signedArea(ring: readonly Vec2D[]): number {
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

/** 計算封閉多邊形質心（面積加權；退化時退回頂點平均） */
function polygonCentroid(ring: readonly Vec2D[]): Vec2D {
  const n = ring.length
  if (n === 0) return { x: 0, y: 0 }
  let area2 = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < n; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % n]
    const cross = a.x * b.y - b.x * a.y
    area2 += cross
    cx += (a.x + b.x) * cross
    cy += (a.y + b.y) * cross
  }
  if (Math.abs(area2) > 1e-6) {
    return { x: cx / (3 * area2), y: cy / (3 * area2) }
  }
  let sx = 0
  let sy = 0
  for (const p of ring) {
    sx += p.x
    sy += p.y
  }
  return { x: sx / n, y: sy / n }
}

/**
 * 輕量封閉環平均濾波（0.25 * prev + 0.5 * cur + 0.25 * next），
 * 去除 3D 掃描切面常見的細碎鋸齒與微小毛刺。
 */
function smoothClosedRing(ring: readonly Vec2D[], passes: number): Vec2D[] {
  const n = ring.length
  if (n < 6 || passes <= 0) return ring.map((p) => ({ ...p }))
  let cur = ring.map((p) => ({ ...p }))
  for (let pass = 0; pass < passes; pass++) {
    const next: Vec2D[] = new Array(n)
    for (let i = 0; i < n; i++) {
      const prevP = cur[(i - 1 + n) % n]
      const selfP = cur[i]
      const nextP = cur[(i + 1) % n]
      next[i] = {
        x: 0.25 * prevP.x + 0.5 * selfP.x + 0.25 * nextP.x,
        y: 0.25 * prevP.y + 0.5 * selfP.y + 0.25 * nextP.y,
      }
    }
    cur = next
  }
  return cur
}

/** 輕量開放折線平均濾波（固定首尾兩端點不動） */
function smoothOpenChain(pts: readonly Vec2D[], passes: number): Vec2D[] {
  const n = pts.length
  if (n < 4 || passes <= 0) return pts.map((p) => ({ ...p }))
  let cur = pts.map((p) => ({ ...p }))
  for (let pass = 0; pass < passes; pass++) {
    const next: Vec2D[] = new Array(n)
    next[0] = { ...cur[0] }
    next[n - 1] = { ...cur[n - 1] }
    for (let i = 1; i < n - 1; i++) {
      next[i] = {
        x: 0.25 * cur[i - 1].x + 0.5 * cur[i].x + 0.25 * cur[i + 1].x,
        y: 0.25 * cur[i - 1].y + 0.5 * cur[i].y + 0.25 * cur[i + 1].y,
      }
    }
    cur = next
  }
  return cur
}

/** 匯出封閉環質心計算，供多層 IGES 匯出計算全域平均質心與跨層輪廓配對 */
export function computeClosedRingCentroid(ring: readonly Vec2D[]): Vec2D {
  return polygonCentroid(ring)
}

/**
 * 統一封閉環繞行方向為逆時針（CCW），並循環位移將第 0 個起點對齊全域統一方向（局部 +U 極值）：
 * - 取最大 U（x）座標之頂點；若存在多點並列極值，取最接近整體質心 V（y）座標者。
 * - 所有剖面層皆採用同一全域 +U 極值規則，徹底杜絕多層放樣起點漂移與 S 型扭轉。
 */
export function alignClosedRingPhase(
  ring: readonly Vec2D[],
  opts?: PhaseAlignOptions,
): Vec2D[] {
  if (ring.length < 3) return ring.map((p) => ({ ...p }))
  const ccw = signedArea(ring) < 0 ? [...ring].reverse() : ring.map((p) => ({ ...p }))
  const refCy = (opts?.globalCentroid ?? polygonCentroid(ccw)).y

  let bestIdx = 0
  let bestU = -Infinity
  let bestAbsDy = Infinity
  for (let i = 0; i < ccw.length; i++) {
    const u = ccw[i].x
    const absDy = Math.abs(ccw[i].y - refCy)
    if (u > bestU + 1e-4 || (Math.abs(u - bestU) <= 1e-4 && absDy < bestAbsDy)) {
      bestU = u
      bestAbsDy = absDy
      bestIdx = i
    }
  }

  if (bestIdx === 0) return ccw
  return [...ccw.slice(bestIdx), ...ccw.slice(0, bestIdx)]
}

/** 對封閉環執行等弧長重採樣（保留第 0 點作為精確起點） */
function resampleClosedRing(ring: readonly Vec2D[], targetCount: number): Vec2D[] {
  const n = ring.length
  if (n < 3 || targetCount < 3) return ring.map((p) => ({ ...p }))

  const cumLen: number[] = new Array(n + 1)
  cumLen[0] = 0
  for (let i = 0; i < n; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % n]
    cumLen[i + 1] = cumLen[i] + Math.hypot(b.x - a.x, b.y - a.y)
  }
  const totalLen = cumLen[n]
  if (totalLen <= EPS) return ring.slice(0, Math.min(n, targetCount))

  const out: Vec2D[] = new Array(targetCount)
  out[0] = { ...ring[0] }
  let seg = 0
  for (let k = 1; k < targetCount; k++) {
    const targetDist = (k / targetCount) * totalLen
    while (seg < n - 1 && cumLen[seg + 1] < targetDist) {
      seg++
    }
    const segStart = cumLen[seg]
    const segLen = cumLen[seg + 1] - segStart
    const t = segLen > EPS ? clamp((targetDist - segStart) / segLen, 0, 1) : 0
    const a = ring[seg]
    const b = ring[(seg + 1) % n]
    out[k] = {
      x: a.x + t * (b.x - a.x),
      y: a.y + t * (b.y - a.y),
    }
  }
  return out
}

/** 對開放折線執行等弧長重採樣（精確保留首尾兩端點） */
function resampleOpenChain(pts: readonly Vec2D[], targetCount: number): Vec2D[] {
  const n = pts.length
  if (n < 2 || targetCount < 2) return pts.map((p) => ({ ...p }))

  const cumLen: number[] = new Array(n)
  cumLen[0] = 0
  for (let i = 1; i < n; i++) {
    cumLen[i] = cumLen[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  }
  const totalLen = cumLen[n - 1]
  if (totalLen <= EPS) return [pts[0], pts[n - 1]]

  const out: Vec2D[] = new Array(targetCount)
  out[0] = { ...pts[0] }
  out[targetCount - 1] = { ...pts[n - 1] }
  let seg = 0
  for (let k = 1; k < targetCount - 1; k++) {
    const targetDist = (k / (targetCount - 1)) * totalLen
    while (seg < n - 2 && cumLen[seg + 1] < targetDist) {
      seg++
    }
    const segStart = cumLen[seg]
    const segLen = cumLen[seg + 1] - segStart
    const t = segLen > EPS ? clamp((targetDist - segStart) / segLen, 0, 1) : 0
    const a = pts[seg]
    const b = pts[seg + 1]
    out[k] = {
      x: a.x + t * (b.x - a.x),
      y: a.y + t * (b.y - a.y),
    }
  }
  return out
}

/**
 * 依平滑度公差決定等弧長重採樣點數（與原始網格頂點數完全脫鉤）：
 * - 預設（toleranceMm = 0.4）固定為 N = 28 點；滑桿範圍 0.1～1.5 對應 40～20 點。
 * - 極小孔洞（周長過短）確保至少 4 點以構成合法 3 次封閉 B-Spline。
 */
function chooseClosedKeyPointCount(perimeter: number, toleranceMm: number): number {
  const tol = clamp(toleranceMm, 0.1, 1.5)
  // toleranceMm = 0.1 -> 40 點；預設 0.4 -> 28 點；1.5 -> 20 點
  const raw =
    tol <= 0.4
      ? Math.round(40 - ((tol - 0.1) / 0.3) * 12)
      : Math.round(28 - ((tol - 0.4) / 1.1) * 8)

  const MIN_SPACING_MM = 0.5
  const maxBySpacing = Math.floor(perimeter / MIN_SPACING_MM)
  if (maxBySpacing < 20) {
    return Math.max(4, Math.min(raw, maxBySpacing))
  }
  return clamp(Math.min(raw, maxBySpacing), 20, 40)
}

// ============================================================================
// 封閉式 3 次 B-Spline 弧長參數化週期插值 → Boehm 節點插入轉 Clamped 形式
// （首尾重合、C1/C2 切線與曲率完全連續，節點嚴格歸一化至 [0.0, 1.0]）
// ============================================================================

/**
 * 透過 Sherman-Morrison + Thomas 演算法 O(m) 求解一般循環三對角線性系統：
 *   a[i] * C_{i-1} + b[i] * C_i + c[i] * C_{i+1} = rhs[i]   (i = 0..m-1, mod m)
 * 適用於依弧長參數化之非均勻週期 3 次 B-Spline 基底係數矩陣。
 */
function solveGeneralCyclicTridiag(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  c: ArrayLike<number>,
  rhs: readonly number[],
): number[] {
  const m = rhs.length
  const gamma = -b[0]

  const diag = new Float64Array(m)
  for (let i = 0; i < m; i++) diag[i] = b[i]
  diag[0] = b[0] - gamma
  diag[m - 1] = b[m - 1] - (a[0] * c[m - 1]) / gamma

  const solveTridiag = (dVec: ArrayLike<number>): Float64Array => {
    const cPrime = new Float64Array(m)
    const dPrime = new Float64Array(m)
    cPrime[0] = c[0] / diag[0]
    dPrime[0] = dVec[0] / diag[0]
    for (let i = 1; i < m; i++) {
      const denom = diag[i] - a[i] * cPrime[i - 1]
      cPrime[i] = i < m - 1 ? c[i] / denom : 0
      dPrime[i] = (dVec[i] - a[i] * dPrime[i - 1]) / denom
    }
    const x = new Float64Array(m)
    x[m - 1] = dPrime[m - 1]
    for (let i = m - 2; i >= 0; i--) {
      x[i] = dPrime[i] - cPrime[i] * x[i + 1]
    }
    return x
  }

  const uVec = new Float64Array(m)
  uVec[0] = gamma
  uVec[m - 1] = c[m - 1]

  const y = solveTridiag(rhs)
  const z = solveTridiag(uVec)

  const vDotY = y[0] + (a[0] * y[m - 1]) / gamma
  const vDotZ = z[0] + (a[0] * z[m - 1]) / gamma
  const factor = vDotY / (1.0 + vDotZ)

  const out: number[] = new Array(m)
  for (let i = 0; i < m; i++) {
    out[i] = y[i] - factor * z[i]
  }
  return out
}

/** 針對局部 7 個節點 [t0..t6] 計算 t = t3 處之 3 個非零 3 次 B-Spline 基底權重（Cox-de Boor） */
function evalLocalCubicPeriodicBasis(localT: readonly number[], t: number): [number, number, number] {
  const N = [1.0, 0.0, 0.0, 0.0]
  const left = [0.0, 0.0, 0.0, 0.0]
  const right = [0.0, 0.0, 0.0, 0.0]
  const span = 3
  for (let j = 1; j <= 3; j++) {
    left[j] = t - localT[span + 1 - j]
    right[j] = localT[span + j] - t
    let saved = 0.0
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r]
      const temp = denom > 1e-14 ? N[r] / denom : 0.0
      N[r] = saved + right[r + 1] * temp
      saved = left[j - r] * temp
    }
    N[j] = saved
  }
  return [N[0], N[1], N[2]]
}

/**
 * Boehm 單節點插入（3 次 B-Spline）：
 * - 一般區間（含左端點 tVal = 0.0）：尋找滿足 knots[k] <= tVal < knots[k+1] 之最右側索引 k（3 <= k < ctrl.length）
 * - 右端點（tVal >= knots[ctrl.length] - 1e-12，例如 tVal = 1.0）：尋找滿足 knots[k] < tVal <= knots[k+1] 之索引 k，
 *   避免迴圈未達 knots[ctrl.length] 而誤將 1.0 插回開頭 k = 3 造成節點與控制點錯亂。
 */
function insertCubicKnot(
  ctrl: readonly Vec2D[],
  knots: readonly number[],
  tVal: number,
): { ctrl: Vec2D[]; knots: number[] } {
  const nCtrl = ctrl.length
  const domainEnd = knots[nCtrl]
  let k = -1

  if (tVal >= domainEnd - 1e-12) {
    for (let i = 3; i < nCtrl; i++) {
      if (knots[i] < tVal - 1e-15 && tVal <= knots[i + 1] + 1e-15) {
        k = i
      }
    }
  } else {
    for (let i = 3; i < nCtrl; i++) {
      if (knots[i] <= tVal + 1e-15 && tVal < knots[i + 1] - 1e-15) {
        k = i
      }
    }
  }

  if (k < 3) k = 3

  const newCtrl: Vec2D[] = new Array(nCtrl + 1)
  for (let i = 0; i <= k - 3; i++) {
    newCtrl[i] = { ...ctrl[i] }
  }
  for (let i = k - 2; i <= k; i++) {
    const denom = knots[i + 3] - knots[i]
    const alpha = denom > 1e-14 ? (tVal - knots[i]) / denom : 0.0
    newCtrl[i] = {
      x: (1.0 - alpha) * ctrl[i - 1].x + alpha * ctrl[i].x,
      y: (1.0 - alpha) * ctrl[i - 1].y + alpha * ctrl[i].y,
    }
  }
  for (let i = k + 1; i <= nCtrl; i++) {
    newCtrl[i] = { ...ctrl[i - 1] }
  }

  const newKnots = [...knots.slice(0, k + 1), tVal, ...knots.slice(k + 1)]
  return { ctrl: newCtrl, knots: newKnots }
}

/**
 * 將 m 個封閉關鍵點（CCW、已全域對齊起點）擬合為弧長參數化之 Clamped 3 次封閉 B-Spline：
 * 1. 依相鄰弦長累計弧長建立嚴格歸一化於 [0.0, 1.0] 之週期節點序列 u_0 = 0 < u_1 < ... < u_m = 1。
 * 2. 求解週期 3 次 B-Spline 插值系統取得 C2 連續控制點 C_0..C_{m-1}。
 * 3. 以精確 Boehm 節點插入將 t=0.0 與 t=1.0 各升重至 4，裁切為標準 Clamped B-Spline：
 *    - 控制點總數 = m + 3（P_0 .. P_{m+2}），首尾嚴格重合 P_0 === P_{m+2} === Q_0
 *    - 接縫處一階切線與二階曲率完全連續（C1 / C2），徹底消除接縫折痕
 *    - 節點向量長度 = m + 7：[0, 0, 0, 0, u_1, ..., u_{m-1}, 1, 1, 1, 1]
 */
function fitClosedClampedCubicBSpline(keyPts: readonly Vec2D[]): FittedBSpline2D {
  const m = keyPts.length

  // 1. 依弧長（弦長）參數化並嚴格歸一化至 [0.0, 1.0]
  const u: number[] = new Array(m + 1)
  u[0] = 0.0
  let totalLen = 0.0
  for (let i = 0; i < m; i++) {
    const a = keyPts[i]
    const b = keyPts[(i + 1) % m]
    totalLen += Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1e-6)
    u[i + 1] = totalLen
  }
  for (let i = 1; i < m; i++) {
    u[i] /= totalLen
  }
  u[m] = 1.0

  const tau = (k: number): number => {
    const q = Math.floor(k / m)
    const r = k - q * m
    return q + u[r]
  }

  // 2. 組裝並求解週期 3 次 B-Spline 循環三對角系統
  const aCoef = new Float64Array(m)
  const bCoef = new Float64Array(m)
  const cCoef = new Float64Array(m)
  const localT = new Array<number>(7)

  for (let i = 0; i < m; i++) {
    for (let j = -3; j <= 3; j++) {
      localT[j + 3] = tau(i + j)
    }
    const [wPrev, wCur, wNext] = evalLocalCubicPeriodicBasis(localT, u[i])
    aCoef[i] = wPrev
    bCoef[i] = wCur
    cCoef[i] = wNext
  }

  const cx = solveGeneralCyclicTridiag(
    aCoef,
    bCoef,
    cCoef,
    keyPts.map((p) => p.x),
  )
  const cy = solveGeneralCyclicTridiag(
    aCoef,
    bCoef,
    cCoef,
    keyPts.map((p) => p.y),
  )

  const C = (idx: number): Vec2D => {
    const j = ((idx % m) + m) % m
    return { x: cx[j], y: cy[j] }
  }

  // 3. 建立週期曲線於 [0, 1] 範圍之完整控制點（m + 3）與節點向量（m + 7），以 Boehm 節點插入升重首尾至 4
  let ctrl: Vec2D[] = new Array(m + 3)
  for (let j = 0; j < m + 3; j++) {
    ctrl[j] = C(j - 1)
  }
  let knots: number[] = new Array(m + 7)
  for (let k = 0; k < m + 7; k++) {
    knots[k] = tau(k - 3)
  }

  // 於 t = 0.0 插入 3 次（原已存在 1 次 → 共 4 重）
  for (let ins = 0; ins < 3; ins++) {
    const next = insertCubicKnot(ctrl, knots, 0.0)
    ctrl = next.ctrl
    knots = next.knots
  }
  // 於 t = 1.0 插入 3 次（原已存在 1 次 → 共 4 重）
  for (let ins = 0; ins < 3; ins++) {
    const next = insertCubicKnot(ctrl, knots, 1.0)
    ctrl = next.ctrl
    knots = next.knots
  }

  // 裁切出 [0.0, 1.0] 區間之標準 Clamped 3 次 B-Spline
  const s0 = knots.findIndex((v) => v >= -1e-12)
  let s1 = knots.length - 1
  while (s1 > s0 && knots[s1] > 1.0 + 1e-12) s1--

  const clampedKnots = knots.slice(s0, s1 + 1)
  // 確保首尾 4 個節點嚴格等於 0.0 與 1.0，且所有內部節點皆為單重節點（Multiplicity = 1，嚴格遞增）
  for (let i = 0; i < 4; i++) clampedKnots[i] = 0.0
  for (let i = 0; i < 4; i++) clampedKnots[clampedKnots.length - 1 - i] = 1.0
  const interiorEnd = clampedKnots.length - 4
  for (let i = 4; i < interiorEnd; i++) {
    const prevK = i === 4 ? 0.0 : clampedKnots[i - 1]
    if (clampedKnots[i] <= prevK + 1e-7) {
      clampedKnots[i] = Math.min(1.0 - (interiorEnd - i) * 1e-6, prevK + 1e-6)
    }
  }

  const clampedCtrl = ctrl.slice(s0, s1 - 3)
  // 確保首尾點嚴格重合（消除 1e-16 浮點誤差）
  if (clampedCtrl.length >= 2) {
    clampedCtrl[clampedCtrl.length - 1] = { ...clampedCtrl[0] }
  }

  return {
    degree: 3,
    closed: true,
    knots: clampedKnots,
    controlPoints: clampedCtrl,
    keyPointCount: m,
  }
}

// ============================================================================
// 開放折線之標準 Clamped 3 次 B-Spline 插值（Piegl & Tiller 全域插值）
// ============================================================================

/** 計算單一參數 u 於節點向量 knots 上之所有 p 次非零 B-Spline 基底函數值（Cox-de Boor） */
function evaluateBSplineBasis(
  nCtrl: number,
  degree: number,
  knots: readonly number[],
  u: number,
): Float64Array {
  const basis = new Float64Array(nCtrl)
  if (u <= knots[degree]) {
    basis[0] = 1.0
    return basis
  }
  if (u >= knots[nCtrl]) {
    basis[nCtrl - 1] = 1.0
    return basis
  }

  // 尋找 u 所屬區間 span：knots[span] <= u < knots[span + 1]
  let span = degree
  for (let i = degree; i < nCtrl; i++) {
    if (u >= knots[i] && u < knots[i + 1]) {
      span = i
      break
    }
  }

  const N = new Float64Array(degree + 1)
  const left = new Float64Array(degree + 1)
  const right = new Float64Array(degree + 1)
  N[0] = 1.0

  for (let j = 1; j <= degree; j++) {
    left[j] = u - knots[span + 1 - j]
    right[j] = knots[span + j] - u
    let saved = 0.0
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r]
      const temp = denom > 1e-14 ? N[r] / denom : 0.0
      N[r] = saved + right[r + 1] * temp
      saved = left[j - r] * temp
    }
    N[j] = saved
  }

  for (let j = 0; j <= degree; j++) {
    basis[span - degree + j] = N[j]
  }
  return basis
}

/** 帶部分主元選取之小型稠密線性系統求解器 A * [x, y] = [bx, by]（m <= 64） */
function solveLinearSystem2D(A: Float64Array[], rhs: readonly Vec2D[]): Vec2D[] {
  const n = rhs.length
  const mat = A.map((row) => Float64Array.from(row))
  const bx = Float64Array.from(rhs, (p) => p.x)
  const by = Float64Array.from(rhs, (p) => p.y)

  for (let col = 0; col < n; col++) {
    let pivot = col
    let maxAbs = Math.abs(mat[col][col])
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(mat[r][col])
      if (v > maxAbs) {
        maxAbs = v
        pivot = r
      }
    }
    if (pivot !== col) {
      const tmpRow = mat[col]
      mat[col] = mat[pivot]
      mat[pivot] = tmpRow
      const tx = bx[col]
      bx[col] = bx[pivot]
      bx[pivot] = tx
      const ty = by[col]
      by[col] = by[pivot]
      by[pivot] = ty
    }

    const diag = mat[col][col]
    if (Math.abs(diag) < 1e-14) continue

    for (let r = col + 1; r < n; r++) {
      const f = mat[r][col] / diag
      if (Math.abs(f) < 1e-15) continue
      for (let c = col; c < n; c++) {
        mat[r][c] -= f * mat[col][c]
      }
      bx[r] -= f * bx[col]
      by[r] -= f * by[col]
    }
  }

  const out: Vec2D[] = new Array(n)
  for (let r = n - 1; r >= 0; r--) {
    let sx = bx[r]
    let sy = by[r]
    for (let c = r + 1; c < n; c++) {
      sx -= mat[r][c] * out[c].x
      sy -= mat[r][c] * out[c].y
    }
    const diag = mat[r][r]
    out[r] =
      Math.abs(diag) > 1e-14
        ? { x: sx / diag, y: sy / diag }
        : { x: rhs[r].x, y: rhs[r].y }
  }
  return out
}

/** 將開放關鍵點列（m >= 3）擬合為標準 Clamped 3 次 B-Spline */
function fitOpenClampedCubicBSpline(keyPts: readonly Vec2D[]): FittedBSpline2D {
  const m = keyPts.length

  // 3 點開放曲線：以二次貝茲插值中點後升階為標準 3 次 Clamped B-Spline（4 個控制點）
  if (m === 3) {
    const q0 = keyPts[0]
    const q1 = keyPts[1]
    const q2 = keyPts[2]
    const qMid: Vec2D = {
      x: 2 * q1.x - 0.5 * (q0.x + q2.x),
      y: 2 * q1.y - 0.5 * (q0.y + q2.y),
    }
    return {
      degree: 3,
      closed: false,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [
        { ...q0 },
        { x: (q0.x + 2 * qMid.x) / 3, y: (q0.y + 2 * qMid.y) / 3 },
        { x: (q2.x + 2 * qMid.x) / 3, y: (q2.y + 2 * qMid.y) / 3 },
        { ...q2 },
      ],
      keyPointCount: 3,
    }
  }

  // 弦長參數化 t_0 = 0 < t_1 < ... < t_{m-1} = 1
  const params: number[] = new Array(m)
  params[0] = 0.0
  let totalChord = 0.0
  for (let i = 1; i < m; i++) {
    totalChord += Math.hypot(keyPts[i].x - keyPts[i - 1].x, keyPts[i].y - keyPts[i - 1].y)
    params[i] = totalChord
  }
  if (totalChord > EPS) {
    for (let i = 1; i < m - 1; i++) params[i] /= totalChord
  } else {
    for (let i = 1; i < m - 1; i++) params[i] = i / (m - 1)
  }
  params[m - 1] = 1.0

  // Piegl & Tiller 節點平均法（保證滿足 Schoenberg-Whitney 非奇異條件）
  const degree = 3
  const knots: number[] = new Array(m + degree + 1)
  for (let i = 0; i <= degree; i++) knots[i] = 0.0
  for (let j = 1; j <= m - degree - 1; j++) {
    knots[j + degree] = (params[j] + params[j + 1] + params[j + 2]) / 3.0
  }
  for (let i = m; i < m + degree + 1; i++) knots[i] = 1.0

  // 組裝 m x m 基底函數矩陣並求解控制點
  const A: Float64Array[] = new Array(m)
  for (let i = 0; i < m; i++) {
    A[i] = evaluateBSplineBasis(m, degree, knots, params[i])
  }
  const controlPoints = solveLinearSystem2D(A, keyPts)
  // 確保首尾端點精確無浮點漂移
  controlPoints[0] = { ...keyPts[0] }
  controlPoints[m - 1] = { ...keyPts[m - 1] }

  return {
    degree: 3,
    closed: false,
    knots,
    controlPoints,
    keyPointCount: m,
  }
}

// ============================================================================
// 對外主入口：將單一 PolylineChain 轉為平滑 3 次 Clamped B-Spline（或單線段）
// ============================================================================

/** 將兩點直線轉為單一標準 Clamped 3 次 B-Spline（4 個共線控制點，絕不退回 Entity 110） */
function fitStraightSegmentCubicBSpline(p0: Vec2D, p1: Vec2D): FittedBSpline2D {
  return {
    degree: 3,
    closed: false,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [
      { ...p0 },
      { x: (2 * p0.x + p1.x) / 3, y: (2 * p0.y + p1.y) / 3 },
      { x: (p0.x + 2 * p1.x) / 3, y: (p0.y + 2 * p1.y) / 3 },
      { ...p1 },
    ],
    keyPointCount: 2,
  }
}

/**
 * 將折線鏈（封閉迴路或開放折線）嚴格轉換為唯一一筆平滑 Clamped 3 次 B-Spline（Entity 126）：
 * - 封閉迴路：自交微環清理 → 均勻弧長預採樣去噪（與原始網格密度完全脫鉤）→
 *   統一逆時針（CCW）並以全域 +U 極值對齊第 0 起點 → 固定等弧長重採樣為 N = 20～40 點（預設 28）→
 *   輸出唯一 Clamped 3 次封閉 B-Spline（內部節點全單重嚴格遞增、首尾 4 重 Clamped、C2 連續）。
 * - 開放折線：同樣輸出唯一 Clamped 3 次 B-Spline（絕不輸出 Entity 110）。
 */
export function fitChainToSmoothBSpline(
  chain: PolylineChain,
  options: SmoothSplineOptions,
): FittedChainResult | null {
  const tol = clamp(Number.isFinite(options.toleranceMm) ? options.toleranceMm : 0.4, 0.1, 1.5)
  const cleaned = cleanPoints(chain.points, chain.closed)

  if (chain.closed) {
    if (cleaned.length < 3) return null
    // 1. 自交微環與回折尖刺清理（Micro-Loop Killer）
    const noLoops = removeSelfIntersectionsAndSpikes(cleaned, true)
    if (noLoops.length < 3) return null
    const rawPerimeter = polylineLength(noLoops, true)
    if (rawPerimeter <= EPS) return null

    // 2. 先等弧長預採樣至固定解析度再做 2 次平滑濾波，使平滑強度與原始網格面數完全脫鉤
    const targetCount = chooseClosedKeyPointCount(rawPerimeter, tol)
    const preSampleCount = Math.max(targetCount * 4, 48)
    const preSampled = resampleClosedRing(noLoops, preSampleCount)
    const smoothed = smoothClosedRing(preSampled, 2)
    const cleanSmoothed = removeSelfIntersectionsAndSpikes(smoothed, true)
    if (cleanSmoothed.length < 3) return null

    // 3. 統一 CCW 並以全域 +U 極值對齊第 0 點
    const aligned = alignClosedRingPhase(cleanSmoothed, {
      globalCentroid: options.globalCentroid,
    })
    const perimeter = polylineLength(aligned, true)
    if (perimeter <= EPS) return null

    // 4. 等弧長均勻重採樣為固定 N = 20～40（預設 28）並輸出唯一 Clamped 3 次 B-Spline
    const finalCount = chooseClosedKeyPointCount(perimeter, tol)
    const resampled = resampleClosedRing(aligned, finalCount)
    if (resampled.length < 3) return null

    return {
      kind: 'spline',
      spline: fitClosedClampedCubicBSpline(resampled),
    }
  }

  // 開放線段：同樣嚴格輸出唯一 Clamped 3 次 B-Spline（不退回 Entity 110）
  const openClean = removeSelfIntersectionsAndSpikes(cleaned, false)
  if (openClean.length < 2) return null
  const totalLen = polylineLength(openClean, false)
  if (totalLen <= EPS) return null

  if (openClean.length === 2) {
    return {
      kind: 'spline',
      spline: fitStraightSegmentCubicBSpline(openClean[0], openClean[1]),
    }
  }

  const targetCount = chooseClosedKeyPointCount(totalLen, tol)
  const preSampled = resampleOpenChain(openClean, Math.max(targetCount * 3, 24))
  const smoothed = smoothOpenChain(preSampled, 2)
  const simplified = douglasPeucker(smoothed, tol * 0.25)
  if (simplified.length <= 2) {
    return {
      kind: 'spline',
      spline: fitStraightSegmentCubicBSpline(smoothed[0], smoothed[smoothed.length - 1]),
    }
  }

  const openCount = clamp(Math.min(targetCount, simplified.length), 3, 40)
  const keyPts = resampleOpenChain(smoothed, openCount)
  return {
    kind: 'spline',
    spline: fitOpenClampedCubicBSpline(keyPts),
  }
}

/**
 * 將折線鏈平滑去噪並簡化為高相容乾淨折線（供 DXF 平滑模式以標準 LWPOLYLINE / LINE 輸出，
 * 避免 R12/R2000 SPLINE 實體於 Shapr3D 匯入時遺失線條）。
 */
export function fitChainToSmoothPolyline(
  chain: PolylineChain,
  options: SmoothSplineOptions,
): FittedPolylineResult | null {
  const tol = clamp(Number.isFinite(options.toleranceMm) ? options.toleranceMm : 0.4, 0.1, 1.5)
  const cleaned = cleanPoints(chain.points, chain.closed)

  if (chain.closed) {
    if (cleaned.length < 3) return null
    const rawPerimeter = polylineLength(cleaned, true)
    // 濾除極短雜訊碎環
    if (rawPerimeter < Math.max(0.2, tol * 0.5)) return null

    const noLoops = removeSelfIntersectionsAndSpikes(cleaned, true)
    if (noLoops.length < 3) return null
    const smoothed = smoothClosedRing(noLoops, 2)
    const cleanSmoothed = removeSelfIntersectionsAndSpikes(smoothed, true)
    if (cleanSmoothed.length < 3) return null
    const aligned = alignClosedRingPhase(cleanSmoothed, {
      globalCentroid: options.globalCentroid,
      prevStartPoint: options.prevStartPoint,
    })
    const perimeter = polylineLength(aligned, true)
    if (perimeter <= EPS) return null

    // 等弧長重採樣為乾淨均勻輪廓點（無雜訊與微碎段），閉合 LWPOLYLINE 不重複尾點
    const targetCount = chooseClosedKeyPointCount(perimeter, tol)
    const resampled = resampleClosedRing(aligned, targetCount)
    if (resampled.length < 3) return null

    return {
      kind: 'polyline',
      points: resampled,
      closed: true,
    }
  }

  // 開放線段：濾除極短碎段
  if (cleaned.length < 2) return null
  const totalLen = polylineLength(cleaned, false)
  if (totalLen < Math.max(0.15, tol * 0.4)) return null

  if (cleaned.length === 2) {
    return {
      kind: 'line',
      x1: cleaned[0].x,
      y1: cleaned[0].y,
      x2: cleaned[1].x,
      y2: cleaned[1].y,
    }
  }

  const smoothPasses = cleaned.length >= 10 ? 2 : cleaned.length >= 5 ? 1 : 0
  const smoothed = smoothOpenChain(cleaned, smoothPasses)
  const simplified = douglasPeucker(smoothed, tol * 0.35)
  if (simplified.length <= 2) {
    return {
      kind: 'line',
      x1: smoothed[0].x,
      y1: smoothed[0].y,
      x2: smoothed[smoothed.length - 1].x,
      y2: smoothed[smoothed.length - 1].y,
    }
  }

  return {
    kind: 'polyline',
    points: simplified,
    closed: false,
  }
}
