// SPDX-License-Identifier: AGPL-3.0-only
// 純前端標準 ASCII IGES 5.3 (.igs) NURBS 曲面匯出器（Entity 128: Rational B-Spline Surface）。
// 嚴格遵守 IGES 80 字元定寬行格式與單位 MM（Units Flag = 2, 2HMM），
// 專供匯入 Shapr3D 後直接以「分割主體（Split Body）」削出精準貼合曲面。

import { t } from '../i18n'

export interface NurbsHeightClamp {
  /** 局部投影原點（世界座標，單位 mm） */
  origin: readonly [number, number, number]
  /** 曲面平均單位法向量 N（世界座標） */
  normal: readonly [number, number, number]
  /** 允許之最小控制點高度（原始最小高度 - 2 mm） */
  minH: number
  /** 允許之最大控制點高度（原始最大高度 + 2 mm） */
  maxH: number
}

export interface NurbsSurfaceInput {
  /** U 方向控制點數量（M = K1 + 1，須 >= 4） */
  nu: number
  /** V 方向控制點數量（N = K2 + 1，須 >= 4） */
  nv: number
  /**
   * 3D 世界座標控制點陣列（單位 mm），長度須為 nu * nv * 3。
   * 排列順序為 U 索引變化最快：點 (i, j) 位於 (j * nu + i) * 3。
   */
  points: ArrayLike<number>
  /** 選用：反算 B-Spline 控制點後的法向高度防過衝夾限，抑制陡坡與邊緣震盪波紋 */
  heightClamp?: NurbsHeightClamp
}

export interface NurbsSurfaceIgesResult {
  iges: string
  nu: number
  nv: number
  degreeU: number
  degreeV: number
}

/** 僅保留可列印 ASCII 以確保 Hollerith 字串安全 */
function sanitizeAscii(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^\x20-\x7E]/g, '_').trim()
  return cleaned || fallback
}

/** IGES Hollerith 字串格式：<長度>H<內容> */
function hollerith(text: string): string {
  return `${text.length}H${text}`
}

/** 格式化 IGES 實數（避免 -0 與指數雜訊，保持高精準度且保留小數點） */
function fmtReal(n: number): string {
  const v = !Number.isFinite(n) || Math.abs(n) < 1e-9 ? 0 : n
  const s = v.toFixed(6).replace(/0+$/, '')
  return s.endsWith('.') ? `${s}0` : s
}

/** 右對齊固定寬度 */
function padRightAlign(val: string | number, width: number): string {
  const s = String(val)
  if (s.length >= width) return s.slice(s.length - width)
  return ' '.repeat(width - s.length) + s
}

/** 左對齊固定寬度 */
function padLeftAlign(val: string, width: number): string {
  if (val.length >= width) return val.slice(0, width)
  return val + ' '.repeat(width - val.length)
}

/** 產生 IGES 5.3 15 字元時間戳：YYYYMMDD.HHMMSS */
function igesTimestamp(now = new Date()): string {
  const p2 = (v: number) => String(v).padStart(2, '0')
  return (
    `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}.` +
    `${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`
  )
}

/** 將參數清單（以逗號分隔、分號結尾）換行包裝為固定寬度行（每行不超過 maxCols） */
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

/**
 * 產生標準 Clamped Uniform Knot Vector（範圍 [0.0, 1.0]）：
 * - 節點總數 = numControlPoints + degree + 1
 * - 頭尾各重複 degree + 1 次（雙三次時為 4 個 0.0 與 4 個 1.0）
 * - 中間節點均勻遞增分佈於 (0, 1)
 */
function buildClampedUniformKnots(numControlPoints: number, degree: number): string[] {
  const knots: string[] = []
  const spans = numControlPoints - degree // N = 1 + K - M
  for (let i = 0; i <= degree; i++) {
    knots.push('0.0')
  }
  for (let k = 1; k < spans; k++) {
    knots.push(fmtReal(k / spans))
  }
  for (let i = 0; i <= degree; i++) {
    knots.push('1.0')
  }
  return knots
}

/**
 * 計算單一 1D 三次 B-Spline 插值（自然邊界條件 C''(0) = C''(1) = 0，Clamped Uniform Knots）。
 * 輸入 n 個均勻採樣點 Q[0..n-1]（n >= 4），每個點為 3D 座標 (x, y, z)，
 * 解嚴格對角優勢三對角線性方程組（Thomas Algorithm），反推出 n + 2 個精準控制點 P[0..n+1]，
 * 確保對應的 Clamped Uniform 三次 B-Spline 曲線在 t_k = k / (n - 1) 處精準通過每個 Q[k]。
 */
