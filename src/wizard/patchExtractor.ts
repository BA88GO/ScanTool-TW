// SPDX-License-Identifier: AGPL-3.0-only
// 模組 3：局部貼合曲面擷取器（純前端獨立幾何演算法，不依賴 src/core/ 或 Worker）
// 流程：
// 1. 唯讀擷取選區與鄰域原始網格，套用 World Matrix 並執行 0.001 mm 空間頂點焊接（避免未索引 STL 產生假性邊界）
// 2. 平底厚塊模式下先計算平均法向 avgN 並自動剔除 dot(triNormal, avgN) <= 0.15 之倒扣或近垂直三角形
// 3. 保留最大單一連通區 → 原網格選區內部自動填洞（包圍小洞 < 300 面 ＋ 2 邊相鄰迭代收斂 5 次）
// 4. 純流形邊界清理（消除非流形邊與蝴蝶結頂點，確保每個邊界頂點嚴格只連 2 條邊界邊）
// 5. Taubin 體積保持拉普拉斯平滑（0～5 次）＋ 裝配間隙法向外擴（預設 0.2 mm）
// 6. 統一平底面投影（planeD = minProj - thickness）或等厚曲面殼拉伸，縫合側壁並驗證單一封閉流形（水密）

import { t } from '../i18n'

export type PatchExtrudeMode = 'average-normal' | 'vertex-normal'

export interface PatchSourceMesh {
  /** 唯讀掃描網格頂點陣列（模型局部座標） */
  positions: Float32Array
  /** 唯讀掃描網格三角形索引陣列（每 3 個一組） */
  indices: Uint32Array
}

export interface PatchExtractOptions {
  /** 拉普拉斯平滑次數（0 ～ 5，預設 2） */
  smoothIterations: number
  /** 裝配間隙外擴（mm，預設 0.2，沿法向量向外偏移貼合面） */
  clearanceMm: number
  /** 實體加厚厚度（mm，預設 6.0） */
  thicknessMm: number
  /** 生成方向：平底厚塊（沿平均法向）或等厚曲面殼（沿各點法向） */
  extrudeMode: PatchExtrudeMode
  /** 過濾孤立碎塊門檻（保留向後相容，實際嚴格保留最大單一連通區） */
  minComponentTriangles?: number
}

export interface PatchSolidResult {
  /** 世界座標頂點陣列（單位 mm）：[x0, y0, z0, ...] */
  positions: Float32Array
  /** 封閉實體三角形索引（外法線 CCW）：[a0, b0, c0, ...] */
  indices: Uint32Array
  /** 頂面（貼合面）三角形數 */
  topTriangles: number
  /** 底面三角形數 */
  bottomTriangles: number
  /** 側壁縫合三角形數 */
  sideTriangles: number
  /** 總三角形數 */
  totalTriangles: number
  /** 開放邊界邊數（縫合前） */
  boundaryEdges: number
  /** 開放邊界迴路數（理想為 1 條單一外圈） */
  boundaryLoops: number
  /** 拓樸驗證：每條無向邊是否皆恰好被 2 個反向有向邊共用（100% 水密） */
  watertight: boolean
  /** 是否為單一封閉流形（水密 ＋ 單一殼體 ＋ 每個邊界頂點嚴格連接 2 條邊界邊） */
  singleClosedManifold: boolean
  /** 實體世界座標包圍盒（單位 mm） */
  bounds: { min: [number, number, number]; max: [number, number, number] }
}

export interface PatchNurbsGridOptions {
  /** 規則網格採樣解析度（M × N，預設 48；常用 32 / 48 / 64 / 96 / 128） */
  gridResolution: number
  /** 2D 高度場拉普拉斯平滑次數（0 ～ 5，預設 1；0 為完全保留銳邊不做平滑） */
  smoothIterations: number
  /** 裝配間隙外擴（mm，預設 0.2，沿平均法向量 N 偏移） */
  clearanceMm: number
  /** UV 包圍盒向外延伸餘量（mm，預設 2.0，確保曲面可完整切穿 CAD 實體） */
  uvMarginMm?: number
}

export interface PatchNurbsFrame {
  /** 局部座標系原點（世界座標，單位 mm） */
  origin: [number, number, number]
  /** 曲面平均單位法向量 N（世界座標） */
  normal: [number, number, number]
  /** 有效採樣點之最小高度（含裝配間隙，單位 mm） */
  minHeight: number
  /** 有效採樣點之最大高度（含裝配間隙，單位 mm） */
  maxHeight: number
}

export interface PatchNurbsDiagnostics {
  /** 選區於緊密 UV 包圍盒內的有效面積覆蓋率（0.0 ～ 1.0） */
  coverageRatio: number
  /** 法線與平均法線夾角大於 70° 之陡峭面片比例（0.0 ～ 1.0） */
  steepFaceRatio: number
  /** 是否觸發防呆提醒（覆蓋率 < 65% 或陡峭面片 > 10%） */
  warn: boolean
}

export interface PatchNurbsGridResult {
  /** U 方向控制點數（M = K1 + 1） */
  nu: number
  /** V 方向控制點數（N = K2 + 1） */
  nv: number
  /**
   * 3D 世界座標控制點陣列（單位 mm），長度為 nu * nv * 3。
   * 儲存順序符合 IGES Entity 128 規範（U 索引 i 變化最快）：
   * 點 (i, j) 位於索引 (j * nu + i) * 3。
   */
  points: Float64Array
  /** 實際命中選區三角形之有效格點數 */
  validCells: number
  /** 總格點數（nu * nv） */
  totalCells: number
  /** 局部投影座標系與原始高度範圍（供 B-Spline 控制點防過衝夾限使用） */
  frame: PatchNurbsFrame
  /** 曲面控制點世界座標包圍盒（單位 mm） */
  bounds: { min: [number, number, number]; max: [number, number, number] }
}

/** 空間頂點焊接容許誤差：0.001 mm（1e-3 mm） */
const WELD_INV = 1_000
const WELD_TOL_SQ = 1e-6
/** 平底厚塊模式下，剔除倒扣／近垂直三角形之法線點積門檻 */
const AVERAGE_NORMAL_MIN_DOT = 0.15
/** 內部未選取破洞自動填補之最大連通區塊面數上限 */
const MAX_HOLE_FILL_TRIS = 300
/** 2 條以上邊相鄰未選取三角形自動納入選區之最大迭代次數 */
const HOLE_FILL_NEIGHBOR_PASSES = 5

interface Tri {
  a: number
  b: number
  c: number
}

/** 計算 4×4 行主序（Three.js column-major）矩陣左上 3×3 行列式 */
function det3x3(m: ArrayLike<number>): number {
  const a = m[0], b = m[4], c = m[8]
  const d = m[1], e = m[5], f = m[9]
  const g = m[2], h = m[6], i = m[10]
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
}

function edgeKey(u: number, v: number, stride: number): number {
  return u < v ? u * stride + v : v * stride + u
}

function dirEdgeKey(u: number, v: number, stride: number): number {
  return u * stride + v
}

function triCross(
  coords: ArrayLike<number>,
  a: number,
  b: number,
  c: number,
): [number, number, number] {
  const ax = coords[a * 3], ay = coords[a * 3 + 1], az = coords[a * 3 + 2]
  const ux = coords[b * 3] - ax, uy = coords[b * 3 + 1] - ay, uz = coords[b * 3 + 2] - az
  const vx = coords[c * 3] - ax, vy = coords[c * 3 + 1] - ay, vz = coords[c * 3 + 2] - az
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
}

/** 計算面積加權平均單位法向量 */
function computeAverageNormal(
  tris: readonly Tri[],
  coords: ArrayLike<number>,
): [number, number, number] {
  let nx = 0, ny = 0, nz = 0
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i]
    const [cx, cy, cz] = triCross(coords, t.a, t.b, t.c)
    nx += cx
    ny += cy
    nz += cz
  }
  const len = Math.hypot(nx, ny, nz)
  if (len > 1e-12) return [nx / len, ny / len, nz / len]
  return [0, 0, 1]
}

/**
 * 僅保留最大單一連通區塊（Largest Connected Component）
 */
function keepLargestConnectedComponent(tris: Tri[], vertCount: number): Tri[] {
  const n = tris.length
  if (n <= 1) return tris
  const stride = vertCount + 1
  const edgeToTris = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const t = tris[i]
    const keys = [
      edgeKey(t.a, t.b, stride),
      edgeKey(t.b, t.c, stride),
      edgeKey(t.c, t.a, stride),
    ]
    for (const k of keys) {
      let list = edgeToTris.get(k)
      if (!list) {
        list = []
        edgeToTris.set(k, list)
      }
      list.push(i)
    }
  }

  const visited = new Uint8Array(n)
  const queue = new Int32Array(n)
  let best: Tri[] = []

  for (let start = 0; start < n; start++) {
    if (visited[start]) continue
    visited[start] = 1
    let head = 0
    let tail = 0
    queue[tail++] = start
    const comp: Tri[] = []
    while (head < tail) {
      const idx = queue[head++]
      const t = tris[idx]
      comp.push(t)
      const keys = [
        edgeKey(t.a, t.b, stride),
        edgeKey(t.b, t.c, stride),
        edgeKey(t.c, t.a, stride),
      ]
      for (const k of keys) {
        const adj = edgeToTris.get(k)
        if (!adj) continue
        for (let j = 0; j < adj.length; j++) {
          const nb = adj[j]
          if (!visited[nb]) {
            visited[nb] = 1
            queue[tail++] = nb
          }
        }
      }
    }
    if (comp.length > best.length) {
      best = comp
    }
  }

  return best
}

/**
 * 透過邊鄰接 BFS 統一單一連通區所有三角形的法線繞序，並保持與原始平均法向一致
 */
