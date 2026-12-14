// SPDX-License-Identifier: AGPL-3.0-only
// 純前端標準 ASCII IGES 5.3 (.igs) 3D 空間線框與樣條曲線匯出器（嚴格 80 字元定寬行格式）。
// 專為解決 Shapr3D 匯入多層 DXF 時強制壓平至 Z=0 與碎直線放樣破面問題而設計：
// - 平滑曲線模式（預設）：將封閉／開放輪廓擬合為標準 Clamped 3 次 B-Spline，以 Entity 126（PROP3=1 多項式形式）寫入真實 3D 世界座標
// - 原始折線模式：直線段輸出 Entity 110 (Line)
// - 圓與圓弧：Entity 100 (Circular Arc)，將真實 Z 高度寫入 ZT 參數（非 Z 軸自動搭配 Entity 124 變換矩陣，固定逆時針 CCW）
// 單位固定為毫米（Global Units Flag = 2, 2HMM）。

import {
  arcSweep,
  buildLineChains,
  computeBounds2D,
  douglasPeucker,
  stitchPolylineChains,
  type ArcEntity2D,
  type CircleEntity2D,
  type LineEntity2D,
  type PolylineChain,
  type SectionAxis,
  type SectionEntity2D,
  type Vec2D,
} from './sectionGeometry'
import {
  computeClosedRingCentroid,
  fitChainToSmoothBSpline,
  type ExportCurveMode,
  type FittedBSpline2D,
} from './splineFitter'

export interface IgesLayerInput {
  /** 剖面圖層名稱（註記於 Start 區段與除錯資訊） */
  layerName: string
  /** 該剖面的 2D 實體清單（該軸向局部 (u, v) 座標，單位毫米） */
  entities: readonly SectionEntity2D[]
  /** 剖面法向量軸向（預設 'Z'） */
  axis?: SectionAxis
  /** 該剖面沿法向量軸之世界座標位置（單位毫米；相容舊欄位 z） */
  offset?: number
  /** 舊欄位相容：Z 軸高度（單位毫米） */
  z?: number
  /** 選用 IGES 顏色索引（1~8）；未指定時依序輪換 */
  colorIndex?: number
}

export interface IgesExportOptions {
  /** 輪廓線條模式：'spline'（平滑 3 次 Clamped B-Spline，預設）、'sharp'（保角精簡折線）或 'polyline'（原始逐段直線） */
  curveMode?: ExportCurveMode
  /** 平滑強度／簡化公差（單位 mm，預設 0.4） */
  splineToleranceMm?: number
  /** 保角精簡折線模式之 RDP 簡化公差（單位 mm，預設 0.15） */
  sharpToleranceMm?: number
}

export interface MultiLayerIgesResult {
  iges: string
  layerCount: number
  entityCount: number
  splineCount: number
  /** 原始直線段總數（供保角精簡模式顯示減點成果） */
  rawLineCount: number
  /** 精簡後輸出之直線段總數（Entity 110 數量） */
  simplifiedLineCount: number
  layerNames: string[]
}

/** IGES 標準顏色編號輪換（1=黑, 2=紅, 3=綠, 4=藍, 5=黃, 6=洋紅, 7=青, 8=白；避開黑/白取高對比色） */
const IGES_COLOR_PALETTE = [7, 5, 3, 2, 6, 4]

/** 僅保留可列印 ASCII（排除逗號與分號以外的控制字元）以確保 Hollerith 字串安全 */
function sanitizeAscii(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^\x20-\x7E]/g, '_').trim()
  return cleaned || fallback
}

/** IGES Hollerith 字串格式：<長度>H<內容> */
function hollerith(text: string): string {
  return `${text.length}H${text}`
}

/** 格式化 IGES 浮點數（避免 -0 與指數雜訊，保持高精準度） */
function fmtReal(n: number): string {
  const v = !Number.isFinite(n) || Math.abs(n) < 1e-9 ? 0 : n
  // 去掉多餘尾零，保留小數點以符合實數格式（例如 12.5、0.0）
  const s = v.toFixed(6).replace(/0+$/, '')
  return s.endsWith('.') ? `${s}0` : s
}

/** 右對齊固定寬度（超過寬度時截斷左側以維持 80 欄定寬） */
function padRightAlign(val: string | number, width: number): string {
  const s = String(val)
  if (s.length >= width) return s.slice(s.length - width)
  return ' '.repeat(width - s.length) + s
}

/** 左對齊固定寬度（超過寬度時截斷右側以維持 80 欄定寬） */
function padLeftAlign(val: string, width: number): string {
  if (val.length >= width) return val.slice(0, width)
  return val + ' '.repeat(width - val.length)
}

/** 產生 IGES 5.1/5.2 相容 13 字元時間戳：YYMMDD.HHMMSS（13HYYMMDD.HHMMSS） */
function igesTimestamp(now = new Date()): string {
  const p2 = (v: number) => String(v).padStart(2, '0')
  return (
    `${String(now.getFullYear()).slice(-2)}${p2(now.getMonth() + 1)}${p2(now.getDate())}.` +
    `${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`
  )
}

/**
 * 將參數清單（以逗號分隔、分號結尾）換行包裝為固定寬度行（每行不超過 maxCols），
 * 盡量在參數邊界換行，避免切斷數值或 Hollerith 字串。
 */