function interpolateCubicBSpline1D(
  n: number,
  getX: (k: number) => number,
  getY: (k: number) => number,
  getZ: (k: number) => number,
  setOut: (idx: number, x: number, y: number, z: number) => void,
): void {
  // 端點精準夾持：P_0 = Q_0, P_{n+1} = Q_{n-1}
  const q0x = getX(0), q0y = getY(0), q0z = getZ(0)
  const qLastX = getX(n - 1), qLastY = getY(n - 1), qLastZ = getZ(n - 1)
  setOut(0, q0x, q0y, q0z)
  setOut(n + 1, qLastX, qLastY, qLastZ)

  // 解 n × n 嚴格對角優勢三對角系統 A * [P_1 .. P_n]^T = RHS：
  // Row 0 (C''(0) = 0):         3 * P_1 - 1 * P_2 = 2 * Q_0
  // Row 1 (t_1 = h):          1/4 * P_1 + 7/12 * P_2 + 1/6 * P_3 = Q_1
  // Row k (2 <= k <= n-3):    1/6 * P_k + 4/6 * P_{k+1} + 1/6 * P_{k+2} = Q_k
  // Row n-2 (t_{n-2} = 1-h):  1/6 * P_{n-2} + 7/12 * P_{n-1} + 1/4 * P_n = Q_{n-2}
  // Row n-1 (C''(1) = 0):      -1 * P_{n-1} + 3 * P_n = 2 * Q_{n-1}
  const cPrime = new Float64Array(n)
  const rx = new Float64Array(n)
  const ry = new Float64Array(n)
  const rz = new Float64Array(n)

  // Forward sweep (Thomas Algorithm)
  {
    const b0 = 3.0
    const c0 = -1.0
    cPrime[0] = c0 / b0
    rx[0] = (2.0 * q0x) / b0
    ry[0] = (2.0 * q0y) / b0
    rz[0] = (2.0 * q0z) / b0
  }

  for (let row = 1; row < n; row++) {
    let a: number
    let b: number
    let c: number
    let dx: number
    let dy: number
    let dz: number

    if (row === n - 1) {
      a = -1.0
      b = 3.0
      c = 0.0
      dx = 2.0 * qLastX
      dy = 2.0 * qLastY
      dz = 2.0 * qLastZ
    } else if (row === 1) {
      a = 0.25
      b = 7.0 / 12.0
      c = 1.0 / 6.0
      dx = getX(1)
      dy = getY(1)
      dz = getZ(1)
    } else if (row === n - 2) {
      a = 1.0 / 6.0
      b = 7.0 / 12.0
      c = 0.25
      dx = getX(n - 2)
      dy = getY(n - 2)
      dz = getZ(n - 2)
    } else {
      a = 1.0 / 6.0
      b = 4.0 / 6.0
      c = 1.0 / 6.0
      dx = getX(row)
      dy = getY(row)
      dz = getZ(row)
    }

    const denom = b - a * cPrime[row - 1]
    const invDenom = 1.0 / denom
    cPrime[row] = c * invDenom
    rx[row] = (dx - a * rx[row - 1]) * invDenom
    ry[row] = (dy - a * ry[row - 1]) * invDenom
    rz[row] = (dz - a * rz[row - 1]) * invDenom
  }

  // Back substitution: solution row r corresponds to control point P_{r+1}
  let px = rx[n - 1]
  let py = ry[n - 1]
  let pz = rz[n - 1]
  setOut(n, px, py, pz)

  for (let row = n - 2; row >= 0; row--) {
    const cp = cPrime[row]
    px = rx[row] - cp * px
    py = ry[row] - cp * py
    pz = rz[row] - cp * pz
    setOut(row + 1, px, py, pz)
  }
}

/**
 * 雙三次 B-Spline 曲面插值反算（Tensor-Product Surface Interpolation）：
 * 先對 U 方向每一列執行 1D 三次 B-Spline 插值反算，再對 V 方向每一行執行 1D 反算，
 * 輸出 (nu + 2) × (nv + 2) 控制點矩陣，使曲面精準通過所有原始採樣點，消除逼近內縮。
 */