function orientComponent(comp: Tri[], coords: number[], vertCount: number): Tri[] {
  const n = comp.length
  if (n <= 1) return comp
  const stride = vertCount + 1

  let origNx = 0, origNy = 0, origNz = 0
  let seedIdx = 0
  let maxAreaSq = -1
  for (let i = 0; i < n; i++) {
    const t = comp[i]
    const [cx, cy, cz] = triCross(coords, t.a, t.b, t.c)
    origNx += cx
    origNy += cy
    origNz += cz
    const areaSq = cx * cx + cy * cy + cz * cz
    if (areaSq > maxAreaSq) {
      maxAreaSq = areaSq
      seedIdx = i
    }
  }

  const edgeToTris = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const t = comp[i]
    for (const [u, v] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as const) {
      const k = edgeKey(u, v, stride)
      let list = edgeToTris.get(k)
      if (!list) {
        list = []
        edgeToTris.set(k, list)
      }
      list.push(i)
    }
  }

  const out: Tri[] = comp.map((t) => ({ a: t.a, b: t.b, c: t.c }))
  const visited = new Uint8Array(n)
  const queue = new Int32Array(n)
  visited[seedIdx] = 1
  let head = 0
  let tail = 0
  queue[tail++] = seedIdx

  const hasDirected = (t: Tri, u: number, v: number): boolean =>
    (t.a === u && t.b === v) || (t.b === u && t.c === v) || (t.c === u && t.a === v)

  while (head < tail) {
    const curIdx = queue[head++]
    const cur = out[curIdx]
    const edges: readonly [number, number][] = [
      [cur.a, cur.b],
      [cur.b, cur.c],
      [cur.c, cur.a],
    ]
    for (const [u, v] of edges) {
      const adj = edgeToTris.get(edgeKey(u, v, stride))
      if (!adj) continue
      for (let j = 0; j < adj.length; j++) {
        const nbIdx = adj[j]
        if (visited[nbIdx]) continue
        visited[nbIdx] = 1
        const nb = out[nbIdx]
        if (hasDirected(nb, u, v)) {
          const tmp = nb.b
          nb.b = nb.c
          nb.c = tmp
        }
        queue[tail++] = nbIdx
      }
    }
  }

  let newNx = 0, newNy = 0, newNz = 0
  for (let i = 0; i < n; i++) {
    const t = out[i]
    const [cx, cy, cz] = triCross(coords, t.a, t.b, t.c)
    newNx += cx
    newNy += cy
    newNz += cz
  }
  if (newNx * origNx + newNy * origNy + newNz * origNz < 0) {
    for (let i = 0; i < n; i++) {
      const tmp = out[i].b
      out[i].b = out[i].c
      out[i].c = tmp
    }
  }
  return out
}

/**
 * 在已焊接之原始局部網格上執行「內部填洞（Hole Filling on Selection）」：
 * 1. 若未選取的小連通區塊（< MAX_HOLE_FILL_TRIS 面）完全被已選取區域包圍，自動納入選區。
 * 2. 若未選取三角形有 >= 2 條邊與已選取三角形相鄰，自動納入選區（重複收斂 5 次）。
 * 3. 再檢查一次新形成之完全包圍小洞並填補，徹底消除選區內部漏刷洞（杜絕內部貫穿柱子）。
 */
function fillSelectionHolesOnMesh(
  localTris: readonly Tri[],
  selectedMask: Uint8Array,
  vertCount: number,
): void {
  const n = localTris.length
  if (n === 0) return
  const stride = vertCount + 1

  const edgeToTris = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const t = localTris[i]
    const keys = [
      edgeKey(t.a, t.b, stride),
      edgeKey(t.b, t.c, stride),
      edgeKey(t.c, t.a, stride),
    ]
    for (const k of keys) {
      let list = edgeToTris.get(k)
      if (!list) {
        list = []
        edgeToTris.set(k, list)
      }
      list.push(i)
    }
  }

  const fillEnclosedUnselectedComponents = () => {
    const visited = new Uint8Array(n)
    const queue = new Int32Array(n)

    for (let start = 0; start < n; start++) {
      if (selectedMask[start] || visited[start]) continue
      visited[start] = 1
      let head = 0
      let tail = 0
      queue[tail++] = start
      const comp: number[] = []
      let touchesSelected = false
      let touchesOpenBoundary = false

      while (head < tail) {
        const idx = queue[head++]
        comp.push(idx)
        const t = localTris[idx]
        const keys = [
          edgeKey(t.a, t.b, stride),
          edgeKey(t.b, t.c, stride),
          edgeKey(t.c, t.a, stride),
        ]
        for (const k of keys) {
          const adj = edgeToTris.get(k)
          if (!adj || adj.length < 2) {
            touchesOpenBoundary = true
            continue
          }
          for (let j = 0; j < adj.length; j++) {
            const nb = adj[j]
            if (nb === idx) continue
            if (selectedMask[nb]) {
              touchesSelected = true
            } else if (!visited[nb]) {
              visited[nb] = 1
              queue[tail++] = nb
            }
          }
        }
      }

      // 完全被已選取區域包圍且面數小於門檻的內部破洞 → 納入選區
      if (!touchesOpenBoundary && touchesSelected && comp.length > 0 && comp.length < MAX_HOLE_FILL_TRIS) {
        for (let i = 0; i < comp.length; i++) {
          selectedMask[comp[i]] = 1
        }
      }
    }
  }

  // 第一輪：填補完全被包圍的內部小洞
  fillEnclosedUnselectedComponents()

  // 第二輪：任一未選取三角形有 >= 2 條邊與已選取三角形相鄰則納入（收斂 5 次）
  for (let pass = 0; pass < HOLE_FILL_NEIGHBOR_PASSES; pass++) {
    const toAdd: number[] = []
    for (let i = 0; i < n; i++) {
      if (selectedMask[i]) continue
      const t = localTris[i]
      const keys = [
        edgeKey(t.a, t.b, stride),
        edgeKey(t.b, t.c, stride),
        edgeKey(t.c, t.a, stride),
      ]
      let adjSelectedEdges = 0
      for (let e = 0; e < 3; e++) {
        const adj = edgeToTris.get(keys[e])
        if (!adj) continue
        for (let j = 0; j < adj.length; j++) {
          const nb = adj[j]
          if (nb !== i && selectedMask[nb]) {
            adjSelectedEdges++
            break
          }
        }
      }
      if (adjSelectedEdges >= 2) {
        toAdd.push(i)
      }
    }
    if (toAdd.length === 0) break
    for (let i = 0; i < toAdd.length; i++) {
      selectedMask[toAdd[i]] = 1
    }
  }

  // 第三輪：收斂後再掃描一次新封閉的小破洞
  fillEnclosedUnselectedComponents()
}

/**
 * 純流形邊界清理（Manifold Cleanup）：
 * 1. 移除非流形邊（> 2 面共用或同向重疊）
 * 2. 檢查所有邊界頂點：若某頂點連接超過 2 條邊界邊（蝴蝶結非流形點）或具多個不連通扇區，
 *    迴圈移除較小扇區或懸掛三角形，直到每一個邊界頂點都嚴格只連著 2 條邊界邊。
 */
function enforceManifoldPatch(input: Tri[], vertCount: number): Tri[] {
  const stride = vertCount + 1
  let tris = input

  for (let pass = 0; pass < 20; pass++) {
    if (tris.length === 0) break

    // 1. 移除非流形邊（一條無向邊超過 2 個面，或同一有向邊出現 2 次以上）
    const undirCount = new Map<number, number>()
    const dirUsed = new Set<number>()
    const cleanEdges: Tri[] = []
    let removed = 0

    for (let i = 0; i < tris.length; i++) {
      const t = tris[i]
      const uk0 = edgeKey(t.a, t.b, stride)
      const uk1 = edgeKey(t.b, t.c, stride)
      const uk2 = edgeKey(t.c, t.a, stride)
      const dk0 = dirEdgeKey(t.a, t.b, stride)
      const dk1 = dirEdgeKey(t.b, t.c, stride)
      const dk2 = dirEdgeKey(t.c, t.a, stride)

      if (
        (undirCount.get(uk0) ?? 0) >= 2 ||
        (undirCount.get(uk1) ?? 0) >= 2 ||
        (undirCount.get(uk2) ?? 0) >= 2 ||
        dirUsed.has(dk0) ||
        dirUsed.has(dk1) ||
        dirUsed.has(dk2)
      ) {
        removed++
        continue
      }

      undirCount.set(uk0, (undirCount.get(uk0) ?? 0) + 1)
      undirCount.set(uk1, (undirCount.get(uk1) ?? 0) + 1)
      undirCount.set(uk2, (undirCount.get(uk2) ?? 0) + 1)
      dirUsed.add(dk0)
      dirUsed.add(dk1)
      dirUsed.add(dk2)
      cleanEdges.push(t)
    }

    tris = cleanEdges

    // 2. 統計每個頂點的入射三角形與邊界邊連接數
    const vertTris = new Map<number, number[]>()
    const boundaryDeg = new Map<number, number>()
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i]
      for (const v of [t.a, t.b, t.c]) {
        let list = vertTris.get(v)
        if (!list) {
          list = []
          vertTris.set(v, list)
        }
        list.push(i)
      }
      const pairs: readonly [number, number][] = [
        [t.a, t.b],
        [t.b, t.c],
        [t.c, t.a],
      ]
      for (const [u, v] of pairs) {
        if ((undirCount.get(edgeKey(u, v, stride)) ?? 0) === 1) {
          boundaryDeg.set(u, (boundaryDeg.get(u) ?? 0) + 1)
          boundaryDeg.set(v, (boundaryDeg.get(v) ?? 0) + 1)
        }
      }
    }

    const dropTri = new Uint8Array(tris.length)
    let pinchDrops = 0

    // 2a. 檢查所有具多扇區（蝴蝶結）或邊界邊數 > 2 的頂點
    for (const [v, inc] of vertTris) {
      if (inc.length <= 1) continue
      const bDeg = boundaryDeg.get(v) ?? 0
      const localVisited = new Uint8Array(inc.length)
      const fans: number[][] = []
      const otherVerts: [number, number][] = inc.map((ti) => {
        const t = tris[ti]
        if (t.a === v) return [t.b, t.c]
        if (t.b === v) return [t.c, t.a]
        return [t.a, t.b]
      })

      for (let i = 0; i < inc.length; i++) {
        if (localVisited[i]) continue
        localVisited[i] = 1
        const fan: number[] = [i]
        const stack: number[] = [i]
        while (stack.length > 0) {
          const cur = stack.pop()!
          const [p1, q1] = otherVerts[cur]
          for (let j = 0; j < inc.length; j++) {
            if (localVisited[j]) continue
            const [p2, q2] = otherVerts[j]
            if (p1 === p2 || p1 === q2 || q1 === p2 || q1 === q2) {
              localVisited[j] = 1
              fan.push(j)
              stack.push(j)
            }
          }
        }
        fans.push(fan)
      }

      if (fans.length > 1) {
        fans.sort((a, b) => b.length - a.length)
        for (let f = 1; f < fans.length; f++) {
          for (const localIdx of fans[f]) {
            const ti = inc[localIdx]
            if (!dropTri[ti]) {
              dropTri[ti] = 1
              pinchDrops++
            }
          }
        }
      } else if (bDeg > 2) {
        // 防呆：若單一扇區仍殘留 > 2 條邊界邊，移除該頂點上具最多邊界邊的懸掛三角形
        let worstTri = -1
        let worstScore = -1
        for (let i = 0; i < inc.length; i++) {
          const ti = inc[i]
          const t = tris[ti]
          let bCount = 0
          if ((undirCount.get(edgeKey(t.a, t.b, stride)) ?? 0) === 1) bCount++
          if ((undirCount.get(edgeKey(t.b, t.c, stride)) ?? 0) === 1) bCount++
          if ((undirCount.get(edgeKey(t.c, t.a, stride)) ?? 0) === 1) bCount++
          if (bCount > worstScore) {
            worstScore = bCount
            worstTri = ti
          }
        }
        if (worstTri >= 0 && !dropTri[worstTri]) {
          dropTri[worstTri] = 1
          pinchDrops++
        }
      }
    }

    if (pinchDrops > 0) {
      const next: Tri[] = []
      for (let i = 0; i < tris.length; i++) {
        if (!dropTri[i]) next.push(tris[i])
      }
      tris = next
    }

    if (removed === 0 && pinchDrops === 0) break
  }

  return tris
}