function wrapIgesRecord(params: readonly string[], maxCols: number): string[] {
  const lines: string[] = []
  let current = ''

  for (let i = 0; i < params.length; i++) {
    const isLast = i === params.length - 1
    const token = params[i] + (isLast ? ';' : ',')

    if (current.length === 0) {
      if (token.length <= maxCols) {
        current = token
      } else {
        // 極長單一 token（例如超長檔名）強制切分
        for (let off = 0; off < token.length; off += maxCols) {
          const chunk = token.slice(off, off + maxCols)
          if (off + maxCols < token.length) lines.push(chunk)
          else current = chunk
        }
      }
    } else if (current.length + token.length <= maxCols) {
      current += token
    } else {
      lines.push(current)
      if (token.length <= maxCols) {
        current = token
      } else {
        current = ''
        for (let off = 0; off < token.length; off += maxCols) {
          const chunk = token.slice(off, off + maxCols)
          if (off + maxCols < token.length) lines.push(chunk)
          else current = chunk
        }
      }
    }
  }

  if (current.length > 0) lines.push(current)
  return lines
}

/** 依單行 72 欄 + 區段碼 1 欄 + 7 欄序號 = 嚴格 80 字元組裝 S/G/D/T 行 */
function formatSectionLine(content72: string, sectionCode: 'S' | 'G' | 'D' | 'T', seq: number): string {
  return `${padLeftAlign(content72, 72)}${sectionCode}${padRightAlign(seq, 7)}`
}

/** 依 64 欄參數 + 1 空白 + 7 欄 DE 指標 + 'P' + 7 欄序號 = 嚴格 80 字元組裝 P 行 */
function formatParamLine(content64: string, dePtr: number, seq: number): string {
  return `${padLeftAlign(content64, 64)} ${padRightAlign(dePtr, 7)}P${padRightAlign(seq, 7)}`
}

/** 產生單一實體的 2 行 Directory Entry（每行 9 欄 × 8 字元 = 72 字元） */
function formatDirectoryEntry(opts: {
  entityType: number
  pdStart: number
  pdLineCount: number
  level: number
  color: number
  label: string
  deSeq: number
  /** Transformation Matrix DE 指標（0 = 單位矩陣；非 Z 軸圓弧指向 Entity 124） */
  xformPtr?: number
}): [string, string] {
  const typeField = padRightAlign(opts.entityType, 8)
  const line1Content =
    typeField +
    padRightAlign(opts.pdStart, 8) +
    padRightAlign(0, 8) + // Structure
    padRightAlign(1, 8) + // Line Font Pattern: 1 = Solid
    padRightAlign(opts.level, 8) + // Level (Layer)
    padRightAlign(0, 8) + // View
    padRightAlign(opts.xformPtr ?? 0, 8) + // Transformation Matrix (0 = Identity)
    padRightAlign(0, 8) + // Label Display Associativity
    '00000000' // Status Number: visible, independent, geometry

  const line2Content =
    typeField +
    padRightAlign(0, 8) + // Line Weight Number
    padRightAlign(opts.color, 8) + // Color Number
    padRightAlign(opts.pdLineCount, 8) + // Parameter Line Count
    padRightAlign(0, 8) + // Form Number
    '        ' + // Reserved
    '        ' + // Reserved
    padRightAlign(opts.label.slice(0, 8), 8) + // Entity Label
    padRightAlign(0, 8) // Entity Subscript Number

  return [
    formatSectionLine(line1Content, 'D', opts.deSeq),
    formatSectionLine(line2Content, 'D', opts.deSeq + 1),
  ]
}

/** 依剖面軸向將局部 2D (u, v) 映射回世界 3D (x, y, z) */
function mapTo3D(axis: SectionAxis, offset: number, u: number, v: number): [number, number, number] {
  if (axis === 'X') return [offset, u, v]
  if (axis === 'Y') return [u, offset, v]
  return [u, v, offset]
}

/**
 * 產生非 Z 軸平面之 IGES Entity 124（Transformation Matrix）參數：
 * - X 軸（YZ 平面）：local (u, v, 0) -> world (offset, u, v)，det(R) = +1
 * - Y 軸（XZ 平面）：local (u, v, 0) -> world (u, offset, v)，det(R) = +1
 */
function xformMatrixParams(axis: 'X' | 'Y', offset: number): string[] {
  const off = fmtReal(offset)
  if (axis === 'X') {
    // R = [[0,0,1],[1,0,0],[0,1,0]], T = [offset, 0, 0]
    return ['124', '0.0', '0.0', '1.0', off, '1.0', '0.0', '0.0', '0.0', '0.0', '1.0', '0.0', '0.0']
  }
  // Y 軸：R = [[1,0,0],[0,0,-1],[0,1,0]], T = [0, offset, 0]
  return ['124', '1.0', '0.0', '0.0', '0.0', '0.0', '0.0', '-1.0', off, '0.0', '1.0', '0.0', '0.0']
}

function lineParams(e: LineEntity2D, axis: SectionAxis, offset: number): string[] {
  const [x1, y1, z1] = mapTo3D(axis, offset, e.x1, e.y1)
  const [x2, y2, z2] = mapTo3D(axis, offset, e.x2, e.y2)
  return ['110', fmtReal(x1), fmtReal(y1), fmtReal(z1), fmtReal(x2), fmtReal(y2), fmtReal(z2)]
}

function circleParams(c: CircleEntity2D, z: number): string[] {
  // IGES Entity 100：起點與終點相同即代表完整圓（CCW）
  const sx = fmtReal(c.cx + c.r)
  const sy = fmtReal(c.cy)
  return ['100', fmtReal(z), fmtReal(c.cx), fmtReal(c.cy), sx, sy, sx, sy]
}