function interpolateBicubicSurfaceControlPoints(
  nu: number,
  nv: number,
  samplePoints: ArrayLike<number>,
): { ctrlNu: number; ctrlNv: number; ctrlPoints: Float64Array } {
  const ctrlNu = nu + 2
  const ctrlNv = nv + 2

  // 階段 1：沿 U 方向對每一列 j = 0..nv-1 反算，得中間矩陣 R (ctrlNu × nv)
  const mid = new Float64Array(ctrlNu * nv * 3)
  for (let j = 0; j < nv; j++) {
    const rowInBase = j * nu
    const rowOutBase = j * ctrlNu
    interpolateCubicBSpline1D(
      nu,
      (i) => samplePoints[(rowInBase + i) * 3],
      (i) => samplePoints[(rowInBase + i) * 3 + 1],
      (i) => samplePoints[(rowInBase + i) * 3 + 2],
      (ci, x, y, z) => {
        const idx = (rowOutBase + ci) * 3
        mid[idx] = x
        mid[idx + 1] = y
        mid[idx + 2] = z
      },
    )
  }

  // 階段 2：沿 V 方向對每一行 i = 0..ctrlNu-1 反算，得最終控制點矩陣 P (ctrlNu × ctrlNv)
  const ctrlPoints = new Float64Array(ctrlNu * ctrlNv * 3)
  for (let i = 0; i < ctrlNu; i++) {
    interpolateCubicBSpline1D(
      nv,
      (j) => mid[(j * ctrlNu + i) * 3],
      (j) => mid[(j * ctrlNu + i) * 3 + 1],
      (j) => mid[(j * ctrlNu + i) * 3 + 2],
      (cj, x, y, z) => {
        const idx = (cj * ctrlNu + i) * 3
        ctrlPoints[idx] = x
        ctrlPoints[idx + 1] = y
        ctrlPoints[idx + 2] = z
      },
    )
  }

  return { ctrlNu, ctrlNv, ctrlPoints }
}

/**
 * 將 M × N 的 3D 採樣點陣列經雙三次 B-Spline 曲面插值反算為精準控制點矩陣，
 * 並編碼為標準 ASCII IGES 5.3 Entity 128（雙三次多項式 NURBS 曲面，單位 MM）。
 */