/** 計算開放邊界迴路數量，並驗證每個邊界頂點是否嚴格只連 2 條邊界邊 */
function analyzeBoundaryLoops(boundaryEdges: readonly [number, number][]): {
  loops: number
  strictManifoldBoundary: boolean
} {
  if (boundaryEdges.length === 0) {
    return { loops: 0, strictManifoldBoundary: true }
  }
  const outMap = new Map<number, number[]>()
  const inDeg = new Map<number, number>()
  for (let i = 0; i < boundaryEdges.length; i++) {
    const [u, v] = boundaryEdges[i]
    let list = outMap.get(u)
    if (!list) {
      list = []
      outMap.set(u, list)
    }
    list.push(v)
    inDeg.set(v, (inDeg.get(v) ?? 0) + 1)
  }

  let strictManifoldBoundary = true
  for (const [u, outs] of outMap) {
    if (outs.length !== 1 || (inDeg.get(u) ?? 0) !== 1) {
      strictManifoldBoundary = false
      break
    }
  }

  const visited = new Set<number>()
  let loops = 0
  for (const start of outMap.keys()) {
    if (visited.has(start)) continue
    loops++
    let cur: number | undefined = start
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur)
      const outs = outMap.get(cur)
      cur = outs && outs.length > 0 ? outs[0] : undefined
    }
  }

  return { loops, strictManifoldBoundary }
}

/** 計算頂點面積加權單位法向量 */
function computeUnitVertexNormals(coords: Float64Array, tris: Tri[], vertCount: number): Float64Array {
  const normals = new Float64Array(vertCount * 3)
  for (let i = 0; i < tris.length; i++) {
    const { a, b, c } = tris[i]
    const ax = coords[a * 3], ay = coords[a * 3 + 1], az = coords[a * 3 + 2]
    const ux = coords[b * 3] - ax, uy = coords[b * 3 + 1] - ay, uz = coords[b * 3 + 2] - az
    const vx = coords[c * 3] - ax, vy = coords[c * 3 + 1] - ay, vz = coords[c * 3 + 2] - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    normals[a * 3] += nx; normals[a * 3 + 1] += ny; normals[a * 3 + 2] += nz
    normals[b * 3] += nx; normals[b * 3 + 1] += ny; normals[b * 3 + 2] += nz
    normals[c * 3] += nx; normals[c * 3 + 1] += ny; normals[c * 3 + 2] += nz
  }
  for (let v = 0; v < vertCount; v++) {
    const x = normals[v * 3], y = normals[v * 3 + 1], z = normals[v * 3 + 2]
    const len = Math.hypot(x, y, z)
    if (len > 1e-12) {
      normals[v * 3] = x / len
      normals[v * 3 + 1] = y / len
      normals[v * 3 + 2] = z / len
    } else {
      normals[v * 3] = 0
      normals[v * 3 + 1] = 0
      normals[v * 3 + 2] = 1
    }
  }
  return normals
}

/**
 * Taubin 體積保持拉普拉斯平滑：
 * 透過正向平滑（+lambda）與反向微膨脹（mu）消除掃描雜訊顆粒，同時避免曲面整體收縮影響裝配貼合度。
 * 邊界頂點僅沿相鄰邊界頂點微幅平滑，避免輪廓內縮變形。
 */
function smoothSurface(
  coords: Float64Array,
  tris: Tri[],
  vertCount: number,
  boundaryEdges: readonly [number, number][],
  iterations: number,
): void {
  const iters = Math.max(0, Math.min(5, Math.round(iterations)))
  if (iters === 0 || vertCount === 0) return

  const neighbors: Set<number>[] = Array.from({ length: vertCount }, () => new Set<number>())
  for (let i = 0; i < tris.length; i++) {
    const { a, b, c } = tris[i]
    neighbors[a].add(b); neighbors[a].add(c)
    neighbors[b].add(a); neighbors[b].add(c)
    neighbors[c].add(a); neighbors[c].add(b)
  }

  const isBoundary = new Uint8Array(vertCount)
  const boundaryNeighbors: Set<number>[] = Array.from({ length: vertCount }, () => new Set<number>())
  for (let i = 0; i < boundaryEdges.length; i++) {
    const [u, v] = boundaryEdges[i]
    isBoundary[u] = 1
    isBoundary[v] = 1
    boundaryNeighbors[u].add(v)
    boundaryNeighbors[v].add(u)
  }

  const adjLists: number[][] = neighbors.map((s) => [...s])
  const bndLists: number[][] = boundaryNeighbors.map((s) => [...s])
  const tmp = new Float64Array(coords.length)

  const stepPass = (factorInterior: number, factorBoundary: number) => {
    for (let v = 0; v < vertCount; v++) {
      const list = isBoundary[v] ? bndLists[v] : adjLists[v]
      const k = list.length
      const vx = coords[v * 3], vy = coords[v * 3 + 1], vz = coords[v * 3 + 2]
      if (k === 0) {
        tmp[v * 3] = vx; tmp[v * 3 + 1] = vy; tmp[v * 3 + 2] = vz
        continue
      }
      let sx = 0, sy = 0, sz = 0
      for (let j = 0; j < k; j++) {
        const nb = list[j]
        sx += coords[nb * 3]
        sy += coords[nb * 3 + 1]
        sz += coords[nb * 3 + 2]
      }
      const w = isBoundary[v] ? factorBoundary : factorInterior
      tmp[v * 3] = vx + w * (sx / k - vx)
      tmp[v * 3 + 1] = vy + w * (sy / k - vy)
      tmp[v * 3 + 2] = vz + w * (sz / k - vz)
    }
    coords.set(tmp)
  }

  for (let it = 0; it < iters; it++) {
    stepPass(0.45, 0.25)
    stepPass(-0.47, -0.24)
  }
}

/**
 * 驗證最終封閉實體是否 100% 封閉水密且為單一殼體
 * （每條無向邊恰為 1 條正向邊 + 1 條反向邊，且所有面連通為單一殼體）
 */
function verifyWatertightSolid(
  indices: Uint32Array,
  vertCount: number,
): { watertight: boolean; singleShell: boolean } {
  const triCount = Math.floor(indices.length / 3)
  if (triCount < 4) return { watertight: false, singleShell: false }
  const stride = vertCount + 1
  const edges = new Map<number, [number, number]>()
  const edgeToTris = new Map<number, number[]>()

  for (let ti = 0; ti < triCount; ti++) {
    const a = indices[ti * 3]
    const b = indices[ti * 3 + 1]
    const c = indices[ti * 3 + 2]
    const pairs: readonly [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ]
    for (const [u, v] of pairs) {
      if (u === v) return { watertight: false, singleShell: false }
      const lo = u < v ? u : v
      const hi = u < v ? v : u
      const key = lo * stride + hi
      let rec = edges.get(key)
      if (!rec) {
        rec = [0, 0]
        edges.set(key, rec)
      }
      if (u < v) rec[0]++
      else rec[1]++

      let list = edgeToTris.get(key)
      if (!list) {
        list = []
        edgeToTris.set(key, list)
      }
      list.push(ti)
    }
  }

  let watertight = true
  for (const [fwd, rev] of edges.values()) {
    if (fwd !== 1 || rev !== 1) {
      watertight = false
      break
    }
  }

  // BFS 驗證是否為單一連通殼體
  const visited = new Uint8Array(triCount)
  const queue = new Int32Array(triCount)
  visited[0] = 1
  let head = 0
  let tail = 0
  queue[tail++] = 0
  while (head < tail) {
    const ti = queue[head++]
    const a = indices[ti * 3]
    const b = indices[ti * 3 + 1]
    const c = indices[ti * 3 + 2]
    const keys = [
      edgeKey(a, b, stride),
      edgeKey(b, c, stride),
      edgeKey(c, a, stride),
    ]
    for (let e = 0; e < 3; e++) {
      const adj = edgeToTris.get(keys[e])
      if (!adj) continue
      for (let j = 0; j < adj.length; j++) {
        const nb = adj[j]
        if (!visited[nb]) {
          visited[nb] = 1
          queue[tail++] = nb
        }
      }
    }
  }

  return { watertight, singleShell: tail === triCount }
}