function arcParams(a: ArcEntity2D, z: number): string[] {
  // IGES Entity 100 固定為逆時針（CCW）從 (X2, Y2) 掃至 (X3, Y3)；若內部為順時針則交換起訖角
  const startAng = a.ccw ? a.startAngle : a.endAngle
  const endAng = a.ccw ? a.endAngle : a.startAngle
  const x2 = a.cx + a.r * Math.cos(startAng)
  const y2 = a.cy + a.r * Math.sin(startAng)
  const x3 = a.cx + a.r * Math.cos(endAng)
  const y3 = a.cy + a.r * Math.sin(endAng)
  return [
    '100',
    fmtReal(z),
    fmtReal(a.cx),
    fmtReal(a.cy),
    fmtReal(x2),
    fmtReal(y2),
    fmtReal(x3),
    fmtReal(y3),
  ]
}

/**
 * 以 Boehm 節點插入法將封閉 3 次 Clamped B-Spline（參數域 [0, 1]）在 u = 0.5 處精準對切為
 * 兩條開放的 C2 連續 3 次 B-Spline，避開 Shapr3D 草圖核心丟棄單條封閉 B-Spline（P_0 == P_K）的問題。
 */
function splitClosedBSplineAtHalf(spline: FittedBSpline2D): [FittedBSpline2D, FittedBSpline2D] {
  const p = 3
  const u = 0.5
  let knots = [...spline.knots]
  let pts = spline.controlPoints.map((pt) => ({ ...pt }))

  const countMult = (ks: readonly number[]) => {
    let c = 0
    for (let i = 0; i < ks.length; i++) {
      if (Math.abs(ks[i] - u) < 1e-9) c++
    }
    return c
  }

  // 反覆於 u = 0.5 插入節點直到重複度達到 p = 3
  while (countMult(knots) < p) {
    let k = -1
    for (let i = p; i < pts.length; i++) {
      if (knots[i] <= u + 1e-12 && u < knots[i + 1] - 1e-12) {
        k = i
      }
    }
    if (k < p) k = p

    const newPts: Vec2D[] = new Array(pts.length + 1)
    for (let i = 0; i <= k - p; i++) {
      newPts[i] = { ...pts[i] }
    }
    for (let i = k - p + 1; i <= k; i++) {
      const denom = knots[i + p] - knots[i]
      const alpha = denom > 1e-14 ? (u - knots[i]) / denom : 0.0
      newPts[i] = {
        x: (1.0 - alpha) * pts[i - 1].x + alpha * pts[i].x,
        y: (1.0 - alpha) * pts[i - 1].y + alpha * pts[i].y,
      }
    }
    for (let i = k + 1; i <= pts.length; i++) {
      newPts[i] = { ...pts[i - 1] }
    }

    knots = [...knots.slice(0, k + 1), u, ...knots.slice(k + 1)]
    pts = newPts
  }

  // 找出 u = 0.5 的第一個與最後一個索引
  let firstIdx = -1
  let lastIdx = -1
  for (let i = 0; i < knots.length; i++) {
    if (Math.abs(knots[i] - u) < 1e-9) {
      if (firstIdx === -1) firstIdx = i
      lastIdx = i
    }
  }

  // 左半段：取至 0.5 最後一個索引並再補一顆 0.5（Clamped 4 重尾節點），歸一化至 [0.0, 1.0]
  const rawLeftKnots = [...knots.slice(0, lastIdx + 1), u]
  const tLeft = rawLeftKnots.map((t) => t / u)
  for (let i = 0; i < 4; i++) tLeft[i] = 0.0
  for (let i = 0; i < 4; i++) tLeft[tLeft.length - 1 - i] = 1.0
  const nLeft = tLeft.length - 4
  const leftPts = pts.slice(0, nLeft).map((pt) => ({ ...pt }))

  // 右半段：從 0.5 第一個索引起並在最前面補一顆 0.5（Clamped 4 重首節點），歸一化至 [0.0, 1.0]
  const rawRightKnots = [u, ...knots.slice(firstIdx)]
  const tRight = rawRightKnots.map((t) => (t - u) / (1.0 - u))
  for (let i = 0; i < 4; i++) tRight[i] = 0.0
  for (let i = 0; i < 4; i++) tRight[tRight.length - 1 - i] = 1.0
  const nRight = tRight.length - 4
  const rightPts = pts.slice(nLeft - 1, nLeft - 1 + nRight).map((pt) => ({ ...pt }))

  // 確保左右兩段首尾端點嚴格重合以維持完整 C2 連續封閉輪廓
  if (leftPts.length > 0 && rightPts.length > 0) {
    rightPts[0] = { ...leftPts[leftPts.length - 1] }
    rightPts[rightPts.length - 1] = { ...leftPts[0] }
  }

  return [
    {
      degree: 3,
      closed: false,
      knots: tLeft,
      controlPoints: leftPts,
      keyPointCount: spline.keyPointCount,
    },
    {
      degree: 3,
      closed: false,
      knots: tRight,
      controlPoints: rightPts,
      keyPointCount: spline.keyPointCount,
    },
  ]
}

/**
 * 組裝 IGES Entity 126（Rational B-Spline Curve, PROP3 = 1 多項式形式）參數清單：
 * - K = controlPoints.length - 1，M = 3（3 次 B-Spline）
 * - PROP1 = 0（非平面強制標記）
 * - PROP2 = 0（開放曲線）
 * - PROP3 = 1（多項式 Polynomial，所有權重為 1.0）
 * - PROP4 = 0（非週期 Clamped 節點向量，頭尾各重複 M+1 = 4 次）
 * - 尾端參數固定為 V0=0.0, V1=1.0, XNORM=0.0, YNORM=0.0, ZNORM=0.0
 * - 控制點直接寫入 3D 世界座標（無需 Entity 124 變換矩陣）
 */
