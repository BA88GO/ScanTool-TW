// SPDX-License-Identifier: AGPL-3.0-only
// 純前端標準 ASCII DXF 多圖層 3D 剖面匯出器。
// 將所有已勾選（且含細修結果）的剖面寫入單一 DXF，各剖面依高度分配獨立圖層
// （如 Z_5_0mm、Z_22_0mm、SHADOW_OUTLINE），同時寫入真實 3D Z 高度
// （LINE: 30/31、CIRCLE/ARC: 30、LWPOLYLINE: 38），統一毫米（$INSUNITS=4）與世界座標系，
// 匯入 Fusion 360、Rhino、AutoCAD 時直接呈現真實 3D 高度間隔。

import {
  buildLineChains,
  computeBounds2D,
  type ArcEntity2D,
  type CircleEntity2D,
  type LineEntity2D,
  type SectionAxis,
  type SectionEntity2D,
} from './sectionGeometry'

export interface DxfLayerInput {
  /** 建議圖層名稱（例如 Z_12_5mm、X_0_0mm、Y_-18_0mm、SHADOW_OUTLINE），若重複將自動加上序號 */
  layerName: string
  /** 該圖層上的 2D 實體清單（該軸向局部 (u, v) 座標，單位毫米） */
  entities: readonly SectionEntity2D[]
  /** 剖面法向量軸向（預設 'Z'） */
  axis?: SectionAxis
  /** 該剖面沿法向量軸之位置（單位毫米） */
  offset?: number
  /** 該剖面於世界座標下的真實 Z 高度（單位毫米，預設 0；非 Z 軸剖面寫入 2D 平面 Z=0） */
  z?: number
  /** 選用 AutoCAD 顏色索引（1~255）；未指定時依序輪換標準高對比色 */
  aciColor?: number
}

/** AutoCAD Color Index（ACI）高對比調色盤：紅、黃、綠、青、藍、洋紅、橙、白 */
const LAYER_ACI_PALETTE = [4, 2, 3, 1, 6, 30, 5, 7]

/** 清除 DXF 圖層名稱不合法字元（保留英數、底線、連字號） */
export function sanitizeDxfLayerName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[<>/\\":;?*|=,\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  return (cleaned || 'LAYER').slice(0, 64)
}

const fmtNum = (n: number): string => {
  const v = Math.abs(n) < 1e-9 ? 0 : n
  return v.toFixed(6)
}

const radToDeg360 = (rad: number): number => {
  const deg = (rad * 180) / Math.PI
  const norm = ((deg % 360) + 360) % 360
  return Math.abs(norm - 360) < 1e-9 ? 0 : norm
}

function pushPair(out: string[], code: number, value: string | number): void {
  out.push(String(code), String(value))
}

function emitLine(
  out: string[],
  layer: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  z: number,
): void {
  const zStr = fmtNum(z)
  pushPair(out, 0, 'LINE')
  pushPair(out, 8, layer)
  pushPair(out, 10, fmtNum(x1))
  pushPair(out, 20, fmtNum(y1))
  pushPair(out, 30, zStr)
  pushPair(out, 11, fmtNum(x2))
  pushPair(out, 21, fmtNum(y2))
  pushPair(out, 31, zStr)
}

function emitLwPolyline(
  out: string[],
  layer: string,
  points: readonly { x: number; y: number }[],
  closed: boolean,
  z: number,
): void {
  // 閉合 LWPOLYLINE (flag 70 = 1) 不重覆輸出與起點重疊的尾點
  const limit = closed ? points.length - 1 : points.length
  pushPair(out, 0, 'LWPOLYLINE')
  pushPair(out, 8, layer)
  pushPair(out, 90, limit)
  pushPair(out, 70, closed ? 1 : 0)
  pushPair(out, 38, fmtNum(z))

  for (let i = 0; i < limit; i++) {
    pushPair(out, 10, fmtNum(points[i].x))
    pushPair(out, 20, fmtNum(points[i].y))
  }
}

function emitCircle(out: string[], layer: string, c: CircleEntity2D, z: number): void {
  pushPair(out, 0, 'CIRCLE')
  pushPair(out, 8, layer)
  pushPair(out, 10, fmtNum(c.cx))
  pushPair(out, 20, fmtNum(c.cy))
  pushPair(out, 30, fmtNum(z))
  pushPair(out, 40, fmtNum(c.r))
}

function emitArc(out: string[], layer: string, a: ArcEntity2D, z: number): void {
  // DXF ARC 固定為逆時針（CCW）從 50 掃至 51；若內部為順時針則交換起訖角
  const startDeg = radToDeg360(a.ccw ? a.startAngle : a.endAngle)
  const endDeg = radToDeg360(a.ccw ? a.endAngle : a.startAngle)
  pushPair(out, 0, 'ARC')
  pushPair(out, 8, layer)
  pushPair(out, 10, fmtNum(a.cx))
  pushPair(out, 20, fmtNum(a.cy))
  pushPair(out, 30, fmtNum(z))
  pushPair(out, 40, fmtNum(a.r))
  pushPair(out, 50, fmtNum(startDeg))
  pushPair(out, 51, fmtNum(endDeg))
}

export interface MultiLayerDxfResult {
  dxf: string
  layerCount: number
  entityCount: number
  layerNames: string[]
}

/**
 * 產生標準多圖層 ASCII DXF 字串（單位：毫米，CRLF 換行）。
 */