/**
 * 從已選取的掃描網格三角形子集生成 100% 封閉水密實體（世界座標，單位 mm）。
 * 全程唯讀來源幾何陣列，絕不改動原始掃描檔。
 */
export function extractWatertightPatch(
  mesh: PatchSourceMesh,
  selectedTriangles: ReadonlySet<number> | ArrayLike<number>,
  worldMatrix: ArrayLike<number> | null,
  options: PatchExtractOptions,
): PatchSolidResult {
  const { positions, indices } = mesh
  const totalMeshTris = Math.floor(indices.length / 3)
  const selectedSet = new Set<number>()
  const faceList: number[] =
    selectedTriangles instanceof Set ? [...selectedTriangles] : Array.from(selectedTriangles)
  for (let i = 0; i < faceList.length; i++) {
    const fi = faceList[i]
    if (fi >= 0 && fi < totalMeshTris) selectedSet.add(fi)
  }

  if (selectedSet.size === 0) {
    throw new Error(t('wiz.patch.errNoSelection'))
  }

  const m = worldMatrix && worldMatrix.length >= 16 ? worldMatrix : null
  const flipWinding = m ? det3x3(m) < 0 : false

  // 步驟 1a：計算選區在模型局部座標的包圍盒，擴大邊界以納入相鄰未選取三角形（供原網格內部填洞使用）
  let lbMinX = Infinity, lbMinY = Infinity, lbMinZ = Infinity
  let lbMaxX = -Infinity, lbMaxY = -Infinity, lbMaxZ = -Infinity
  for (const fi of selectedSet) {
    for (let k = 0; k < 3; k++) {
      const vi = indices[fi * 3 + k] * 3
      const x = positions[vi], y = positions[vi + 1], z = positions[vi + 2]
      if (x < lbMinX) lbMinX = x; if (x > lbMaxX) lbMaxX = x
      if (y < lbMinY) lbMinY = y; if (y > lbMaxY) lbMaxY = y
      if (z < lbMinZ) lbMinZ = z; if (z > lbMaxZ) lbMaxZ = z
    }
  }
  const diag = Math.hypot(lbMaxX - lbMinX, lbMaxY - lbMinY, lbMaxZ - lbMinZ)
  const pad = Math.max(2.0, diag * 0.05)
  lbMinX -= pad; lbMinY -= pad; lbMinZ -= pad
  lbMaxX += pad; lbMaxY += pad; lbMaxZ += pad

  // 步驟 1b：0.001 mm 空間頂點焊接（含 3×3×3 鄰格檢查，徹底避免未索引 STL 假性邊界）
  const weldedCoords: number[] = []
  const spatialBuckets = new Map<string, number[]>()
  const srcToWelded = new Map<number, number>()

  const getWeldedVertex = (srcIdx: number): number => {
    const cached = srcToWelded.get(srcIdx)
    if (cached !== undefined) return cached

    const lx = positions[srcIdx * 3]
    const ly = positions[srcIdx * 3 + 1]
    const lz = positions[srcIdx * 3 + 2]
    let wx = lx, wy = ly, wz = lz
    if (m) {
      wx = m[0] * lx + m[4] * ly + m[8] * lz + m[12]
      wy = m[1] * lx + m[5] * ly + m[9] * lz + m[13]
      wz = m[2] * lx + m[6] * ly + m[10] * lz + m[14]
    }

    const gx = Math.floor(wx * WELD_INV)
    const gy = Math.floor(wy * WELD_INV)
    const gz = Math.floor(wz * WELD_INV)

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = spatialBuckets.get(`${gx + dx},${gy + dy},${gz + dz}`)
          if (!bucket) continue
          for (let i = 0; i < bucket.length; i++) {
            const id = bucket[i]
            const rx = weldedCoords[id * 3] - wx
            const ry = weldedCoords[id * 3 + 1] - wy
            const rz = weldedCoords[id * 3 + 2] - wz
            if (rx * rx + ry * ry + rz * rz <= WELD_TOL_SQ) {
              srcToWelded.set(srcIdx, id)
              return id
            }
          }
        }
      }
    }

    const newId = weldedCoords.length / 3
    weldedCoords.push(wx, wy, wz)
    const homeKey = `${gx},${gy},${gz}`
    let homeBucket = spatialBuckets.get(homeKey)
    if (!homeBucket) {
      homeBucket = []
      spatialBuckets.set(homeKey, homeBucket)
    }
    homeBucket.push(newId)
    srcToWelded.set(srcIdx, newId)
    return newId
  }

  // 收集選區與鄰域三角形（已焊接、去退化與去重）
  const localTris: Tri[] = []
  const localSelectedFlags: number[] = []
  const seenTriKeys = new Set<string>()

  const pushMeshTri = (fi: number, isSelected: boolean) => {
    const ia = indices[fi * 3]
    const ib = indices[fi * 3 + 1]
    const ic = indices[fi * 3 + 2]
    const a = getWeldedVertex(ia)
    const b = getWeldedVertex(flipWinding ? ic : ib)
    const c = getWeldedVertex(flipWinding ? ib : ic)
    if (a === b || b === c || c === a) return

    const [cx, cy, cz] = triCross(weldedCoords, a, b, c)
    if (cx * cx + cy * cy + cz * cz < 1e-12) return

    let s0 = a, s1 = b, s2 = c
    if (s0 > s1) { const t = s0; s0 = s1; s1 = t }
    if (s1 > s2) { const t = s1; s1 = s2; s2 = t }
    if (s0 > s1) { const t = s0; s0 = s1; s1 = t }
    const tk = `${s0},${s1},${s2}`
    if (seenTriKeys.has(tk)) return
    seenTriKeys.add(tk)
    localTris.push({ a, b, c })
    localSelectedFlags.push(isSelected ? 1 : 0)
  }

  // 先加入已選取三角形，確保其優先保留
  for (const fi of selectedSet) {
    pushMeshTri(fi, true)
  }
  // 再加入包圍盒內的未選取三角形，供原網格拓撲填洞使用
  for (let fi = 0; fi < totalMeshTris; fi++) {
    if (selectedSet.has(fi)) continue
    const ia = indices[fi * 3] * 3
    const ib = indices[fi * 3 + 1] * 3
    const ic = indices[fi * 3 + 2] * 3
    const inBox =
      (positions[ia] >= lbMinX && positions[ia] <= lbMaxX &&
        positions[ia + 1] >= lbMinY && positions[ia + 1] <= lbMaxY &&
        positions[ia + 2] >= lbMinZ && positions[ia + 2] <= lbMaxZ) ||
      (positions[ib] >= lbMinX && positions[ib] <= lbMaxX &&
        positions[ib + 1] >= lbMinY && positions[ib + 1] <= lbMaxY &&
        positions[ib + 2] >= lbMinZ && positions[ib + 2] <= lbMaxZ) ||
      (positions[ic] >= lbMinX && positions[ic] <= lbMaxX &&
        positions[ic + 1] >= lbMinY && positions[ic + 1] <= lbMaxY &&
        positions[ic + 2] >= lbMinZ && positions[ic + 2] <= lbMaxZ)
    if (inBox) {
      pushMeshTri(fi, false)
    }
  }

  const weldedVertCount = weldedCoords.length / 3
  const selectedMask = new Uint8Array(localSelectedFlags)

  // 步驟 2：平底厚塊模式下，先計算選區平均法向 avgN 並自動剔除倒扣／近垂直三角形（dot <= 0.15）
  const initialSelectedTris: Tri[] = []
  for (let i = 0; i < localTris.length; i++) {
    if (selectedMask[i]) initialSelectedTris.push(localTris[i])
  }
  if (initialSelectedTris.length === 0) {
    throw new Error(t('wiz.patch.errNoValidTris'))
  }

  if (options.extrudeMode === 'average-normal') {
    const [avgNx, avgNy, avgNz] = computeAverageNormal(initialSelectedTris, weldedCoords)
    for (let i = 0; i < localTris.length; i++) {
      if (!selectedMask[i]) continue
      const t = localTris[i]
      const [cx, cy, cz] = triCross(weldedCoords, t.a, t.b, t.c)
      const len = Math.hypot(cx, cy, cz)
      if (len <= 1e-12) {
        selectedMask[i] = 0
        continue
      }
      const dot = (cx * avgNx + cy * avgNy + cz * avgNz) / len
      if (dot <= AVERAGE_NORMAL_MIN_DOT) {
        selectedMask[i] = 0
      }
    }
  }

  // 步驟 3：在原網格上執行選區內部填洞（包圍小洞 < 300 面 ＋ 2 邊相鄰迭代收斂 5 次）
  fillSelectionHolesOnMesh(localTris, selectedMask, weldedVertCount)

  const filledTris: Tri[] = []
  for (let i = 0; i < localTris.length; i++) {
    if (selectedMask[i]) filledTris.push(localTris[i])
  }
  if (filledTris.length === 0) {
    throw new Error(t('wiz.patch.errAllUndercut'))
  }

  // 步驟 4：僅保留最大單一連通區塊 → 統一法線繞序 → 純流形邊界清理（消除蝴蝶結非流形點）
  let manifoldTris = keepLargestConnectedComponent(filledTris, weldedVertCount)
  manifoldTris = orientComponent(manifoldTris, weldedCoords, weldedVertCount)
  manifoldTris = enforceManifoldPatch(manifoldTris, weldedVertCount)
  // 清理蝴蝶結頂點後再保留最大單一連通區塊，確保結果嚴格為單一曲面
  manifoldTris = keepLargestConnectedComponent(manifoldTris, weldedVertCount)
  manifoldTris = orientComponent(manifoldTris, weldedCoords, weldedVertCount)

  if (manifoldTris.length === 0) {
    throw new Error(t('wiz.patch.errInvalidManifold'))
  }

  // 步驟 5：壓縮頂點索引（0 .. V-1）
  const oldToCompact = new Int32Array(weldedVertCount).fill(-1)
  const compactCoordsArr: number[] = []
  const topTris: Tri[] = new Array(manifoldTris.length)

  const compactVert = (oldId: number): number => {
    let cid = oldToCompact[oldId]
    if (cid >= 0) return cid
    cid = compactCoordsArr.length / 3
    oldToCompact[oldId] = cid
    compactCoordsArr.push(
      weldedCoords[oldId * 3],
      weldedCoords[oldId * 3 + 1],
      weldedCoords[oldId * 3 + 2],
    )
    return cid
  }

  for (let i = 0; i < manifoldTris.length; i++) {
    const t = manifoldTris[i]
    topTris[i] = {
      a: compactVert(t.a),
      b: compactVert(t.b),
      c: compactVert(t.c),
    }
  }

  const V = compactCoordsArr.length / 3
  const topCoords = new Float64Array(compactCoordsArr)

  // 步驟 6：找出所有開放邊界邊（僅被 1 個選中三角形使用的有向邊 a -> b）
  const stride = V + 1
  const directedEdges = new Set<number>()
  for (let i = 0; i < topTris.length; i++) {
    const { a, b, c } = topTris[i]
    directedEdges.add(dirEdgeKey(a, b, stride))
    directedEdges.add(dirEdgeKey(b, c, stride))
    directedEdges.add(dirEdgeKey(c, a, stride))
  }

  const boundaryEdges: [number, number][] = []
  for (let i = 0; i < topTris.length; i++) {
    const { a, b, c } = topTris[i]
    const edges: readonly [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ]
    for (const [u, v] of edges) {
      if (!directedEdges.has(dirEdgeKey(v, u, stride))) {
        boundaryEdges.push([u, v])
      }
    }
  }

  const boundaryInfo = analyzeBoundaryLoops(boundaryEdges)

  // 步驟 7：拉普拉斯（Taubin 體積保持）平滑
  smoothSurface(topCoords, topTris, V, boundaryEdges, options.smoothIterations)

  // 重新計算平滑後的頂點法向量
  const topNormals = computeUnitVertexNormals(topCoords, topTris, V)

  // 步驟 8：裝配間隙外擴（沿法向量向外微幅偏移貼合面，預留 3D 列印餘隙）
  const clearance = Number.isFinite(options.clearanceMm) ? options.clearanceMm : 0.2
  if (Math.abs(clearance) > 1e-9) {
    for (let v = 0; v < V; v++) {
      topCoords[v * 3] += topNormals[v * 3] * clearance
      topCoords[v * 3 + 1] += topNormals[v * 3 + 1] * clearance
      topCoords[v * 3 + 2] += topNormals[v * 3 + 2] * clearance
    }
  }

  // 重新計算平滑與外擴後的曲面平均法向（面積加權）
  const [avgNx, avgNy, avgNz] = computeAverageNormal(topTris, topCoords)

  // 步驟 9：依生成方向建立底面頂點（索引 V .. 2V - 1）
  const thickness = Math.max(0.2, Number.isFinite(options.thicknessMm) ? options.thicknessMm : 6.0)
  const solidPositions = new Float32Array(V * 2 * 3)

  // 寫入頂面頂點
  for (let i = 0; i < V * 3; i++) {
    solidPositions[i] = topCoords[i]
  }

  if (options.extrudeMode === 'average-normal') {
    // 真正的「統一平底面」拉伸：
    // 找出所有頂點沿 avgN 方向的最小投影值 minProj，將所有底面頂點統一投影到平面 planeD = minProj - thickness
    let minProj = Infinity
    for (let v = 0; v < V; v++) {
      const p =
        topCoords[v * 3] * avgNx +
        topCoords[v * 3 + 1] * avgNy +
        topCoords[v * 3 + 2] * avgNz
      if (p < minProj) minProj = p
    }
    const planeD = minProj - thickness
    for (let v = 0; v < V; v++) {
      const x = topCoords[v * 3]
      const y = topCoords[v * 3 + 1]
      const z = topCoords[v * 3 + 2]
      const proj = x * avgNx + y * avgNy + z * avgNz
      const drop = proj - planeD
      const dst = (V + v) * 3
      solidPositions[dst] = x - avgNx * drop
      solidPositions[dst + 1] = y - avgNy * drop
      solidPositions[dst + 2] = z - avgNz * drop
    }
  } else {
    // 沿各點法向建立等厚曲面殼
    for (let v = 0; v < V; v++) {
      const dst = (V + v) * 3
      solidPositions[dst] = topCoords[v * 3] - topNormals[v * 3] * thickness
      solidPositions[dst + 1] = topCoords[v * 3 + 1] - topNormals[v * 3 + 1] * thickness
      solidPositions[dst + 2] = topCoords[v * 3 + 2] - topNormals[v * 3 + 2] * thickness
    }
  }

  // 步驟 10：組裝頂面 + 反向底面 + 邊界側壁縫合三角形（確保全部法線一致朝外 Outward Winding）
  const topCount = topTris.length
  const bottomCount = topTris.length
  const sideCount = boundaryEdges.length * 2
  const totalTriangles = topCount + bottomCount + sideCount
  const solidIndices = new Uint32Array(totalTriangles * 3)

  let ptr = 0
  // 頂面（外法線 +N）
  for (let i = 0; i < topCount; i++) {
    const t = topTris[i]
    solidIndices[ptr++] = t.a
    solidIndices[ptr++] = t.b
    solidIndices[ptr++] = t.c
  }
  // 底面（反轉頂點順序 a -> c -> b，外法線 -N）
  for (let i = 0; i < bottomCount; i++) {
    const t = topTris[i]
    solidIndices[ptr++] = t.a + V
    solidIndices[ptr++] = t.c + V
    solidIndices[ptr++] = t.b + V
  }
  // 側壁縫合：對每條頂面開放邊界邊 (a -> b)，建立 (b, a, a_bot) 與 (b, a_bot, b_bot)
  for (let i = 0; i < boundaryEdges.length; i++) {
    const [a, b] = boundaryEdges[i]
    const aBot = a + V
    const bBot = b + V
    solidIndices[ptr++] = b
    solidIndices[ptr++] = a
    solidIndices[ptr++] = aBot

    solidIndices[ptr++] = b
    solidIndices[ptr++] = aBot
    solidIndices[ptr++] = bBot
  }

  // 計算包圍盒與單一封閉流形（水密）驗證
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < solidPositions.length; i += 3) {
    const x = solidPositions[i]
    const y = solidPositions[i + 1]
    const z = solidPositions[i + 2]
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }

  const check = verifyWatertightSolid(solidIndices, V * 2)
  const singleClosedManifold =
    check.watertight && check.singleShell && boundaryInfo.strictManifoldBoundary

  return {
    positions: solidPositions,
    indices: solidIndices,
    topTriangles: topCount,
    bottomTriangles: bottomCount,
    sideTriangles: sideCount,
    totalTriangles,
    boundaryEdges: boundaryEdges.length,
    boundaryLoops: boundaryInfo.loops,
    watertight: check.watertight,
    singleClosedManifold,
    bounds: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    },
  }
}