function bsplineCurve126Params(
  spline: FittedBSpline2D,
  axis: SectionAxis,
  offset: number,
): string[] {
  const numCtrl = spline.controlPoints.length
  const K = numCtrl - 1
  const M = spline.degree

  const params: string[] = [
    '126',
    String(K),
    String(M),
    '0', // PROP1: 0 = Non-planar forced flag
    '0', // PROP2: 0 = Open curve
    '1', // PROP3: 1 = Polynomial (non-rational, all weights = 1.0)
    '0', // PROP4: 0 = Non-periodic (Clamped knot vector)
  ]

  // 節點向量 T(-M) .. T(N+M)，總長 K + M + 2，正規化於 [0.0, 1.0]
  for (const knot of spline.knots) {
    params.push(fmtReal(knot))
  }

  // 權重 W(0) .. W(K) 全為 1.0
  for (let i = 0; i < numCtrl; i++) {
    params.push('1.0')
  }

  // 控制點 3D 世界座標 (X(i), Y(i), Z(i))
  for (const cp of spline.controlPoints) {
    const [wx, wy, wz] = mapTo3D(axis, offset, cp.x, cp.y)
    params.push(fmtReal(wx), fmtReal(wy), fmtReal(wz))
  }

  // 參數定義域 [V(0), V(1)] 與法向量 (XNORM, YNORM, ZNORM) 固定為 0.0
  params.push('0.0', '1.0', '0.0', '0.0', '0.0')
  return params
}

/** 計算折線或封閉環的總弧長（單位 mm） */
function chainTotalLength(ch: PolylineChain): number {
  const pts = ch.points
  if (pts.length < 2) return 0
  let total = 0
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  }
  if (ch.closed) {
    const first = pts[0]
    const last = pts[pts.length - 1]
    if (Math.hypot(last.x - first.x, last.y - first.y) > 1e-6) {
      total += Math.hypot(last.x - first.x, last.y - first.y)
    }
  }
  return total
}

/**
 * 將單一剖面層的所有 2D 圖元統一組裝為完整輪廓鏈（供平滑曲線模式嚴格輸出單一 Entity 126）：
 * - LineEntity2D 與離散化後的 ArcEntity2D 一起送入兩階段 buildLineChains，並針對掃描微裂縫補做開放端點縫合。
 * - CircleEntity2D 直接轉為標準閉合迴路，與其他封閉輪廓共用相同的 N=20~40 重採樣與 +U 對齊管線。
 * - 若該層已存在有效封閉輪廓，自動濾除殘留的微小碎屑與極短開放毛刺，確保 1 條封閉輪廓嚴格輸出 1 筆 Entity 126。
 */
function buildSplineContoursForLayer(entities: readonly SectionEntity2D[]): PolylineChain[] {
  const lines: LineEntity2D[] = []
  const circleChains: PolylineChain[] = []
  let syntheticId = -1

  for (const e of entities) {
    if (e.kind === 'line') {
      if (Math.hypot(e.x2 - e.x1, e.y2 - e.y1) > 1e-6) {
        lines.push(e)
      }
    } else if (e.kind === 'arc') {
      if (e.r <= 1e-6) continue
      const sweep = arcSweep(e)
      const steps = Math.max(8, Math.ceil(Math.abs(sweep) / 0.05))
      let prevX = e.cx + e.r * Math.cos(e.startAngle)
      let prevY = e.cy + e.r * Math.sin(e.startAngle)
      for (let i = 1; i <= steps; i++) {
        const ang = e.startAngle + (sweep * i) / steps
        const curX = e.cx + e.r * Math.cos(ang)
        const curY = e.cy + e.r * Math.sin(ang)
        if (Math.hypot(curX - prevX, curY - prevY) > 1e-6) {
          lines.push({
            id: syntheticId--,
            kind: 'line',
            x1: prevX,
            y1: prevY,
            x2: curX,
            y2: curY,
          })
          prevX = curX
          prevY = curY
        }
      }
    } else if (e.kind === 'circle') {
      if (e.r <= 1e-6) continue
      const steps = 64
      const pts: Vec2D[] = []
      for (let i = 0; i <= steps; i++) {
        const ang = (i / steps) * Math.PI * 2
        pts.push({
          x: e.cx + e.r * Math.cos(ang),
          y: e.cy + e.r * Math.sin(ang),
        })
      }
      circleChains.push({ points: pts, closed: true })
    }
  }

  let chains = lines.length > 0 ? buildLineChains(lines) : []
  if (chains.some((ch) => !ch.closed)) {
    chains = stitchPolylineChains(chains, 2.0, 3.0)
  }
  const combined = [...chains, ...circleChains]

  let maxClosedPerim = 0
  const measured = combined.map((ch) => {
    const len = chainTotalLength(ch)
    if (ch.closed && len > maxClosedPerim) maxClosedPerim = len
    return { ch, len }
  })

  const filtered: PolylineChain[] = []
  for (const { ch, len } of measured) {
    if (ch.closed) {
      if (len < 0.5) continue
      if (maxClosedPerim > 20 && len < 2.0 && len < maxClosedPerim * 0.01) continue
      filtered.push(ch)
    } else {
      if (len < 0.5) continue
      // 若該層已有主封閉輪廓，濾除附著於分岔或雜訊的短開放碎段
      if (maxClosedPerim > 0 && len < Math.max(1.5, maxClosedPerim * 0.02)) continue
      filtered.push(ch)
    }
  }
  return filtered
}

