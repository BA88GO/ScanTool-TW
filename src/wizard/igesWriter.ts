// SPDX-License-Identifier: AGPL-3.0-only
// 純前端標準 ASCII IGES 5.3 (.igs) 3D 空間線框匯出器（嚴格 80 字元定寬行格式）。
// 專為解決 Shapr3D 匯入多層 DXF 時強制壓平至 Z=0 的問題而設計：
// 將各已勾選（且經細修）的剖面依真實世界 Z 高度寫入 3D 空間：
// - 直線段：Entity 110 (Line)，直接寫入 (x1, y1, z, x2, y2, z)
// - 圓與圓弧：Entity 100 (Circular Arc)，將真實 Z 高度寫入 ZT 參數（固定逆時針 CCW）
// 單位固定為毫米（Global Units Flag = 2, 2HMM）。

import {
  computeBounds2D,
  type ArcEntity2D,
  type CircleEntity2D,
  type LineEntity2D,
  type SectionAxis,
  type SectionEntity2D,
} from './sectionGeometry'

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

export interface MultiLayerIgesResult {
  iges: string
  layerCount: number
  entityCount: number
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

/** 產生 IGES 5.3 15 字元時間戳：YYYYMMDD.HHMMSS */
function igesTimestamp(now = new Date()): string {
  const p2 = (v: number) => String(v).padStart(2, '0')
  return (
    `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}.` +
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
 * 產生標準多層 3D ASCII IGES (.igs) 字串（單位：毫米，嚴格 80 字元定寬行，CRLF 換行）。
 */
export function buildMultiLayerIges(
  inputs: readonly IgesLayerInput[],
  fileName = 'sections-3d.igs',
): MultiLayerIgesResult {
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
    '11', // 23: IGES version flag (11 = IGES 5.3)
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

  inputs.forEach((layer, idx) => {
    if (layer.entities.length === 0) return
    exportedLayerNames.push(layer.layerName)
    const level = idx + 1
    const color = layer.colorIndex ?? IGES_COLOR_PALETTE[idx % IGES_COLOR_PALETTE.length]
    const axis: SectionAxis = layer.axis ?? 'Z'
    const rawOffset = layer.offset ?? layer.z ?? 0
    const offset = Number.isFinite(rawOffset) ? rawOffset : 0

    // 非 Z 軸剖面若包含圓或圓弧，先建立一個 IGES Entity 124 (Transformation Matrix) 供該層共用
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
      let entityType: number
      let params: string[]
      let label: string
      let xformPtr = 0

      if (e.kind === 'line') {
        if (Math.hypot(e.x2 - e.x1, e.y2 - e.y1) < 1e-9) continue
        entityType = 110
        params = lineParams(e, axis, offset)
        label = 'LINE'
      } else if (e.kind === 'circle') {
        if (e.r <= 1e-9) continue
        entityType = 100
        // Z 軸直接將 offset 寫入 ZT；X / Y 軸由 Entity 124 負責平移與旋轉，局部 ZT = 0
        params = circleParams(e, axis === 'Z' ? offset : 0)
        label = 'CIRCLE'
        xformPtr = xformDePtr
      } else {
        if (e.r <= 1e-9) continue
        entityType = 100
        params = arcParams(e, axis === 'Z' ? offset : 0)
        label = 'ARC'
        xformPtr = xformDePtr
      }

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
    layerNames: exportedLayerNames,
  }
}