/**
 * 將封閉實體網格編碼為標準 Binary STL（Little-Endian，單位毫米）。
 */
export function buildBinaryStl(
  positions: Float32Array,
  indices: Uint32Array,
  headerText = 'ScanTool-TW Watertight Patch STL (units: mm)', // units-ok: binary STL header declares millimetres
): Uint8Array {
  const triCount = Math.floor(indices.length / 3)
  const buf = new ArrayBuffer(84 + triCount * 50)
  const out = new Uint8Array(buf)
  const view = new DataView(buf)

  // 寫入 80-byte ASCII 標頭（不得以 "solid " 開頭，避免部分解析器誤判為 ASCII STL）
  const safeHeader = headerText.startsWith('solid ') ? `STL ${headerText.slice(6)}` : headerText
  const enc = new TextEncoder().encode(safeHeader)
  out.set(enc.subarray(0, 80), 0)

  view.setUint32(80, triCount, true)

  let offset = 84
  for (let t = 0; t < triCount; t++) {
    const ia = indices[t * 3] * 3
    const ib = indices[t * 3 + 1] * 3
    const ic = indices[t * 3 + 2] * 3

    const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2]
    const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2]
    const cx = positions[ic], cy = positions[ic + 1], cz = positions[ic + 2]

    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const nLen = Math.hypot(nx, ny, nz)
    if (nLen > 1e-12) {
      nx /= nLen
      ny /= nLen
      nz /= nLen
    } else {
      nx = 0; ny = 0; nz = 0
    }

    view.setFloat32(offset, nx, true); offset += 4
    view.setFloat32(offset, ny, true); offset += 4
    view.setFloat32(offset, nz, true); offset += 4

    view.setFloat32(offset, ax, true); offset += 4
    view.setFloat32(offset, ay, true); offset += 4
    view.setFloat32(offset, az, true); offset += 4

    view.setFloat32(offset, bx, true); offset += 4
    view.setFloat32(offset, by, true); offset += 4
    view.setFloat32(offset, bz, true); offset += 4

    view.setFloat32(offset, cx, true); offset += 4
    view.setFloat32(offset, cy, true); offset += 4
    view.setFloat32(offset, cz, true); offset += 4

    view.setUint16(offset, 0, true); offset += 2
  }

  return out
}