export const MIN_SHARP_EDGE_MM = 0.01
export const DEFAULT_SHARP_TOLERANCE_MM = 0.08
const LONG_STRAIGHT_EDGE_MM = 3.0
const COLLINEAR_ANGLE_DEG = 2.0
const COLLINEAR_COS_THRESHOLD = Math.cos((COLLINEAR_ANGLE_DEG * Math.PI) / 180)

/** 計算封閉多邊形有號面積（> 0 為逆時針 CCW，< 0 為順時針 CW） */
function signedPolygonArea(ring: readonly Vec2D[]): number {
  const n = ring.length
  if (n < 3) return 0
  let sum = 0
  for (let i = 0; i < n; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % n]
    sum += a.x * b.y - b.x * a.y
  }
  return sum * 0.5
}

/** 清理折線或封閉環中長度小於 minEdgeMm 的極短退化邊 */
function pruneShortEdges(points: readonly Vec2D[], closed: boolean, minEdgeMm: number): Vec2D[] {
  const out: Vec2D[] = []
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue
    if (out.length === 0 || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) >= minEdgeMm) {
      out.push({ x: p.x, y: p.y })
    }
  }
  if (closed) {
    while (out.length > 1) {
      const first = out[0]
      const last = out[out.length - 1]
      if (Math.hypot(last.x - first.x, last.y - first.y) < minEdgeMm) {
        out.pop()
      } else {
        break
      }
    }
  }
  return out
}

/**
 * 判斷中點 B 相對於前後頂點 A、C 是否可視為共線冗餘點：
 * - 連續長直邊（兩段總長 > 3 mm）且夾角偏差 < 2° 時優先合併成單條直線；
 * - 短彎角處（<= 3 mm）僅在中點垂直偏移 < epsilon * 0.5 時合併，避免小圓角被過度削平。
 */
function isCollinearRedundant(
  a: Vec2D,
  b: Vec2D,
  c: Vec2D,
  epsilon: number,
  longEdgeOnly = false,
): boolean {
  const v1x = b.x - a.x
  const v1y = b.y - a.y
  const v2x = c.x - b.x
  const v2y = c.y - b.y
  const len1 = Math.hypot(v1x, v1y)
  const len2 = Math.hypot(v2x, v2y)
  if (len1 < MIN_SHARP_EDGE_MM || len2 < MIN_SHARP_EDGE_MM) return true

  const acx = c.x - a.x
  const acy = c.y - a.y
  const lenAC = Math.hypot(acx, acy)
  if (lenAC < 1e-9) return false

  // 確保 B 投影落於線段 AC 之間，避免誤合併 180° 折返銳角
  const dotA = v1x * acx + v1y * acy
  const dotC = (b.x - c.x) * (a.x - c.x) + (b.y - c.y) * (a.y - c.y)
  if (dotA < 0 || dotC < 0) return false

  const cosTheta = (v1x * v2x + v1y * v2y) / (len1 * len2)
  const isLongStraight = len1 + len2 > LONG_STRAIGHT_EDGE_MM
  if (isLongStraight && cosTheta > COLLINEAR_COS_THRESHOLD) return true
  if (longEdgeOnly) return false

  const perpDist = Math.abs(acx * v1y - acy * v1x) / lenAC
  return perpDist < epsilon * 0.5
}

/**
 * 針對封閉迴路執行「Cyclic RDP ＋ 首尾跨接共線合併 ＋ 統一 CCW ＋ +U 極值起點對齊」。
 * 當 epsilon <= 0 時跳過簡化直接輸出原始點。
 * 回傳精簡後的封閉頂點陣列（不含重複尾點）。
 */
export function simplifyClosedRingSharp(
  rawPoints: readonly Vec2D[],
  epsilon: number,
  globalCentroid?: Vec2D,
): Vec2D[] {
  const pts = pruneShortEdges(rawPoints, true, MIN_SHARP_EDGE_MM)
  if (pts.length < 3 || epsilon <= 0) return pts

  // 1. 以距離迴路質心最遠的頂點作為切開起點（方正機械件上必落於真實角點）
  const centroid = computeClosedRingCentroid(pts)
  let splitIdx = 0
  let maxDistSq = -1
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i].x - centroid.x
    const dy = pts[i].y - centroid.y
    const d2 = dx * dx + dy * dy
    if (d2 > maxDistSq) {
      maxDistSq = d2
      splitIdx = i
    }
  }

  // 2. 旋轉至切開起點並展開為首尾重合折線執行 RDP
  let ring: Vec2D[]
  if (pts.length > 3) {
    const openPts: Vec2D[] = []
    for (let i = 0; i < pts.length; i++) {
      openPts.push(pts[(splitIdx + i) % pts.length])
    }
    openPts.push({ ...openPts[0] })
    const rdp = douglasPeucker(openPts, epsilon)
    // 移除尾端重複點
    if (rdp.length > 1) rdp.pop()
    ring = rdp.length >= 3 ? rdp : pts
  } else {
    ring = pts.map((p) => ({ ...p }))
  }

  // 3. 首尾跨接共線合併檢查：先優先合併連續長直邊（> 3 mm 且夾角 < 2°），再處理短段微偏移
  for (const longEdgeOnly of [true, false]) {
    let merged = true
    while (merged && ring.length > 3) {
      merged = false
      const m = ring.length
      for (let i = 0; i < m; i++) {
        const prev = ring[(i - 1 + m) % m]
        const curr = ring[i]
        const next = ring[(i + 1) % m]
        if (isCollinearRedundant(prev, curr, next, epsilon, longEdgeOnly)) {
          ring.splice(i, 1)
          merged = true
          break
        }
      }
    }
  }

  ring = pruneShortEdges(ring, true, MIN_SHARP_EDGE_MM)
  if (ring.length < 3) return ring

  // 4. 統一所有層為逆時針（CCW）
  if (signedPolygonArea(ring) < 0) {
    ring.reverse()
  }

  // 5. 以固定方向（+U 極值）對齊起點，並列時以全域質心 V 座標決定最接近者
  const refY = globalCentroid ? globalCentroid.y : centroid.y
  let startUIdx = 0
  for (let i = 1; i < ring.length; i++) {
    const cur = ring[i]
    const best = ring[startUIdx]
    if (
      cur.x > best.x + 1e-6 ||
      (Math.abs(cur.x - best.x) <= 1e-6 && Math.abs(cur.y - refY) < Math.abs(best.y - refY))
    ) {
      startUIdx = i
    }
  }

  if (startUIdx > 0) {
    ring = [...ring.slice(startUIdx), ...ring.slice(0, startUIdx)]
  }
  return ring
}