export function buildMultiLayerDxf(inputs: readonly DxfLayerInput[]): MultiLayerDxfResult {
  // 確保每個圖層名稱唯一且符合 DXF 規範
  const usedNames = new Set<string>(['0'])
  const resolved: { name: string; color: number; z: number; entities: readonly SectionEntity2D[] }[] = []
  const allEntities: SectionEntity2D[] = []
  let minZ = Infinity
  let maxZ = -Infinity

  inputs.forEach((item, idx) => {
    const base = sanitizeDxfLayerName(item.layerName)
    let name = base
    let suffix = 2
    while (usedNames.has(name.toUpperCase())) {
      name = `${base}_${suffix++}`
    }
    usedNames.add(name.toUpperCase())
    const color = item.aciColor ?? LAYER_ACI_PALETTE[idx % LAYER_ACI_PALETTE.length]
    const z = Number.isFinite(item.z) ? (item.z as number) : 0
    resolved.push({ name, color, z, entities: item.entities })
    if (item.entities.length > 0) {
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    for (const e of item.entities) allEntities.push(e)
  })

  if (!Number.isFinite(minZ)) {
    minZ = 0
    maxZ = 0
  }
  const bounds = computeBounds2D(allEntities) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  const out: string[] = []

  // ---------------- HEADER ----------------
  pushPair(out, 0, 'SECTION')
  pushPair(out, 2, 'HEADER')
  pushPair(out, 9, '$ACADVER')
  pushPair(out, 1, 'AC1009')
  // $INSUNITS = 4 代表毫米（millimeters），$MEASUREMENT = 1 代表公制
  pushPair(out, 9, '$INSUNITS')
  pushPair(out, 70, 4)
  pushPair(out, 9, '$MEASUREMENT')
  pushPair(out, 70, 1)
  pushPair(out, 9, '$EXTMIN')
  pushPair(out, 10, fmtNum(bounds.minX))
  pushPair(out, 20, fmtNum(bounds.minY))
  pushPair(out, 30, fmtNum(minZ))
  pushPair(out, 9, '$EXTMAX')
  pushPair(out, 10, fmtNum(bounds.maxX))
  pushPair(out, 20, fmtNum(bounds.maxY))
  pushPair(out, 30, fmtNum(maxZ))
  pushPair(out, 0, 'ENDSEC')

  // ---------------- TABLES ----------------
  pushPair(out, 0, 'SECTION')
  pushPair(out, 2, 'TABLES')

  // 線型表（LTYPE）
  pushPair(out, 0, 'TABLE')
  pushPair(out, 2, 'LTYPE')
  pushPair(out, 70, 1)
  pushPair(out, 0, 'LTYPE')
  pushPair(out, 2, 'CONTINUOUS')
  pushPair(out, 70, 0)
  pushPair(out, 3, 'Solid line')
  pushPair(out, 72, 65)
  pushPair(out, 73, 0)
  pushPair(out, 40, '0.0')
  pushPair(out, 0, 'ENDTAB')

  // 圖層表（LAYER）：固定含 0 層＋所有剖面圖層
  pushPair(out, 0, 'TABLE')
  pushPair(out, 2, 'LAYER')
  pushPair(out, 70, resolved.length + 1)

  pushPair(out, 0, 'LAYER')
  pushPair(out, 2, '0')
  pushPair(out, 70, 0)
  pushPair(out, 62, 7)
  pushPair(out, 6, 'CONTINUOUS')

  for (const layer of resolved) {
    pushPair(out, 0, 'LAYER')
    pushPair(out, 2, layer.name)
    pushPair(out, 70, 0)
    pushPair(out, 62, layer.color)
    pushPair(out, 6, 'CONTINUOUS')
  }

  pushPair(out, 0, 'ENDTAB')
  pushPair(out, 0, 'ENDSEC')

  // ---------------- ENTITIES ----------------
  pushPair(out, 0, 'SECTION')
  pushPair(out, 2, 'ENTITIES')

  let emittedCount = 0
  for (const layer of resolved) {
    const lines: LineEntity2D[] = []
    for (const e of layer.entities) {
      if (e.kind === 'line') {
        lines.push(e)
      } else if (e.kind === 'circle') {
        emitCircle(out, layer.name, e, layer.z)
        emittedCount++
      } else {
        emitArc(out, layer.name, e, layer.z)
        emittedCount++
      }
    }

    // 連續直線串接成 LWPOLYLINE（帶群組碼 38 高程，閉合迴圈帶 70=1；單獨線段輸出為 LINE）
    const chains = buildLineChains(lines)
    for (const ch of chains) {
      if (ch.points.length < 2) continue
      if (ch.closed && ch.points.length >= 4) {
        emitLwPolyline(out, layer.name, ch.points, true, layer.z)
        emittedCount++
      } else if (!ch.closed && ch.points.length === 2) {
        emitLine(out, layer.name, ch.points[0].x, ch.points[0].y, ch.points[1].x, ch.points[1].y, layer.z)
        emittedCount++
      } else if (ch.points.length >= 3) {
        emitLwPolyline(out, layer.name, ch.points, false, layer.z)
        emittedCount++
      }
    }
  }

  pushPair(out, 0, 'ENDSEC')
  pushPair(out, 0, 'EOF')

  return {
    dxf: `${out.join('\r\n')}\r\n`,
    layerCount: resolved.length,
    entityCount: emittedCount,
    layerNames: resolved.map((r) => r.name),
  }
}