/** 2D PCA 長寬比防呆門檻：僅當長寬比大於此值時才旋轉對齊至 PCA 主軸 */
const PCA_ASPECT_RATIO_THRESHOLD = 1.3

/**
 * 以平均法向量 N 建立右手正交局部基底 (U, V)，並附帶長寬比防呆之 2D PCA 主軸自動對齊：
 * - 先建立世界座標對齊的預設正交基底 (U0, V0)（滿足 U0 × V0 = N）。
 * - 將選區所有頂點投影至 (U0, V0) 平面，計算 2D 質心與 2×2 共變異數矩陣求得主軸 (e1, e2)。
 * - 僅當沿主軸的投影包圍盒長寬比 > 1.3（明顯呈長條狀）時，將 (U, V) 旋轉對齊至 (e1, e2)
 *   並確保右手定則（U × V 與 N 同向）；否則維持原本世界座標對齊的 (U0, V0)。
 */
function computePcaAlignedUVBasis(
  triCoords: Float64Array,
  validTriCount: number,
  ox: number,
  oy: number,
  oz: number,
  nx: number,
  ny: number,
  nz: number,
): {
  ux: number; uy: number; uz: number
  vx: number; vy: number; vz: number
} {
  // 預設世界座標對齊正交基底 (U0, V0)，保證 U0 × V0 = N
  const refX = Math.abs(nz) < 0.9 ? 0 : 1
  const refY = 0
  const refZ = Math.abs(nz) < 0.9 ? 1 : 0
  let u0x = refY * nz - refZ * ny
  let u0y = refZ * nx - refX * nz
  let u0z = refX * ny - refY * nx
  const u0Len = Math.hypot(u0x, u0y, u0z)
  u0x /= u0Len; u0y /= u0Len; u0z /= u0Len

  const v0x = ny * u0z - nz * u0y
  const v0y = nz * u0x - nx * u0z
  const v0z = nx * u0y - ny * u0x

  const pointCount = validTriCount * 3
  if (pointCount < 3) {
    return { ux: u0x, uy: u0y, uz: u0z, vx: v0x, vy: v0y, vz: v0z }
  }

  // 將所有選區頂點投影至 (U0, V0) 平面並求 2D 質心
  const projU = new Float64Array(pointCount)
  const projV = new Float64Array(pointCount)
  let sumU = 0
  let sumV = 0

  for (let p = 0; p < pointCount; p++) {
    const base = p * 3
    const dx = triCoords[base] - ox
    const dy = triCoords[base + 1] - oy
    const dz = triCoords[base + 2] - oz
    const u = dx * u0x + dy * u0y + dz * u0z
    const v = dx * v0x + dy * v0y + dz * v0z
    projU[p] = u
    projV[p] = v
    sumU += u
    sumV += v
  }

  const meanU = sumU / pointCount
  const meanV = sumV / pointCount

  // 計算 2×2 共變異數矩陣
  let cxx = 0
  let cxy = 0
  let cyy = 0
  for (let p = 0; p < pointCount; p++) {
    const du = projU[p] - meanU
    const dv = projV[p] - meanV
    cxx += du * du
    cxy += du * dv
    cyy += dv * dv
  }
  cxx /= pointCount
  cxy /= pointCount
  cyy /= pointCount

  // 解析求解 2×2 對稱矩陣特徵向量：最大變異軸 e1 與次軸 e2（嚴格正交且 det = +1）
  const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy)
  let c = Math.cos(theta)
  let s = Math.sin(theta)
  const var1 = cxx * c * c + 2 * cxy * c * s + cyy * s * s
  const var2 = cxx * s * s - 2 * cxy * c * s + cyy * c * c
  if (var2 > var1) {
    const nextC = -s
    const nextS = c
    c = nextC
    s = nextS
  }

  // 計算選區沿 (e1, e2) 方向的投影包圍盒長寬 len1, len2
  let min1 = Infinity, max1 = -Infinity
  let min2 = Infinity, max2 = -Infinity
  for (let p = 0; p < pointCount; p++) {
    const u = projU[p]
    const v = projV[p]
    const p1 = u * c + v * s
    const p2 = -u * s + v * c
    if (p1 < min1) min1 = p1; if (p1 > max1) max1 = p1
    if (p2 < min2) min2 = p2; if (p2 > max2) max2 = p2
  }

  const len1 = max1 - min1
  const len2 = max2 - min2
  const aspectRatio = Math.max(len1, len2) / Math.max(Math.min(len1, len2), 1e-6)

  // 長寬比防呆：接近正方形或圓形（<= 1.3）時維持原本世界座標對齊的 (U0, V0)
  if (aspectRatio <= PCA_ASPECT_RATIO_THRESHOLD) {
    return { ux: u0x, uy: u0y, uz: u0z, vx: v0x, vy: v0y, vz: v0z }
  }

  // 旋轉對齊至 PCA 主軸 (e1, e2)
  let ux = c * u0x + s * v0x
  let uy = c * u0y + s * v0y
  let uz = c * u0z + s * v0z
  const uLen = Math.hypot(ux, uy, uz)
  if (uLen > 1e-12) {
    ux /= uLen; uy /= uLen; uz /= uLen
  } else {
    return { ux: u0x, uy: u0y, uz: u0z, vx: v0x, vy: v0y, vz: v0z }
  }

  let vx = -s * u0x + c * v0x
  let vy = -s * u0y + c * v0y
  let vz = -s * u0z + c * v0z
  const vLen = Math.hypot(vx, vy, vz)
  if (vLen > 1e-12) {
    vx /= vLen; vy /= vLen; vz /= vLen
  } else {
    return { ux: u0x, uy: u0y, uz: u0z, vx: v0x, vy: v0y, vz: v0z }
  }

  // 確保右手定則：(U × V) · N > 0
  const crossX = uy * vz - uz * vy
  const crossY = uz * vx - ux * vz
  const crossZ = ux * vy - uy * vx
  if (crossX * nx + crossY * ny + crossZ * nz < 0) {
    vx = -vx
    vy = -vy
    vz = -vz
  }

  return { ux, uy, uz, vx, vy, vz }
}

/**
 * 2.5D 規則網格高度場重採樣（Grid Resampling）：
 * 將筆刷選取的局部三角形子網格（已套用世界對齊矩陣）投影至以平均法向 avgN 為 Z 軸的正交局部座標系 (U, V, N)
 * （附帶長寬比 > 1.3 防呆之 2D PCA 主軸自動對齊），
 * 在向外延伸 2 mm 的 UV 包圍盒內建立均勻 M × N 規則控制點網格，對空白外緣以最近鄰平滑外推填補，
 * 經 2D 拉普拉斯平滑與裝配間隙外擴後轉回 3D 世界座標，供匯出標準 IGES Entity 128 NURBS 曲面。
 */