/** 針對開放折線執行「移除極短邊 ＋ RDP ＋ 共線合併」；epsilon <= 0 時跳過簡化直接輸出原始點 */
export function simplifyOpenPolylineSharp(rawPoints: readonly Vec2D[], epsilon: number): Vec2D[] {
  let pts = pruneShortEdges(rawPoints, false, MIN_SHARP_EDGE_MM)
  if (pts.length <= 2 || epsilon <= 0) return pts

  pts = douglasPeucker(pts, epsilon)
  for (const longEdgeOnly of [true, false]) {
    let merged = true
    while (merged && pts.length > 2) {
      merged = false
      for (let i = 1; i < pts.length - 1; i++) {
        if (isCollinearRedundant(pts[i - 1], pts[i], pts[i + 1], epsilon, longEdgeOnly)) {
          pts.splice(i, 1)
          merged = true
          break
        }
      }
    }
  }
  return pruneShortEdges(pts, false, MIN_SHARP_EDGE_MM)
}

/**
 * 產生標準多層 3D ASCII IGES (.igs) 字串（單位：毫米，嚴格 80 字元定寬行，CRLF 換行）。
 */
export function buildMultiLayerIges(
  inputs: readonly IgesLayerInput[],
  fileName = 'sections-3d.igs',
  options?: IgesExportOptions,
): MultiLayerIgesResult {
  const curveMode: ExportCurveMode = options?.curveMode ?? 'spline'
  const splineToleranceMm = options?.splineToleranceMm ?? 0.4
  const sharpToleranceMm = options?.sharpToleranceMm ?? DEFAULT_SHARP_TOLERANCE_MM
  const allEntities: SectionEntity2D[] = []
  let maxCoord = 1.0
  for (const item of inputs) {
    const off = item.offset ?? item.z ?? 0
    if (Number.isFinite(off)) {
      maxCoord = Math.max(maxCoord, Math.abs(off))
    }
    for (const e of item.entities) allEntities.push(e)
  }

  const bounds = computeBounds2D(allEntities)
  if (bounds) {
    maxCoord = Math.max(
      maxCoord,
      Math.abs(bounds.minX),
      Math.abs(bounds.maxX),
      Math.abs(bounds.minY),
      Math.abs(bounds.maxY),
    )
  }

  const stamp = igesTimestamp()
  const safeFile = sanitizeAscii(fileName, 'sections-3d.igs')

  // ---------------- Start Section (S) ----------------
  const startLines: string[] = [
    formatSectionLine('ScanTool-TW 3D Multi-Section Wireframe Export (Units: MM)', 'S', 1),
  ]

  // ---------------- Global Section (G) ----------------
  const globalParams = [
    '1H,', // 1: Parameter delimiter
    '1H;', // 2: Record delimiter
    hollerith('ScanTool-TW'), // 3: Product ID from sender
    hollerith(safeFile), // 4: File name
    hollerith('ScanTool-TW'), // 5: Native system ID
    hollerith('1.0'), // 6: Preprocessor version
    '32', // 7: Integer bits
    '38', // 8: Single-precision max power of 10
    '6', // 9: Single-precision significant digits
    '308', // 10: Double-precision max power of 10
    '15', // 11: Double-precision significant digits
    hollerith('ScanTool-TW'), // 12: Product ID for receiver
    '1.0', // 13: Model space scale
    '2', // 14: Units flag (2 = Millimeters)
    hollerith('MM'), // 15: Units name
    '1', // 16: Max line weight gradations
    '0.1', // 17: Width of max line weight in units
    hollerith(stamp), // 18: Exchange file generation date/time
    '1.0E-5', // 19: Minimum user-intended resolution
    fmtReal(maxCoord), // 20: Approximate max coordinate value
    hollerith('ScanTool-TW'), // 21: Author
    hollerith('ScanTool-TW'), // 22: Author organization
    '9', // 23: IGES version flag (9 = IGES 5.1/5.2 compatible)
    '0', // 24: Drafting standard flag (0 = None)
    hollerith(stamp), // 25: Model creation/modification date/time
  ]

  const globalWrapped = wrapIgesRecord(globalParams, 72)
  const globalLines = globalWrapped.map((line, i) => formatSectionLine(line, 'G', i + 1))

  // ---------------- Directory Entry (D) & Parameter Data (P) ----------------
  const dirLines: string[] = []
  const paramLines: string[] = []
  const exportedLayerNames: string[] = []
  let entityCount = 0
  let splineCount = 0
  let rawLineCount = 0
  let simplifiedLineCount = 0

  const pushEntity = (
    entityType: number,
    params: string[],
    level: number,
    color: number,
    label: string,
    xformPtr = 0,
  ) => {
    const deSeq = dirLines.length + 1 // 永遠為奇數：1, 3, 5, ...
    const pdStart = paramLines.length + 1
    const wrappedPd = wrapIgesRecord(params, 64)

    for (let i = 0; i < wrappedPd.length; i++) {
      paramLines.push(formatParamLine(wrappedPd[i], deSeq, paramLines.length + 1))
    }

    const [d1, d2] = formatDirectoryEntry({
      entityType,
      pdStart,
      pdLineCount: wrappedPd.length,
      level,
      color,
      label,
      deSeq,
      xformPtr,
    })
    dirLines.push(d1, d2)
    entityCount++
  }

  // 平滑曲線模式前處理：依軸向分組組裝每層完整輪廓並計算全域平均質心，
  // 所有封閉輪廓一律統一逆時針（CCW）、以全域 +U 極值對齊起點、固定重採樣為 N=20~40 點，
  // 並嚴格只輸出唯一一筆 Entity 126（絕不輸出任何 Entity 110 或拆段曲線）
  const fittedSplinesByLayer = new Map<number, FittedBSpline2D[]>()
  if (curveMode === 'spline') {
    const axisGroups = new Map<
      SectionAxis,
      { layerIdx: number; offset: number; chains: PolylineChain[] }[]
    >()

    inputs.forEach((layer, idx) => {
      if (layer.entities.length === 0) return
      const chains = buildSplineContoursForLayer(layer.entities)
      if (chains.length === 0) return
      const axis: SectionAxis = layer.axis ?? 'Z'
      const rawOffset = layer.offset ?? layer.z ?? 0
      const offset = Number.isFinite(rawOffset) ? rawOffset : 0
      let grp = axisGroups.get(axis)
      if (!grp) {
        grp = []
        axisGroups.set(axis, grp)
      }
      grp.push({ layerIdx: idx, offset, chains })
    })

    for (const grp of axisGroups.values()) {
      // 計算同軸所有封閉剖面層的整體平均質心（供 +U 極值並列時對齊 V 座標）
      let sumCx = 0
      let sumCy = 0
      let closedCount = 0
      for (const item of grp) {
        for (const ch of item.chains) {
          if (!ch.closed || ch.points.length < 3) continue
          const c = computeClosedRingCentroid(ch.points)
          sumCx += c.x
          sumCy += c.y
          closedCount++
        }
      }
      const globalCentroid: Vec2D | undefined =
        closedCount > 0 ? { x: sumCx / closedCount, y: sumCy / closedCount } : undefined

      for (const item of grp) {
        const results: FittedBSpline2D[] = []
        for (const ch of item.chains) {
          const fitted = fitChainToSmoothBSpline(ch, {
            toleranceMm: splineToleranceMm,
            globalCentroid,
          })
          if (!fitted || fitted.kind !== 'spline') continue
          results.push(fitted.spline)
        }
        fittedSplinesByLayer.set(item.layerIdx, results)
      }
    }
  }

  inputs.forEach((layer, idx) => {
    if (layer.entities.length === 0) return
    exportedLayerNames.push(layer.layerName)
    const level = idx + 1
    const color = layer.colorIndex ?? IGES_COLOR_PALETTE[idx % IGES_COLOR_PALETTE.length]
    const axis: SectionAxis = layer.axis ?? 'Z'
    const rawOffset = layer.offset ?? layer.z ?? 0
    const offset = Number.isFinite(rawOffset) ? rawOffset : 0

    if (curveMode === 'spline') {
      // 平滑曲線模式：封閉 B-Spline 在 u = 0.5 精準對切為 2 筆開放 C2 連續 Entity 126（同一層寫入相同 level，DE Entity Label 留空）
      const splineList = fittedSplinesByLayer.get(idx)
      if (splineList) {
        for (const spline of splineList) {
          const halves = spline.closed ? splitClosedBSplineAtHalf(spline) : [spline]
          for (const seg of halves) {
            pushEntity(
              126,
              bsplineCurve126Params(seg, axis, offset),
              level,
              color,
              '',
              0,
            )
            splineCount++
          }
        }
      }
      return
    }

    if (curveMode === 'sharp') {
      // 保角精簡模式（機械件放樣）：
      // 先無損頭尾串接為連續折線並移除 < 0.01 mm 退化邊，再執行 Cyclic RDP ＋ 共線合併 ＋ CCW ＋ +U 對齊，
      // 最後以標準 IGES Entity 110 (Line) 寫入真實 3D 空間座標；既有圓／圓弧維持 Entity 100。
      const rawLines: LineEntity2D[] = []
      const nonLines: (CircleEntity2D | ArcEntity2D)[] = []
      for (const e of layer.entities) {
        if (e.kind === 'line') {
          const segLen = Math.hypot(e.x2 - e.x1, e.y2 - e.y1)
          if (segLen >= 1e-9) rawLineCount++
          if (segLen >= MIN_SHARP_EDGE_MM) rawLines.push(e)
        } else if (e.r > 1e-9) {
          nonLines.push(e)
        }
      }

      const chains = rawLines.length > 0 ? buildLineChains(rawLines) : []
      let sumCx = 0
      let sumCy = 0
      let closedCount = 0
      for (const ch of chains) {
        if (!ch.closed || ch.points.length < 3) continue
        const c = computeClosedRingCentroid(ch.points)
        sumCx += c.x
        sumCy += c.y
        closedCount++
      }
      const layerCentroid: Vec2D | undefined =
        closedCount > 0 ? { x: sumCx / closedCount, y: sumCy / closedCount } : undefined

      for (const ch of chains) {
        if (ch.closed) {
          const ring = simplifyClosedRingSharp(ch.points, sharpToleranceMm, layerCentroid)
          if (ring.length < 2) continue
          for (let i = 0; i < ring.length; i++) {
            const a = ring[i]
            const b = ring[(i + 1) % ring.length]
            if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_SHARP_EDGE_MM) continue
            pushEntity(
              110,
              lineParams({ id: 0, kind: 'line', x1: a.x, y1: a.y, x2: b.x, y2: b.y }, axis, offset),
              level,
              color,
              'LINE',
              0,
            )
            simplifiedLineCount++
          }
        } else {
          const pts = simplifyOpenPolylineSharp(ch.points, sharpToleranceMm)
          for (let i = 0; i < pts.length - 1; i++) {
            const a = pts[i]
            const b = pts[i + 1]
            if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_SHARP_EDGE_MM) continue
            pushEntity(
              110,
              lineParams({ id: 0, kind: 'line', x1: a.x, y1: a.y, x2: b.x, y2: b.y }, axis, offset),
              level,
              color,
              'LINE',
              0,
            )
            simplifiedLineCount++
          }
        }
      }

      if (nonLines.length > 0) {
        let xformDePtr = 0
        if (axis !== 'Z') {
          xformDePtr = dirLines.length + 1
          const pdStart = paramLines.length + 1
          const wrappedPd = wrapIgesRecord(xformMatrixParams(axis, offset), 64)
          for (let i = 0; i < wrappedPd.length; i++) {
            paramLines.push(formatParamLine(wrappedPd[i], xformDePtr, paramLines.length + 1))
          }
          const [d1, d2] = formatDirectoryEntry({
            entityType: 124,
            pdStart,
            pdLineCount: wrappedPd.length,
            level,
            color: 0,
            label: `XFORM_${axis}`,
            deSeq: xformDePtr,
            xformPtr: 0,
          })
          dirLines.push(d1, d2)
        }
        for (const e of nonLines) {
          if (e.kind === 'circle') {
            pushEntity(100, circleParams(e, axis === 'Z' ? offset : 0), level, color, 'CIRCLE', xformDePtr)
          } else {
            pushEntity(100, arcParams(e, axis === 'Z' ? offset : 0), level, color, 'ARC', xformDePtr)
          }
        }
      }
      return
    }

    // 原始折線模式：非 Z 軸剖面若包含圓或圓弧，先建立 IGES Entity 124 (Transformation Matrix) 供該層共用
    let xformDePtr = 0
    const needsXform =
      axis !== 'Z' && layer.entities.some((e) => (e.kind === 'circle' || e.kind === 'arc') && e.r > 1e-9)
    if (needsXform) {
      xformDePtr = dirLines.length + 1
      const pdStart = paramLines.length + 1
      const wrappedPd = wrapIgesRecord(xformMatrixParams(axis, offset), 64)
      for (let i = 0; i < wrappedPd.length; i++) {
        paramLines.push(formatParamLine(wrappedPd[i], xformDePtr, paramLines.length + 1))
      }
      const [d1, d2] = formatDirectoryEntry({
        entityType: 124,
        pdStart,
        pdLineCount: wrappedPd.length,
        level,
        color: 0,
        label: `XFORM_${axis}`,
        deSeq: xformDePtr,
        xformPtr: 0,
      })
      dirLines.push(d1, d2)
    }

    for (const e of layer.entities) {
      if (e.kind === 'line') {
        if (Math.hypot(e.x2 - e.x1, e.y2 - e.y1) < 1e-9) continue
        pushEntity(110, lineParams(e, axis, offset), level, color, 'LINE', 0)
      } else if (e.kind === 'circle') {
        if (e.r <= 1e-9) continue
        // Z 軸直接將 offset 寫入 ZT；X / Y 軸由 Entity 124 負責平移與旋轉，局部 ZT = 0
        pushEntity(100, circleParams(e, axis === 'Z' ? offset : 0), level, color, 'CIRCLE', xformDePtr)
      } else {
        if (e.r <= 1e-9) continue
        pushEntity(100, arcParams(e, axis === 'Z' ? offset : 0), level, color, 'ARC', xformDePtr)
      }
    }
  })

  // ---------------- Terminate Section (T) ----------------
  const termContent =
    `S${padRightAlign(startLines.length, 7)}` +
    `G${padRightAlign(globalLines.length, 7)}` +
    `D${padRightAlign(dirLines.length, 7)}` +
    `P${padRightAlign(paramLines.length, 7)}`
  const termLines = [formatSectionLine(termContent, 'T', 1)]

  const allLines = [...startLines, ...globalLines, ...dirLines, ...paramLines, ...termLines]

  return {
    iges: `${allLines.join('\r\n')}\r\n`,
    layerCount: exportedLayerNames.length,
    entityCount,
    splineCount,
    rawLineCount,
    simplifiedLineCount,
    layerNames: exportedLayerNames,
  }
}