export function buildNurbsSurfaceIges(
  input: NurbsSurfaceInput,
  fileName = 'patch_surface.igs',
): NurbsSurfaceIgesResult {
  const { nu, nv, points } = input
  if (nu < 4 || nv < 4) {
    throw new Error(t('wiz.iges.errGridTooSmall', { nu, nv }))
  }
  const sampleTotal = nu * nv
  if (points.length < sampleTotal * 3) {
    throw new Error(t('wiz.iges.errPointsTooShort'))
  }

  const { ctrlNu, ctrlNv, ctrlPoints } = interpolateBicubicSurfaceControlPoints(nu, nv, points)
  const totalPts = ctrlNu * ctrlNv

  // 防過衝夾限：將反算後的 B-Spline 控制點沿法向高度夾限於 [minH, maxH]（原始高度範圍 ± 2 mm）
  if (input.heightClamp) {
    const [ox, oy, oz] = input.heightClamp.origin
    const [nx, ny, nz] = input.heightClamp.normal
    const { minH, maxH } = input.heightClamp
    if (Number.isFinite(minH) && Number.isFinite(maxH) && maxH >= minH) {
      for (let i = 0; i < totalPts; i++) {
        const base = i * 3
        const px = ctrlPoints[base]
        const py = ctrlPoints[base + 1]
        const pz = ctrlPoints[base + 2]
        const h = (px - ox) * nx + (py - oy) * ny + (pz - oz) * nz
        if (h < minH) {
          const delta = minH - h
          ctrlPoints[base] = px + nx * delta
          ctrlPoints[base + 1] = py + ny * delta
          ctrlPoints[base + 2] = pz + nz * delta
        } else if (h > maxH) {
          const delta = maxH - h
          ctrlPoints[base] = px + nx * delta
          ctrlPoints[base + 1] = py + ny * delta
          ctrlPoints[base + 2] = pz + nz * delta
        }
      }
    }
  }

  const degreeU = 3
  const degreeV = 3
  const k1 = ctrlNu - 1
  const k2 = ctrlNv - 1

  let maxCoord = 1.0
  for (let i = 0; i < totalPts * 3; i++) {
    const v = Math.abs(ctrlPoints[i])
    if (Number.isFinite(v) && v > maxCoord) maxCoord = v
  }

  const stamp = igesTimestamp()
  const safeFile = sanitizeAscii(fileName, 'patch_surface.igs')

  // ---------------- Start Section (S) ----------------
  const startLines: string[] = [
    formatSectionLine('ScanTool-TW NURBS Patch Surface Export (IGES Entity 128, Units: MM)', 'S', 1),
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
    '11', // 23: IGES version flag (11 = IGES 5.3)
    '0', // 24: Drafting standard flag (0 = None)
    hollerith(stamp), // 25: Model creation/modification date/time
  ]
  const globalWrapped = wrapIgesRecord(globalParams, 72)
  const globalLines = globalWrapped.map((line, i) => formatSectionLine(line, 'G', i + 1))

  // ---------------- Entity 128 Parameter Data (P) ----------------
  // 嚴格依 IGES 5.3 Section 4.23 順序組裝：
  // 128, K1, K2, M1, M2, PROP1..PROP5, S(-M1)..S(N1+M1), T(-M2)..T(N2+M2),
  // W(0,0)..W(K1,K2), X(0,0),Y(0,0),Z(0,0)..X(K1,K2),Y(K1,K2),Z(K1,K2), U(0), U(1), V(0), V(1)
  const pdParams: string[] = [
    '128',
    String(k1), // K1: upper index in U
    String(k2), // K2: upper index in V
    String(degreeU), // M1: degree in U (3 = cubic)
    String(degreeV), // M2: degree in V (3 = cubic)
    '0', // PROP1: 0 = non-closed in U
    '0', // PROP2: 0 = non-closed in V
    '1', // PROP3: 1 = polynomial (all weights equal 1.0)
    '0', // PROP4: 0 = non-periodic in U
    '0', // PROP5: 0 = non-periodic in V
  ]

  // First knot sequence S(-M1)..S(N1+M1)
  const knotsU = buildClampedUniformKnots(ctrlNu, degreeU)
  for (let i = 0; i < knotsU.length; i++) pdParams.push(knotsU[i])

  // Second knot sequence T(-M2)..T(N2+M2)
  const knotsV = buildClampedUniformKnots(ctrlNv, degreeV)
  for (let i = 0; i < knotsV.length; i++) pdParams.push(knotsV[i])

  // Weights W(0,0)..W(K1,K2): 全部設為 1.0
  for (let i = 0; i < totalPts; i++) pdParams.push('1.0')

  // Control points: U (i) 變化最快，V (j) 為外層迴圈
  for (let j = 0; j < ctrlNv; j++) {
    for (let i = 0; i < ctrlNu; i++) {
      const base = (j * ctrlNu + i) * 3
      pdParams.push(
        fmtReal(ctrlPoints[base]),
        fmtReal(ctrlPoints[base + 1]),
        fmtReal(ctrlPoints[base + 2]),
      )
    }
  }

  // Parametric domain: U(0), U(1), V(0), V(1)
  pdParams.push('0.0', '1.0', '0.0', '1.0')

  const deSeq = 1
  const pdStart = 1
  const wrappedPd = wrapIgesRecord(pdParams, 64)
  const paramLines = wrappedPd.map((line, idx) => formatParamLine(line, deSeq, idx + 1))

  // ---------------- Directory Entry (D) ----------------
  const typeField = padRightAlign(128, 8)
  const d1Content =
    typeField +
    padRightAlign(pdStart, 8) +
    padRightAlign(0, 8) + // Structure
    padRightAlign(1, 8) + // Line Font Pattern: Solid
    padRightAlign(1, 8) + // Level 1
    padRightAlign(0, 8) + // View
    padRightAlign(0, 8) + // Transformation Matrix: Identity
    padRightAlign(0, 8) + // Label Display Associativity
    '00000000' // Status Number: visible, independent, geometry

  const d2Content =
    typeField +
    padRightAlign(0, 8) + // Line Weight Number
    padRightAlign(4, 8) + // Color Number: Blue
    padRightAlign(wrappedPd.length, 8) + // Parameter Line Count
    padRightAlign(0, 8) + // Form Number: 0 = general B-spline surface
    '        ' + // Reserved
    '        ' + // Reserved
    padRightAlign('NURBS_SF', 8) + // Entity Label
    padRightAlign(0, 8) // Entity Subscript Number

  const dirLines = [
    formatSectionLine(d1Content, 'D', 1),
    formatSectionLine(d2Content, 'D', 2),
  ]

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
    nu: ctrlNu,
    nv: ctrlNv,
    degreeU,
    degreeV,
  }
}