export function extractNurbsGridPatch(
  mesh: PatchSourceMesh,
  selectedTriangles: ReadonlySet<number> | ArrayLike<number>,
  worldMatrix: ArrayLike<number> | null,
  options: PatchNurbsGridOptions,
): PatchNurbsGridResult {
  const { positions, indices } = mesh
  const totalMeshTris = Math.floor(indices.length / 3)
  const selectedSet = new Set<number>()
  const faceList: number[] =
    selectedTriangles instanceof Set ? [...selectedTriangles] : Array.from(selectedTriangles)
  for (let i = 0; i < faceList.length; i++) {
    const fi = faceList[i]
    if (fi >= 0 && fi < totalMeshTris) selectedSet.add(fi)
  }

  if (selectedSet.size === 0) {
    throw new Error(t('wiz.patch.errNoSelection'))
  }

  const m = worldMatrix && worldMatrix.length >= 16 ? worldMatrix : null
  const flipWinding = m ? det3x3(m) < 0 : false

  // 步驟 1：擷取選區三角形並轉換至世界座標，計算面積加權平均法向量 avgN 與質心 origin
  const triCountRaw = selectedSet.size
  const triCoords = new Float64Array(triCountRaw * 9)
  let validTriCount = 0
  let sumNx = 0, sumNy = 0, sumNz = 0
  let sumCx = 0, sumCy = 0, sumCz = 0

  const transformPoint = (srcIdx: number): [number, number, number] => {
    const lx = positions[srcIdx * 3]
    const ly = positions[srcIdx * 3 + 1]
    const lz = positions[srcIdx * 3 + 2]
    if (!m) return [lx, ly, lz]
    return [
      m[0] * lx + m[4] * ly + m[8] * lz + m[12],
      m[1] * lx + m[5] * ly + m[9] * lz + m[13],
      m[2] * lx + m[6] * ly + m[10] * lz + m[14],
    ]
  }

  for (const fi of selectedSet) {
    const ia = indices[fi * 3]
    const ib = indices[fi * 3 + (flipWinding ? 2 : 1)]
    const ic = indices[fi * 3 + (flipWinding ? 1 : 2)]
    const [ax, ay, az] = transformPoint(ia)
    const [bx, by, bz] = transformPoint(ib)
    const [cx, cy, cz] = transformPoint(ic)

    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    if (nx * nx + ny * ny + nz * nz < 1e-12) continue

    const base = validTriCount * 9
    triCoords[base] = ax; triCoords[base + 1] = ay; triCoords[base + 2] = az
    triCoords[base + 3] = bx; triCoords[base + 4] = by; triCoords[base + 5] = bz
    triCoords[base + 6] = cx; triCoords[base + 7] = cy; triCoords[base + 8] = cz
    validTriCount++

    sumNx += nx; sumNy += ny; sumNz += nz
    sumCx += (ax + bx + cx) / 3
    sumCy += (ay + by + cy) / 3
    sumCz += (az + bz + cz) / 3
  }

  if (validTriCount === 0) {
    throw new Error(t('wiz.patch.errNoValidTris'))
  }

  const nLen = Math.hypot(sumNx, sumNy, sumNz)
  const nx = nLen > 1e-12 ? sumNx / nLen : 0
  const ny = nLen > 1e-12 ? sumNy / nLen : 0
  const nz = nLen > 1e-12 ? sumNz / nLen : 1

  const ox = sumCx / validTriCount
  const oy = sumCy / validTriCount
  const oz = sumCz / validTriCount

  // 步驟 2：以 avgN 為局部 Z 軸建立右手正交座標系 (U, V, N)（附長寬比防呆之 2D PCA 主軸對齊）
  const { ux, uy, uz, vx, vy, vz } = computePcaAlignedUVBasis(
    triCoords,
    validTriCount,
    ox,
    oy,
    oz,
    nx,
    ny,
    nz,
  )

  // 步驟 3：將所有選區三角形投影至 (u, v, h) 並計算 UV 包圍盒
  const triUVH = new Float64Array(validTriCount * 9)
  let uMin = Infinity, uMax = -Infinity
  let vMin = Infinity, vMax = -Infinity

  for (let t = 0; t < validTriCount; t++) {
    const base = t * 9
    for (let k = 0; k < 3; k++) {
      const dx = triCoords[base + k * 3] - ox
      const dy = triCoords[base + k * 3 + 1] - oy
      const dz = triCoords[base + k * 3 + 2] - oz
      const u = dx * ux + dy * uy + dz * uz
      const v = dx * vx + dy * vy + dz * vz
      const h = dx * nx + dy * ny + dz * nz
      triUVH[base + k * 3] = u
      triUVH[base + k * 3 + 1] = v
      triUVH[base + k * 3 + 2] = h
      if (u < uMin) uMin = u; if (u > uMax) uMax = u
      if (v < vMin) vMin = v; if (v > vMax) vMax = v
    }
  }

  // 向外延伸 UV 包圍盒（預設 2.0 mm），確保 NURBS 曲面略大於選區以便切穿 CAD 實體
  const margin = Number.isFinite(options.uvMarginMm) ? Math.max(0, options.uvMarginMm!) : 2.0
  uMin -= margin
  uMax += margin
  vMin -= margin
  vMax += margin

  const uSpan = Math.max(uMax - uMin, 1e-3)
  const vSpan = Math.max(vMax - vMin, 1e-3)

  // 步驟 4：建立均勻規則採樣網格（M × N，預設 48 × 48，至少 4 × 4 以支援雙三次 NURBS 插值反算）
  const res = Math.max(4, Math.min(128, Math.round(options.gridResolution || 48)))
  const nu = res
  const nv = res
  const totalCells = nu * nv
  const du = uSpan / (nu - 1)
  const dv = vSpan / (nv - 1)

  const heightGrid = new Float64Array(totalCells).fill(-Infinity)
  const validGrid = new Uint8Array(totalCells)

  // 步驟 5：對每個選區三角形在其 UV 格點範圍內求取最高高度 h（沿 N 軸投影）
  for (let t = 0; t < validTriCount; t++) {
    const base = t * 9
    const u0 = triUVH[base], v0 = triUVH[base + 1], h0 = triUVH[base + 2]
    const u1 = triUVH[base + 3], v1 = triUVH[base + 4], h1 = triUVH[base + 5]
    const u2 = triUVH[base + 6], v2 = triUVH[base + 7], h2 = triUVH[base + 8]

    const denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2)
    if (Math.abs(denom) < 1e-12) continue
    const invDenom = 1 / denom

    const tUMin = Math.min(u0, u1, u2)
    const tUMax = Math.max(u0, u1, u2)
    const tVMin = Math.min(v0, v1, v2)
    const tVMax = Math.max(v0, v1, v2)

    const iMin = Math.max(0, Math.floor((tUMin - uMin) / du))
    const iMax = Math.min(nu - 1, Math.ceil((tUMax - uMin) / du))
    const jMin = Math.max(0, Math.floor((tVMin - vMin) / dv))
    const jMax = Math.min(nv - 1, Math.ceil((tVMax - vMin) / dv))

    for (let j = jMin; j <= jMax; j++) {
      const vg = vMin + j * dv
      for (let i = iMin; i <= iMax; i++) {
        const ug = uMin + i * du
        const w0 = ((v1 - v2) * (ug - u2) + (u2 - u1) * (vg - v2)) * invDenom
        if (w0 < -1e-6) continue
        const w1 = ((v2 - v0) * (ug - u2) + (u0 - u2) * (vg - v2)) * invDenom
        if (w1 < -1e-6) continue
        const w2 = 1 - w0 - w1
        if (w2 < -1e-6) continue

        const h = w0 * h0 + w1 * h1 + w2 * h2
        const idx = j * nu + i
        if (!validGrid[idx] || h > heightGrid[idx]) {
          heightGrid[idx] = h
          validGrid[idx] = 1
        }
      }
    }
  }

  // 收集所有有效格點並記錄原始高度上下界（供 B-Spline 控制點防過衝夾限使用）
  const validIndices: number[] = []
  let origMinH = Infinity
  let origMaxH = -Infinity
  for (let idx = 0; idx < totalCells; idx++) {
    if (validGrid[idx]) {
      validIndices.push(idx)
      const hVal = heightGrid[idx]
      if (hVal < origMinH) origMinH = hVal
      if (hVal > origMaxH) origMaxH = hVal
    }
  }

  if (validIndices.length === 0) {
    // 極端防呆：若選區極小落在格點間隙，以選區頂點平均高度填入全網格
    let sumH = 0
    for (let t = 0; t < validTriCount; t++) {
      const base = t * 9
      sumH += (triUVH[base + 2] + triUVH[base + 5] + triUVH[base + 8]) / 3
    }
    const avgH = sumH / validTriCount
    heightGrid.fill(avgH)
    origMinH = avgH
    origMaxH = avgH
  } else {
    // 步驟 6：對未命中的空白格點以 O(nu * nv) 雙向 Chamfer 距離場快速尋找最近有效點並填補
    const nearI = new Int32Array(totalCells).fill(-1)
    const nearJ = new Int32Array(totalCells).fill(-1)
    const bestDist = new Float64Array(totalCells).fill(Infinity)

    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const idx = j * nu + i
        if (validGrid[idx]) {
          nearI[idx] = i
          nearJ[idx] = j
          bestDist[idx] = 0
        }
      }
    }

    const tryRelax = (idx: number, i: number, j: number, nbIdx: number) => {
      const si = nearI[nbIdx]
      if (si < 0) return
      const sj = nearJ[nbIdx]
      const di = (i - si) * du
      const dj = (j - sj) * dv
      const dSq = di * di + dj * dj
      if (dSq < bestDist[idx]) {
        bestDist[idx] = dSq
        nearI[idx] = si
        nearJ[idx] = sj
      }
    }

    // 正向掃描（左上 → 右下）
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const idx = j * nu + i
        if (validGrid[idx]) continue
        if (i > 0) tryRelax(idx, i, j, idx - 1)
        if (j > 0) tryRelax(idx, i, j, idx - nu)
        if (i > 0 && j > 0) tryRelax(idx, i, j, idx - nu - 1)
        if (i < nu - 1 && j > 0) tryRelax(idx, i, j, idx - nu + 1)
      }
    }
    // 反向掃描（右下 → 左上）
    for (let j = nv - 1; j >= 0; j--) {
      for (let i = nu - 1; i >= 0; i--) {
        const idx = j * nu + i
        if (validGrid[idx]) continue
        if (i < nu - 1) tryRelax(idx, i, j, idx + 1)
        if (j < nv - 1) tryRelax(idx, i, j, idx + nu)
        if (i < nu - 1 && j < nv - 1) tryRelax(idx, i, j, idx + nu + 1)
        if (i > 0 && j < nv - 1) tryRelax(idx, i, j, idx + nu - 1)
      }
    }

    for (let idx = 0; idx < totalCells; idx++) {
      if (validGrid[idx]) continue
      const si = nearI[idx]
      const sj = nearJ[idx]
      if (si >= 0 && sj >= 0) {
        heightGrid[idx] = heightGrid[sj * nu + si]
      }
    }

    // 對未命中的空白格點執行 4 次純平滑擴散（固定有效格點不動），平順銜接陡坡與空洞邊緣
    const extTmp = new Float64Array(totalCells)
    for (let pass = 0; pass < 4; pass++) {
      extTmp.set(heightGrid)
      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          const idx = j * nu + i
          if (validGrid[idx]) continue
          let sum = 0
          let cnt = 0
          if (i > 0) { sum += heightGrid[idx - 1]; cnt++ }
          if (i < nu - 1) { sum += heightGrid[idx + 1]; cnt++ }
          if (j > 0) { sum += heightGrid[idx - nu]; cnt++ }
          if (j < nv - 1) { sum += heightGrid[idx + nu]; cnt++ }
          if (cnt > 0) extTmp[idx] = sum / cnt
        }
      }
      heightGrid.set(extTmp)
    }
  }

  // 步驟 7：對整張高度場執行指定次數的 2D 拉普拉斯平滑
  const smoothIters = Math.max(0, Math.min(5, Math.round(options.smoothIterations)))
  if (smoothIters > 0) {
    const tmp = new Float64Array(totalCells)
    for (let it = 0; it < smoothIters; it++) {
      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          const idx = j * nu + i
          let sum = 0
          let cnt = 0
          if (i > 0) { sum += heightGrid[idx - 1]; cnt++ }
          if (i < nu - 1) { sum += heightGrid[idx + 1]; cnt++ }
          if (j > 0) { sum += heightGrid[idx - nu]; cnt++ }
          if (j < nv - 1) { sum += heightGrid[idx + nu]; cnt++ }
          tmp[idx] = cnt > 0 ? heightGrid[idx] * 0.5 + (sum / cnt) * 0.5 : heightGrid[idx]
        }
      }
      heightGrid.set(tmp)
    }
  }

  // 步驟 8：加上裝配間隙外擴（Clearance），並轉回 3D 世界座標 (x, y, z)
  const clearance = Number.isFinite(options.clearanceMm) ? options.clearanceMm : 0.2
  const points = new Float64Array(totalCells * 3)
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity

  for (let j = 0; j < nv; j++) {
    const vg = vMin + j * dv
    for (let i = 0; i < nu; i++) {
      const ug = uMin + i * du
      const idx = j * nu + i
      const h = heightGrid[idx] + clearance
      const wx = ox + ug * ux + vg * vx + h * nx
      const wy = oy + ug * uy + vg * vy + h * ny
      const wz = oz + ug * uz + vg * vz + h * nz

      const pBase = idx * 3
      points[pBase] = wx
      points[pBase + 1] = wy
      points[pBase + 2] = wz

      if (wx < minX) minX = wx; if (wx > maxX) maxX = wx
      if (wy < minY) minY = wy; if (wy > maxY) maxY = wy
      if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz
    }
  }

  return {
    nu,
    nv,
    points,
    validCells: validIndices.length,
    totalCells,
    frame: {
      origin: [ox, oy, oz],
      normal: [nx, ny, nz],
      minHeight: origMinH + clearance,
      maxHeight: origMaxH + clearance,
    },
    bounds: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    },
  }
}

/** 法線與平均法線夾角大於 70° 之餘弦門檻（cos 70° ≈ 0.34202） */
const STEEP_NORMAL_COS_THRESHOLD = Math.cos((70 * Math.PI) / 180)

/**
 * 輕量評估目前筆刷選區是否適合單張 NURBS 曲面擬合（純前端唯讀運算）：
 * - 有效覆蓋率（緊密 UV 包圍盒 32×32 格網命中比例）低於 65%（如大型空洞、C 字型）
 * - 或陡峭折邊比例（面法線與平均法線夾角 > 70° 的面片超過 10%）
 * 觸發任一條件時 warn = true，供 UI 顯示提醒但不阻擋匯出。
 */
export function analyzePatchNurbsShape(
  mesh: PatchSourceMesh,
  selectedTriangles: ReadonlySet<number>,
  worldMatrix: ArrayLike<number> | null,
): PatchNurbsDiagnostics | null {
  if (selectedTriangles.size === 0) return null

  const { positions, indices } = mesh
  const totalMeshTris = Math.floor(indices.length / 3)
  const m = worldMatrix && worldMatrix.length >= 16 ? worldMatrix : null
  const flipWinding = m ? det3x3(m) < 0 : false

  const triCoords = new Float64Array(selectedTriangles.size * 9)
  const triUnitNormals = new Float64Array(selectedTriangles.size * 3)
  let validTriCount = 0
  let sumNx = 0, sumNy = 0, sumNz = 0
  let sumCx = 0, sumCy = 0, sumCz = 0

  const transformPoint = (srcIdx: number): [number, number, number] => {
    const lx = positions[srcIdx * 3]
    const ly = positions[srcIdx * 3 + 1]
    const lz = positions[srcIdx * 3 + 2]
    if (!m) return [lx, ly, lz]
    return [
      m[0] * lx + m[4] * ly + m[8] * lz + m[12],
      m[1] * lx + m[5] * ly + m[9] * lz + m[13],
      m[2] * lx + m[6] * ly + m[10] * lz + m[14],
    ]
  }

  for (const fi of selectedTriangles) {
    if (fi < 0 || fi >= totalMeshTris) continue
    const ia = indices[fi * 3]
    const ib = indices[fi * 3 + (flipWinding ? 2 : 1)]
    const ic = indices[fi * 3 + (flipWinding ? 1 : 2)]
    const [ax, ay, az] = transformPoint(ia)
    const [bx, by, bz] = transformPoint(ib)
    const [cx, cy, cz] = transformPoint(ic)

    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const nLen = Math.hypot(nx, ny, nz)
    if (nLen < 1e-6) continue

    const base = validTriCount * 9
    triCoords[base] = ax; triCoords[base + 1] = ay; triCoords[base + 2] = az
    triCoords[base + 3] = bx; triCoords[base + 4] = by; triCoords[base + 5] = bz
    triCoords[base + 6] = cx; triCoords[base + 7] = cy; triCoords[base + 8] = cz

    const nBase = validTriCount * 3
    triUnitNormals[nBase] = nx / nLen
    triUnitNormals[nBase + 1] = ny / nLen
    triUnitNormals[nBase + 2] = nz / nLen

    validTriCount++
    sumNx += nx; sumNy += ny; sumNz += nz
    sumCx += (ax + bx + cx) / 3
    sumCy += (ay + by + cy) / 3
    sumCz += (az + bz + cz) / 3
  }

  if (validTriCount === 0) return null

  const avgNLen = Math.hypot(sumNx, sumNy, sumNz)
  const avgNx = avgNLen > 1e-12 ? sumNx / avgNLen : 0
  const avgNy = avgNLen > 1e-12 ? sumNy / avgNLen : 0
  const avgNz = avgNLen > 1e-12 ? sumNz / avgNLen : 1

  // 1. 計算陡峭折邊比例（法線與平均法線夾角 > 70°）
  let steepCount = 0
  for (let t = 0; t < validTriCount; t++) {
    const nBase = t * 3
    const dot =
      triUnitNormals[nBase] * avgNx +
      triUnitNormals[nBase + 1] * avgNy +
      triUnitNormals[nBase + 2] * avgNz
    if (dot < STEEP_NORMAL_COS_THRESHOLD) {
      steepCount++
    }
  }
  const steepFaceRatio = steepCount / validTriCount

  // 2. 建立局部正交座標系 (U, V, N)（同步採用防呆 2D PCA 主軸對齊）並於緊密 UV 包圍盒上以 32×32 格網估算有效覆蓋率
  const ox = sumCx / validTriCount
  const oy = sumCy / validTriCount
  const oz = sumCz / validTriCount

  const { ux, uy, uz, vx, vy, vz } = computePcaAlignedUVBasis(
    triCoords,
    validTriCount,
    ox,
    oy,
    oz,
    avgNx,
    avgNy,
    avgNz,
  )

  const triUV = new Float64Array(validTriCount * 6)
  let uMin = Infinity, uMax = -Infinity
  let vMin = Infinity, vMax = -Infinity

  for (let t = 0; t < validTriCount; t++) {
    const base = t * 9
    const uvBase = t * 6
    for (let k = 0; k < 3; k++) {
      const dx = triCoords[base + k * 3] - ox
      const dy = triCoords[base + k * 3 + 1] - oy
      const dz = triCoords[base + k * 3 + 2] - oz
      const u = dx * ux + dy * uy + dz * uz
      const v = dx * vx + dy * vy + dz * vz
      triUV[uvBase + k * 2] = u
      triUV[uvBase + k * 2 + 1] = v
      if (u < uMin) uMin = u; if (u > uMax) uMax = u
      if (v < vMin) vMin = v; if (v > vMax) vMax = v
    }
  }

  const uSpan = uMax - uMin
  const vSpan = vMax - vMin
  if (uSpan < 1e-6 || vSpan < 1e-6) {
    return {
      coverageRatio: 1,
      steepFaceRatio,
      warn: steepFaceRatio > 0.1,
    }
  }

  const gridRes = 32
  const du = uSpan / (gridRes - 1)
  const dv = vSpan / (gridRes - 1)
  const hitGrid = new Uint8Array(gridRes * gridRes)

  for (let t = 0; t < validTriCount; t++) {
    const uvBase = t * 6
    const u0 = triUV[uvBase], v0 = triUV[uvBase + 1]
    const u1 = triUV[uvBase + 2], v1 = triUV[uvBase + 3]
    const u2 = triUV[uvBase + 4], v2 = triUV[uvBase + 5]

    const denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2)
    if (Math.abs(denom) < 1e-12) continue
    const invDenom = 1 / denom

    const iMin = Math.max(0, Math.floor((Math.min(u0, u1, u2) - uMin) / du))
    const iMax = Math.min(gridRes - 1, Math.ceil((Math.max(u0, u1, u2) - uMin) / du))
    const jMin = Math.max(0, Math.floor((Math.min(v0, v1, v2) - vMin) / dv))
    const jMax = Math.min(gridRes - 1, Math.ceil((Math.max(v0, v1, v2) - vMin) / dv))

    for (let j = jMin; j <= jMax; j++) {
      const vg = vMin + j * dv
      for (let i = iMin; i <= iMax; i++) {
        const idx = j * gridRes + i
        if (hitGrid[idx]) continue
        const ug = uMin + i * du
        const w0 = ((v1 - v2) * (ug - u2) + (u2 - u1) * (vg - v2)) * invDenom
        if (w0 < -1e-6) continue
        const w1 = ((v2 - v0) * (ug - u2) + (u0 - u2) * (vg - v2)) * invDenom
        if (w1 < -1e-6) continue
        if (1 - w0 - w1 < -1e-6) continue
        hitGrid[idx] = 1
      }
    }
  }

  let hitCount = 0
  for (let i = 0; i < hitGrid.length; i++) {
    if (hitGrid[i]) hitCount++
  }
  const coverageRatio = hitCount / hitGrid.length

  return {
    coverageRatio,
    steepFaceRatio,
    warn: coverageRatio < 0.65 || steepFaceRatio > 0.1,
  }
}
