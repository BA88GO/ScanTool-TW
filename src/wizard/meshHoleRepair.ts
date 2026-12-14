// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 1「智慧網格修補模組」純前端幾何演算法（獨立於 src/core/ 與任何 Worker）
// 流程：
// 1. 頂點空間焊接（0.001 mm）與退化／重複面過濾，建立邊—三角形鄰接表
// 2. 開放邊界追蹤（Boundary Loops）與包圍盒直徑量測
// 3. 模式 A：自動啃邊（0～4 圈移除毛邊）＋ 孤立碎塊／非流形蝴蝶結頂點（Pinch Vertex）清理
//    模式 B：筆刷抹除指定面片 ＋ 非流形懸掛邊與蝴蝶結頂點清理
// 4. 強健 3D 鋪面補洞（3D 最小夾角／最短對角線／最小面積 Advancing Front
//    ＋ 原始有向邊界錨定之 BFS 一致繞序修正 ＋ 選用細分與純內插拉普拉斯平滑）

import { t } from '../i18n'

export interface RepairSourceMesh {
  /** 唯讀掃描網格頂點陣列（模型局部座標） */
  positions: Float32Array
  /** 唯讀掃描網格三角形索引陣列（每 3 個一組） */
  indices: Uint32Array
}

export interface HoleLoopInfo {
  id: number
  /** 沿原網格邊界半邊順序排列的焊接頂點索引 */
  vertices: number[]
  /** 原網格開放邊界的原始有向邊清單 (a -> b)，補洞時緊貼原邊界的新三角形必須強制採相反方向 (b -> a) */
  directedEdges: [number, number][]
  /** 供 3D 線框覆蓋層繪製的邊線段頂點座標（模型局部座標或世界座標，每條邊 6 floats） */
  segmentPositions: Float32Array
  /** 破洞邊界包圍盒對角線直徑（mm） */
  diameterMm: number
  /** 邊界邊數 */
  edgeCount: number
  /** 破洞邊界質心 */
  center: [number, number, number]
}

export interface HoleScanResult {
  loops: HoleLoopInfo[]
  totalBoundaryEdges: number
  vertexCount: number
  triangleCount: number
}

export interface AutoRepairOptions {
  /** 啃邊圈數（0 ～ 4，預設 1） */
  erodeRings: number
  /** 最大補洞尺寸（mm，預設 60；大於此寬度的底部開放口不自動封死） */
  maxHoleDiameterMm: number
  /** 是否開啟曲面平滑過渡（細分 ＋ 內部頂點傘狀平滑） */
  smoothFill: boolean
}

export interface BrushRepairOptions {
  /** 是否開啟曲面平滑過渡 */
  smoothFill: boolean
}

export interface RepairMeshResult {
  /** 修補後世界座標頂點陣列（mm） */
  positions: Float32Array
  /** 修補後三角形索引陣列（外法線 CCW） */
  indices: Uint32Array
  /** 修補後總三角形數 */
  triangleCount: number
  /** 成功修補的破洞迴路數 */
  filledLoops: number
  /** 因超過最大補洞尺寸而保留開放的迴路數 */
  skippedLargeLoops: number
  /** 移除的三角形數（含啃邊／筆刷與碎塊清理） */
  removedTriangles: number
  /** 補洞新增的三角形數 */
  addedTriangles: number
  /** 修補後仍留存的開放邊界迴路數 */
  remainingLoops: number
}

/** 空間頂點焊接容許誤差：0.001 mm */
const WELD_INV = 1_000
const WELD_TOL_SQ = 1e-6
/** 單一破洞細分後最大三角形上限，避免極端情況記憶體暴漲 */
const MAX_PATCH_TRIS_PER_HOLE = 2_400
/** 傘狀平滑迭代次數 */
const UMBRELLA_FAIRING_ITERS = 7
/** 傘狀平滑阻尼係數（保持穩定不膨脹） */
const UMBRELLA_LAMBDA = 0.55

export interface WeldedMesh {
  /** 可動態擴充的焊接頂點座標（3 floats / vertex） */
  vx: number[]
  vy: number[]
  vz: number[]
  /** 焊接後三角形頂點索引（3 ints / tri） */
  ta: number[]
  tb: number[]
  tc: number[]
  /** 三角形存活標記（1 = 有效, 0 = 已刪除） */
  alive: Uint8Array
  /** 原網格面索引 -> 焊接後三角形索引（退化或重複面為 -1） */
  origToWelded: Int32Array
}

function nextPow2(n: number): number {
  let p = 1
  while (p < n) p <<= 1
  return p
}

function cellHash(cx: number, cy: number, cz: number): number {
  return (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) >>> 0
}

function det3x3(m: ArrayLike<number>): number {
  const a = m[0], b = m[4], c = m[8]
  const d = m[1], e = m[5], f = m[9]
  const g = m[2], h = m[6], i = m[10]
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
}

function undirKey(u: number, v: number, stride: number): number {
  return u < v ? u * stride + v : v * stride + u
}

/**
 * 步驟 1：空間頂點焊接（< 0.001 mm）＋ 退化／重複三角形過濾。
 * 若提供 4×4 column-major worldMatrix，則直接轉換至世界座標。
 */
export function weldSourceMesh(
  source: RepairSourceMesh,
  worldMatrix?: ArrayLike<number> | null,
): WeldedMesh {
  const srcPos = source.positions
  const srcIdx = source.indices
  const rawVertCount = Math.floor(srcPos.length / 3)
  const rawTriCount = Math.floor(srcIdx.length / 3)

  const flipWinding = worldMatrix ? det3x3(worldMatrix) < 0 : false
  const m0 = worldMatrix ? worldMatrix[0] : 1
  const m1 = worldMatrix ? worldMatrix[1] : 0
  const m2 = worldMatrix ? worldMatrix[2] : 0
  const m4 = worldMatrix ? worldMatrix[4] : 0
  const m5 = worldMatrix ? worldMatrix[5] : 1
  const m6 = worldMatrix ? worldMatrix[6] : 0
  const m8 = worldMatrix ? worldMatrix[8] : 0
  const m9 = worldMatrix ? worldMatrix[9] : 0
  const m10 = worldMatrix ? worldMatrix[10] : 1
  const m12 = worldMatrix ? worldMatrix[12] : 0
  const m13 = worldMatrix ? worldMatrix[13] : 0
  const m14 = worldMatrix ? worldMatrix[14] : 0

  const tableSize = nextPow2(Math.max(1024, Math.min(rawVertCount * 2, 1 << 21)))
  const tableMask = tableSize - 1
  const buckets = new Int32Array(tableSize)
  buckets.fill(-1)
  const nextNode = new Int32Array(Math.max(1, rawVertCount))
  const rawToWelded = new Int32Array(rawVertCount)

  const vx: number[] = []
  const vy: number[] = []
  const vz: number[] = []

  for (let i = 0; i < rawVertCount; i++) {
    const lx = srcPos[i * 3]
    const ly = srcPos[i * 3 + 1]
    const lz = srcPos[i * 3 + 2]
    const x = worldMatrix ? m0 * lx + m4 * ly + m8 * lz + m12 : lx
    const y = worldMatrix ? m1 * lx + m5 * ly + m9 * lz + m13 : ly
    const z = worldMatrix ? m2 * lx + m6 * ly + m10 * lz + m14 : lz

    const cx = Math.floor(x * WELD_INV)
    const cy = Math.floor(y * WELD_INV)
    const cz = Math.floor(z * WELD_INV)

    let found = -1
    search: for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          let w = buckets[cellHash(cx + dx, cy + dy, cz + dz) & tableMask]
          while (w !== -1) {
            const ex = vx[w] - x
            const ey = vy[w] - y
            const ez = vz[w] - z
            if (ex * ex + ey * ey + ez * ez < WELD_TOL_SQ) {
              found = w
              break search
            }
            w = nextNode[w]
          }
        }
      }
    }

    if (found !== -1) {
      rawToWelded[i] = found
    } else {
      const w = vx.length
      vx.push(x)
      vy.push(y)
      vz.push(z)
      const h = cellHash(cx, cy, cz) & tableMask
      nextNode[w] = buckets[h]
      buckets[h] = w
      rawToWelded[i] = w
    }
  }

  const ta: number[] = []
  const tb: number[] = []
  const tc: number[] = []
  const origToWelded = new Int32Array(rawTriCount)
  origToWelded.fill(-1)

  const seenTri = new Set<string>()

  for (let t = 0; t < rawTriCount; t++) {
    const a = rawToWelded[srcIdx[t * 3]]
    let b = rawToWelded[srcIdx[t * 3 + 1]]
    let c = rawToWelded[srcIdx[t * 3 + 2]]
    if (flipWinding) {
      const tmp = b
      b = c
      c = tmp
    }
    if (a === b || b === c || c === a) continue

    // 過濾極端退化零面積三角形
    const ux = vx[b] - vx[a], uy = vy[b] - vy[a], uz = vz[b] - vz[a]
    const wx = vx[c] - vx[a], wy = vy[c] - vy[a], wz = vz[c] - vz[a]
    const nx = uy * wz - uz * wy
    const ny = uz * wx - ux * wz
    const nz = ux * wy - uy * wx
    if (nx * nx + ny * ny + nz * nz <= 1e-18) continue

    // 去重（不計順序的重複面）
    let s0 = a, s1 = b, s2 = c
    if (s0 > s1) { const tmp = s0; s0 = s1; s1 = tmp }
    if (s1 > s2) { const tmp = s1; s1 = s2; s2 = tmp }
    if (s0 > s1) { const tmp = s0; s0 = s1; s1 = tmp }
    const triKey = `${s0},${s1},${s2}`
    if (seenTri.has(triKey)) continue
    seenTri.add(triKey)

    const wi = ta.length
    ta.push(a)
    tb.push(b)
    tc.push(c)
    origToWelded[t] = wi
  }

  const alive = new Uint8Array(ta.length)
  alive.fill(1)
  return { vx, vy, vz, ta, tb, tc, alive, origToWelded }
}

/** 建立所有存活三角形的無向邊使用次數與邊界半邊清單 */
interface BoundaryEdgeData {
  /** 無向邊 -> 存活三角形計數 */
  edgeCounts: Map<number, number>
  /** 開放邊界半邊起點 -> 出邊目標頂點清單 */
  outMap: Map<number, number[]>
  /** 開放邊界半邊總數 */
  totalBoundaryEdges: number
}

function collectBoundaryEdges(mesh: WeldedMesh): BoundaryEdgeData {
  const { vx, ta, tb, tc, alive } = mesh
  const stride = vx.length + 1
  const edgeCounts = new Map<number, number>()
  const triCount = ta.length

  for (let t = 0; t < triCount; t++) {
    if (!alive[t]) continue
    const a = ta[t], b = tb[t], c = tc[t]
    const k1 = undirKey(a, b, stride)
    const k2 = undirKey(b, c, stride)
    const k3 = undirKey(c, a, stride)
    edgeCounts.set(k1, (edgeCounts.get(k1) ?? 0) + 1)
    edgeCounts.set(k2, (edgeCounts.get(k2) ?? 0) + 1)
    edgeCounts.set(k3, (edgeCounts.get(k3) ?? 0) + 1)
  }

  const outMap = new Map<number, number[]>()
  let totalBoundaryEdges = 0

  const addOut = (u: number, v: number) => {
    let list = outMap.get(u)
    if (!list) {
      list = [v]
      outMap.set(u, list)
    } else {
      list.push(v)
    }
    totalBoundaryEdges++
  }

  for (let t = 0; t < triCount; t++) {
    if (!alive[t]) continue
    const a = ta[t], b = tb[t], c = tc[t]
    if (edgeCounts.get(undirKey(a, b, stride)) === 1) addOut(a, b)
    if (edgeCounts.get(undirKey(b, c, stride)) === 1) addOut(b, c)
    if (edgeCounts.get(undirKey(c, a, stride)) === 1) addOut(c, a)
  }

  return { edgeCounts, outMap, totalBoundaryEdges }
}

/** 將開放邊界半邊串接為封閉迴路並計算各迴路包圍盒直徑與線框座標 */
export function traceBoundaryLoops(mesh: WeldedMesh): { loops: HoleLoopInfo[]; totalBoundaryEdges: number } {
  const { vx, vy, vz } = mesh
  const { outMap, totalBoundaryEdges } = collectBoundaryEdges(mesh)

  // 記錄已走訪之半邊（每條出邊以索引標記）
  const used = new Map<number, Uint8Array>()
  for (const [u, list] of outMap) {
    used.set(u, new Uint8Array(list.length))
  }

  const rawLoops: number[][] = []
  const openChains: number[][] = []

  const takeNext = (u: number, prev: number): number => {
    const list = outMap.get(u)
    const flags = used.get(u)
    if (!list || !flags) return -1

    let bestIdx = -1
    if (list.length === 1) {
      if (!flags[0]) bestIdx = 0
    } else {
      // 若遇蝴蝶結頂點（多條出邊），優先選擇與前一段夾角最連續（點積最大）的未走訪出邊
      let bestScore = -Infinity
      const px = prev >= 0 ? vx[u] - vx[prev] : 0
      const py = prev >= 0 ? vy[u] - vy[prev] : 0
      const pz = prev >= 0 ? vz[u] - vz[prev] : 0
      const pLen = Math.hypot(px, py, pz)

      for (let i = 0; i < list.length; i++) {
        if (flags[i]) continue
        const v = list[i]
        if (prev < 0 || pLen <= 1e-12) {
          bestIdx = i
          break
        }
        const dx = vx[v] - vx[u], dy = vy[v] - vy[u], dz = vz[v] - vz[u]
        const dLen = Math.hypot(dx, dy, dz)
        const score = dLen > 1e-12 ? (px * dx + py * dy + pz * dz) / (pLen * dLen) : -1
        if (score > bestScore) {
          bestScore = score
          bestIdx = i
        }
      }
    }

    if (bestIdx === -1) return -1
    flags[bestIdx] = 1
    return list[bestIdx]
  }

  for (const [startU, list] of outMap) {
    const startFlags = used.get(startU)!
    for (let si = 0; si < list.length; si++) {
      if (startFlags[si]) continue
      startFlags[si] = 1
      const path: number[] = [startU]
      const indexInPath = new Map<number, number>()
      indexInPath.set(startU, 0)

      let prev = startU
      let curr = list[si]
      let guard = 0
      const maxSteps = totalBoundaryEdges + 4
      let closedAtStart = false

      while (curr !== -1 && guard++ < maxSteps) {
        const hitIdx = indexInPath.get(curr)
        if (hitIdx !== undefined) {
          const loop = path.slice(hitIdx)
          if (loop.length >= 3) {
            rawLoops.push(loop)
          }
          if (hitIdx === 0) {
            closedAtStart = true
            break
          }
          // 在蝴蝶結頂點（Pinch Vertex）剝離子迴路後，保留前綴並從該頂點的下一條未走訪出邊繼續追蹤
          for (let k = hitIdx + 1; k < path.length; k++) {
            indexInPath.delete(path[k])
          }
          path.length = hitIdx + 1
          prev = path[hitIdx - 1]
          curr = takeNext(curr, prev)
          continue
        }
        indexInPath.set(curr, path.length)
        path.push(curr)
        const nxt = takeNext(curr, prev)
        prev = curr
        curr = nxt
      }

      if (!closedAtStart && path.length >= 2) {
        openChains.push(path)
      }
    }
  }

  // 串接因起始點不同而被拆成多段的開放邊界鏈（tail === head）
  if (openChains.length > 0) {
    const headMap = new Map<number, number[]>()
    const aliveChain = new Uint8Array(openChains.length)
    aliveChain.fill(1)

    for (let i = 0; i < openChains.length; i++) {
      const h = openChains[i][0]
      let bucket = headMap.get(h)
      if (!bucket) {
        bucket = [i]
        headMap.set(h, bucket)
      } else {
        bucket.push(i)
      }
    }

    for (let i = 0; i < openChains.length; i++) {
      if (!aliveChain[i]) continue
      let chain = openChains[i]
      let merged = true
      while (merged) {
        merged = false
        const tail = chain[chain.length - 1]
        if (tail === chain[0] && chain.length >= 4) {
          rawLoops.push(chain.slice(0, chain.length - 1))
          aliveChain[i] = 0
          break
        }
        const candidates = headMap.get(tail)
        if (!candidates) break
        for (let ci = 0; ci < candidates.length; ci++) {
          const j = candidates[ci]
          if (j === i || !aliveChain[j]) continue
          const nextChain = openChains[j]
          for (let k = 1; k < nextChain.length; k++) {
            chain.push(nextChain[k])
          }
          aliveChain[j] = 0
          merged = true
          break
        }
      }
    }

    // 非流形毛邊容錯：開放鏈頭尾距離 < 總長度 15% 或 < 5 mm 時，仍視為有效破洞候選
    for (let i = 0; i < openChains.length; i++) {
      if (!aliveChain[i]) continue
      const chain = openChains[i]
      if (chain.length < 3) continue
      const first = chain[0]
      const last = chain[chain.length - 1]
      if (first === last) {
        if (chain.length >= 4) rawLoops.push(chain.slice(0, chain.length - 1))
        continue
      }
      let chainLen = 0
      for (let k = 0; k < chain.length - 1; k++) {
        const u = chain[k]
        const v = chain[k + 1]
        chainLen += Math.hypot(vx[v] - vx[u], vy[v] - vy[u], vz[v] - vz[u])
      }
      const gapDist = Math.hypot(vx[last] - vx[first], vy[last] - vy[first], vz[last] - vz[first])
      if (chainLen > 1e-12 && (gapDist < chainLen * 0.15 || gapDist < 5.0)) {
        rawLoops.push(chain)
      }
    }
  }

  const loops: HoleLoopInfo[] = rawLoops.map((verts, idx) => {
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    let sx = 0, sy = 0, sz = 0
    const n = verts.length
    const segs = new Float32Array(n * 6)
    const directedEdges: [number, number][] = new Array(n)

    for (let i = 0; i < n; i++) {
      const u = verts[i]
      const v = verts[(i + 1) % n]
      directedEdges[i] = [u, v]
      const x = vx[u], y = vy[u], z = vz[u]
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
      sx += x; sy += y; sz += z

      segs[i * 6] = x
      segs[i * 6 + 1] = y
      segs[i * 6 + 2] = z
      segs[i * 6 + 3] = vx[v]
      segs[i * 6 + 4] = vy[v]
      segs[i * 6 + 5] = vz[v]
    }

    const diameterMm = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ)
    return {
      id: idx + 1,
      vertices: verts,
      directedEdges,
      segmentPositions: segs,
      diameterMm,
      edgeCount: n,
      center: [sx / n, sy / n, sz / n],
    }
  })

  // 依直徑由小到大排序，方便 UI 檢視
  loops.sort((a, b) => a.diameterMm - b.diameterMm)
  for (let i = 0; i < loops.length; i++) loops[i].id = i + 1

  return { loops, totalBoundaryEdges }
}

/**
 * 公開 API：掃描目前場景網格的所有開放破洞邊界（用於 3D 橘紅色線框覆蓋層顯示）。
 * 注意：不套用 worldMatrix，輸出與 partGroup 局部座標一致，讓覆蓋層隨模型移動。
 */
export function scanOpenHoles(source: RepairSourceMesh): HoleScanResult {
  const welded = weldSourceMesh(source, null)
  const { loops, totalBoundaryEdges } = traceBoundaryLoops(welded)
  return {
    loops,
    totalBoundaryEdges,
    vertexCount: welded.vx.length,
    triangleCount: welded.ta.length,
  }
}

/**
 * 刪除面片後的流形與碎塊清理：
 * 1. 移除非流形邊（> 2 面共用）旁位於操作區的爛面
 * 2. 移除孤立懸掛尖刺面（3 邊開放，或 2 邊開放且鄰接操作區）
 * 3. 移除孤立小碎塊連通分量
 * 4. 移除非流形蝴蝶結頂點（Pinch Vertex，單一頂點連通多於 1 組扇形或 > 2 條邊界邊）
 */
export function cleanMeshAfterDeletion(
  mesh: WeldedMesh,
  touchedVerts: Uint8Array,
  protectedVerts: Uint8Array | null,
): void {
  const { vx, ta, tb, tc, alive } = mesh
  const vCount = vx.length
  const triCount = ta.length
  const stride = vCount + 1

  for (let pass = 0; pass < 6; pass++) {
    let removedInPass = 0

    // 建立無向邊 -> 存活三角形清單
    const edgeTris = new Map<number, number[]>()
    for (let t = 0; t < triCount; t++) {
      if (!alive[t]) continue
      const a = ta[t], b = tb[t], c = tc[t]
      const ks = [undirKey(a, b, stride), undirKey(b, c, stride), undirKey(c, a, stride)]
      for (let i = 0; i < 3; i++) {
        const k = ks[i]
        let list = edgeTris.get(k)
        if (!list) {
          list = [t]
          edgeTris.set(k, list)
        } else {
          list.push(t)
        }
      }
    }

    // 1. 移除懸掛面（3 條邊皆為開放邊，或 2 條邊開放且位於操作區）與非流形邊旁的局部爛面
    for (let t = 0; t < triCount; t++) {
      if (!alive[t]) continue
      const a = ta[t], b = tb[t], c = tc[t]
      if (protectedVerts && (protectedVerts[a] || protectedVerts[b] || protectedVerts[c])) continue
      const c1 = edgeTris.get(undirKey(a, b, stride))?.length ?? 0
      const c2 = edgeTris.get(undirKey(b, c, stride))?.length ?? 0
      const c3 = edgeTris.get(undirKey(c, a, stride))?.length ?? 0
      const bCount = (c1 === 1 ? 1 : 0) + (c2 === 1 ? 1 : 0) + (c3 === 1 ? 1 : 0)
      const nmCount = (c1 > 2 ? 1 : 0) + (c2 > 2 ? 1 : 0) + (c3 > 2 ? 1 : 0)
      const isTouched = touchedVerts[a] || touchedVerts[b] || touchedVerts[c]

      if (bCount === 3 || (isTouched && (bCount >= 2 || (nmCount >= 1 && bCount >= 1)))) {
        alive[t] = 0
        touchedVerts[a] = 1
        touchedVerts[b] = 1
        touchedVerts[c] = 1
        removedInPass++
      }
    }

    // 2. 移除孤立小碎塊（以邊連通分量篩選，保留最大元件與足夠大的元件）
    const compId = new Int32Array(triCount)
    compId.fill(-1)
    const compSizes: number[] = []
    const queue: number[] = []

    for (let t = 0; t < triCount; t++) {
      if (!alive[t] || compId[t] !== -1) continue
      const cid = compSizes.length
      let size = 0
      compId[t] = cid
      queue.length = 0
      queue.push(t)
      let head = 0
      while (head < queue.length) {
        const cur = queue[head++]
        size++
        const a = ta[cur], b = tb[cur], c = tc[cur]
        const ks = [undirKey(a, b, stride), undirKey(b, c, stride), undirKey(c, a, stride)]
        for (let i = 0; i < 3; i++) {
          const nbrs = edgeTris.get(ks[i])
          if (!nbrs) continue
          for (let j = 0; j < nbrs.length; j++) {
            const nt = nbrs[j]
            if (alive[nt] && compId[nt] === -1) {
              compId[nt] = cid
              queue.push(nt)
            }
          }
        }
      }
      compSizes.push(size)
    }

    if (compSizes.length > 1) {
      let maxComp = 0
      for (let i = 0; i < compSizes.length; i++) {
        if (compSizes[i] > maxComp) maxComp = compSizes[i]
      }
      const minKeep = Math.max(12, Math.floor(maxComp * 0.005))
      for (let t = 0; t < triCount; t++) {
        if (!alive[t]) continue
        if (compSizes[compId[t]] < minKeep) {
          alive[t] = 0
          touchedVerts[ta[t]] = 1
          touchedVerts[tb[t]] = 1
          touchedVerts[tc[t]] = 1
          removedInPass++
        }
      }
    }

    // 3. 偵測並清除蝴蝶結頂點（Pinch Vertex：邊界出邊數 > 1 或入邊數 > 1）
    const boundaryOutCount = new Int32Array(vCount)
    const boundaryTrisAtVert = new Map<number, number[]>()

    for (let t = 0; t < triCount; t++) {
      if (!alive[t]) continue
      const a = ta[t], b = tb[t], c = tc[t]
      const e1 = edgeTris.get(undirKey(a, b, stride))?.length === 1
      const e2 = edgeTris.get(undirKey(b, c, stride))?.length === 1
      const e3 = edgeTris.get(undirKey(c, a, stride))?.length === 1
      if (e1) boundaryOutCount[a]++
      if (e2) boundaryOutCount[b]++
      if (e3) boundaryOutCount[c]++
      if (e1 || e2 || e3) {
        for (const v of [a, b, c]) {
          let list = boundaryTrisAtVert.get(v)
          if (!list) {
            list = [t]
            boundaryTrisAtVert.set(v, list)
          } else {
            list.push(t)
          }
        }
      }
    }

    for (let v = 0; v < vCount; v++) {
      if (boundaryOutCount[v] <= 1) continue
      if (protectedVerts && protectedVerts[v]) continue
      if (!touchedVerts[v]) continue
      const tris = boundaryTrisAtVert.get(v)
      if (!tris) continue
      // 刪除該蝴蝶結頂點相連的邊界三角形，解除單點捏合
      for (let i = 0; i < tris.length; i++) {
        const t = tris[i]
        if (!alive[t]) continue
        alive[t] = 0
        touchedVerts[ta[t]] = 1
        touchedVerts[tb[t]] = 1
        touchedVerts[tc[t]] = 1
        removedInPass++
      }
    }

    if (removedInPass === 0) break
  }
}

/** 計算單一三角形正規化品質（0..1，正三角形為 1） */
function triQuality3D(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): { quality: number; area: number; nx: number; ny: number; nz: number } {
  const ux = bx - ax, uy = by - ay, uz = bz - az
  const vx = cx - ax, vy = cy - ay, vz = cz - az
  const wx = cx - bx, wy = cy - by, wz = cz - bz
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  const doubleArea = Math.hypot(nx, ny, nz)
  const area = 0.5 * doubleArea
  const sumSq = (ux * ux + uy * uy + uz * uz) + (vx * vx + vy * vy + vz * vz) + (wx * wx + wy * wy + wz * wz)
  const invLen = doubleArea > 1e-18 ? 1 / doubleArea : 0
  return {
    // 4 * sqrt(3) * area / sumSq = 2 * sqrt(3) * doubleArea / sumSq
    quality: sumSq > 1e-18 ? (2 * 1.7320508075688772 * doubleArea) / sumSq : 0,
    area,
    nx: nx * invLen,
    ny: ny * invLen,
    nz: nz * invLen,
  }
}

function edgePairKey(u: number, v: number): string {
  return u < v ? `${u},${v}` : `${v},${u}`
}

/** 3D 局部點在三角形內檢查（僅在點投影落於三角形內且垂直距離夠近時回傳 true，避免跨層誤擋） */
function pointNearTri3D(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  nx: number, ny: number, nz: number,
  planeTol: number,
): boolean {
  const dx = px - ax, dy = py - ay, dz = pz - az
  const planeDist = Math.abs(dx * nx + dy * ny + dz * nz)
  if (planeDist > planeTol) return false

  const v0x = cx - ax, v0y = cy - ay, v0z = cz - az
  const v1x = bx - ax, v1y = by - ay, v1z = bz - az
  const dot00 = v0x * v0x + v0y * v0y + v0z * v0z
  const dot01 = v0x * v1x + v0y * v1y + v0z * v1z
  const dot02 = v0x * dx + v0y * dy + v0z * dz
  const dot11 = v1x * v1x + v1y * v1y + v1z * v1z
  const dot12 = v1x * dx + v1y * dy + v1z * dz
  const denom = dot00 * dot11 - dot01 * dot01
  if (denom <= 1e-18) return false

  const inv = 1 / denom
  const u = (dot11 * dot02 - dot01 * dot12) * inv
  const v = (dot00 * dot12 - dot01 * dot02) * inv
  return u >= -1e-4 && v >= -1e-4 && u + v <= 1 + 1e-4
}

/** 計算破洞邊界各頂點局部法向、各原始邊界邊鄰接面法向，以及已存在於原網格中的邊界頂點間連線 */
function computeRimLocalNormals(
  mesh: WeldedMesh,
  loop: number[],
  origBoundaryMap: Map<string, [number, number]>,
): {
  avgN: [number, number, number]
  vertNormals: Map<number, [number, number, number]>
  edgeNormals: Map<string, [number, number, number]>
  existingRimEdges: Set<string>
} {
  const { vx, vy, vz, ta, tb, tc, alive } = mesh
  const loopSet = new Set<number>(loop)
  const vSumX = new Map<number, number>()
  const vSumY = new Map<number, number>()
  const vSumZ = new Map<number, number>()
  for (const v of loop) {
    vSumX.set(v, 0)
    vSumY.set(v, 0)
    vSumZ.set(v, 0)
  }

  const edgeNormals = new Map<string, [number, number, number]>()
  const existingRimEdges = new Set<string>(origBoundaryMap.keys())
  let avgNx = 0, avgNy = 0, avgNz = 0

  for (let t = 0; t < ta.length; t++) {
    if (!alive[t]) continue
    const a = ta[t], b = tb[t], c = tc[t]
    const ha = loopSet.has(a)
    const hb = loopSet.has(b)
    const hc = loopSet.has(c)
    if (!ha && !hb && !hc) continue

    const ux = vx[b] - vx[a], uy = vy[b] - vy[a], uz = vz[b] - vz[a]
    const wx = vx[c] - vx[a], wy = vy[c] - vy[a], wz = vz[c] - vz[a]
    const nx = uy * wz - uz * wy
    const ny = uz * wx - ux * wz
    const nz = ux * wy - uy * wx
    const nLen = Math.hypot(nx, ny, nz)
    if (nLen <= 1e-18) continue

    if (ha) {
      vSumX.set(a, vSumX.get(a)! + nx)
      vSumY.set(a, vSumY.get(a)! + ny)
      vSumZ.set(a, vSumZ.get(a)! + nz)
    }
    if (hb) {
      vSumX.set(b, vSumX.get(b)! + nx)
      vSumY.set(b, vSumY.get(b)! + ny)
      vSumZ.set(b, vSumZ.get(b)! + nz)
    }
    if (hc) {
      vSumX.set(c, vSumX.get(c)! + nx)
      vSumY.set(c, vSumY.get(c)! + ny)
      vSumZ.set(c, vSumZ.get(c)! + nz)
    }

    const hits = (ha ? 1 : 0) + (hb ? 1 : 0) + (hc ? 1 : 0)
    if (hits >= 2) {
      avgNx += nx
      avgNy += ny
      avgNz += nz
      const inv = 1 / nLen
      const un: [number, number, number] = [nx * inv, ny * inv, nz * inv]
      if (ha && hb) {
        const k = edgePairKey(a, b)
        existingRimEdges.add(k)
        if (origBoundaryMap.has(k)) edgeNormals.set(k, un)
      }
      if (hb && hc) {
        const k = edgePairKey(b, c)
        existingRimEdges.add(k)
        if (origBoundaryMap.has(k)) edgeNormals.set(k, un)
      }
      if (hc && ha) {
        const k = edgePairKey(c, a)
        existingRimEdges.add(k)
        if (origBoundaryMap.has(k)) edgeNormals.set(k, un)
      }
    }
  }

  let avgN: [number, number, number]
  const avgLen = Math.hypot(avgNx, avgNy, avgNz)
  if (avgLen > 1e-12) {
    avgN = [avgNx / avgLen, avgNy / avgLen, avgNz / avgLen]
  } else {
    // 退回 Newell 多邊形法向（反轉迴路後即為朝外方向）
    let fx = 0, fy = 0, fz = 0
    const n = loop.length
    for (let i = 0; i < n; i++) {
      const u = loop[(n - 1 - i) % n]
      const v = loop[(n - 2 - i + n) % n]
      fx += (vy[u] - vy[v]) * (vz[u] + vz[v])
      fy += (vz[u] - vz[v]) * (vx[u] + vx[v])
      fz += (vx[u] - vx[v]) * (vy[u] + vy[v])
    }
    const fLen = Math.hypot(fx, fy, fz)
    avgN = fLen > 1e-12 ? [fx / fLen, fy / fLen, fz / fLen] : [0, 0, 1]
  }

  const vertNormals = new Map<number, [number, number, number]>()
  for (const v of loop) {
    const sx = vSumX.get(v)!, sy = vSumY.get(v)!, sz = vSumZ.get(v)!
    const len = Math.hypot(sx, sy, sz)
    vertNormals.set(v, len > 1e-12 ? [sx / len, sy / len, sz / len] : avgN)
  }

  return { avgN, vertNormals, edgeNormals, existingRimEdges }
}

/** 判斷三角形是否以有向邊 (u -> v) 繞行 */
function triHasDirectedEdge(tri: [number, number, number], u: number, v: number): boolean {
  const [a, b, c] = tri
  return (a === u && b === v) || (b === u && c === v) || (c === u && a === v)
}

/**
 * 強制修正補洞網格的法線繞行順序（Consistent Winding）：
 * 1. 根據原網格開放邊界的原始有向邊 (a -> b)，強制所有緊貼原邊界的新三角形
 *    以相反方向 (b -> a) 繞行。
 * 2. 以所有邊界接觸三角形為種子，透過 BFS 沿補洞內部共用邊由外而內傳播一致的
 *    繞行方向（相鄰兩三角形共用邊必須方向相反），確保 100% 補洞面朝外、絕無局部反面。
 */
function enforceConsistentPatchWinding(
  mesh: WeldedMesh,
  tris: [number, number, number][],
  origBoundaryMap: Map<string, [number, number]>,
  fallbackNormal: [number, number, number],
): void {
  const triCount = tris.length
  if (triCount === 0) return

  const interiorEdgeTris = new Map<string, number[]>()
  const oriented = new Uint8Array(triCount)
  const queue: number[] = []

  for (let i = 0; i < triCount; i++) {
    const tri = tris[i]
    const edges: [number, number][] = [
      [tri[0], tri[1]],
      [tri[1], tri[2]],
      [tri[2], tri[0]],
    ]
    let match = 0
    let mismatch = 0

    for (let e = 0; e < 3; e++) {
      const [p, q] = edges[e]
      const k = edgePairKey(p, q)
      const orig = origBoundaryMap.get(k)
      if (orig) {
        // 原網格開放邊方向為 orig[0] -> orig[1]，補洞三角形必須強制使用相反方向 orig[1] -> orig[0]
        if (p === orig[1] && q === orig[0]) {
          match++
        } else if (p === orig[0] && q === orig[1]) {
          mismatch++
        }
      } else {
        let list = interiorEdgeTris.get(k)
        if (!list) {
          list = [i]
          interiorEdgeTris.set(k, list)
        } else {
          list.push(i)
        }
      }
    }

    if (match > 0 || mismatch > 0) {
      if (mismatch > match) {
        const tmp = tri[1]
        tri[1] = tri[2]
        tri[2] = tmp
      }
      oriented[i] = 1
      queue.push(i)
    }
  }

  const runBfs = () => {
    let head = 0
    while (head < queue.length) {
      const cur = queue[head++]
      const [a, b, c] = tris[cur]
      const dirEdges: [number, number][] = [
        [a, b],
        [b, c],
        [c, a],
      ]
      for (let e = 0; e < 3; e++) {
        const [u, v] = dirEdges[e]
        const nbrs = interiorEdgeTris.get(edgePairKey(u, v))
        if (!nbrs) continue
        for (let j = 0; j < nbrs.length; j++) {
          const nt = nbrs[j]
          if (oriented[nt]) continue
          // 相鄰三角形共用邊必須與 cur 方向相反 (v -> u)；若同向 (u -> v) 則立刻翻轉
          if (triHasDirectedEdge(tris[nt], u, v)) {
            const tmp = tris[nt][1]
            tris[nt][1] = tris[nt][2]
            tris[nt][2] = tmp
          }
          oriented[nt] = 1
          queue.push(nt)
        }
      }
    }
  }

  runBfs()

  // 防呆：若存在與邊界未直接連通之孤立補洞面，依局部參考法向定向後再執行 BFS
  const { vx, vy, vz } = mesh
  for (let i = 0; i < triCount; i++) {
    if (oriented[i]) continue
    const tri = tris[i]
    const q = triQuality3D(
      vx[tri[0]], vy[tri[0]], vz[tri[0]],
      vx[tri[1]], vy[tri[1]], vz[tri[1]],
      vx[tri[2]], vy[tri[2]], vz[tri[2]],
    )
    const dot = q.nx * fallbackNormal[0] + q.ny * fallbackNormal[1] + q.nz * fallbackNormal[2]
    if (dot < 0) {
      const tmp = tri[1]
      tri[1] = tri[2]
      tri[2] = tmp
    }
    oriented[i] = 1
    queue.length = 0
    queue.push(i)
    runBfs()
  }
}

/**
 * 步驟 3：3D 最小夾角／最短對角線／最小面積 Advancing Front 鋪面補洞
 * ＋ 原始有向邊界錨定之 BFS 一致繞序修正
 * ＋ 選用邊長細分與純內插拉普拉斯平滑（嚴禁沿法線向外推擠）。
 * 回傳新增的補洞三角形清單 [a, b, c][]，同時將細分產生的內部頂點直接寫入 mesh.vx/vy/vz。
 */
export function triangulateHoleAndFair(
  mesh: WeldedMesh,
  loop: number[],
  directedEdges: [number, number][],
  smoothFill: boolean,
): [number, number, number][] {
  const n0 = loop.length
  if (n0 < 3) return []

  const { vx, vy, vz } = mesh

  // 嚴格記錄原網格開放邊界的原始有向邊 (a -> b)
  const origBoundaryMap = new Map<string, [number, number]>()
  for (let i = 0; i < directedEdges.length; i++) {
    const [a, b] = directedEdges[i]
    origBoundaryMap.set(edgePairKey(a, b), [a, b])
  }

  // 反轉邊界半邊順序 (b -> a)，使補洞推進前緣與原網格開放邊方向相反
  const ring: number[] = new Array(n0)
  for (let i = 0; i < n0; i++) {
    ring[i] = loop[n0 - 1 - i]
  }

  const { avgN, vertNormals, edgeNormals, existingRimEdges } = computeRimLocalNormals(
    mesh,
    loop,
    origBoundaryMap,
  )

  // 3 頂點破洞直接填補單一三角形並驗證繞序
  if (n0 === 3) {
    const single: [number, number, number][] = [[ring[0], ring[1], ring[2]]]
    enforceConsistentPatchWinding(mesh, single, origBoundaryMap, avgN)
    return single
  }

  // 計算初始邊界平均邊長，並建立推進前緣法向表與已使用邊集合
  let avgEdgeLen = 0
  const frontEdgeNormals = new Map<string, [number, number, number]>()
  const usedEdges = new Set<string>(existingRimEdges)
  for (let i = 0; i < n0; i++) {
    const u = ring[i]
    const v = ring[(i + 1) % n0]
    avgEdgeLen += Math.hypot(vx[v] - vx[u], vy[v] - vy[u], vz[v] - vz[u])
    const k = edgePairKey(u, v)
    frontEdgeNormals.set(k, edgeNormals.get(k) ?? avgN)
  }
  avgEdgeLen = Math.max(avgEdgeLen / n0, 1e-4)

  // 3D Minimum-Area / Smallest-Angle Advancing Front（完全於 3D 空間推進，不投影單一 2D 平面）
  const patchTris: [number, number, number][] = []

  while (ring.length > 3) {
    const m = ring.length

    // 先處理因收合造成的退化雙邊尖點 (prev === next)
    let collapsed = false
    for (let i = 0; i < m; i++) {
      const prev = ring[(i - 1 + m) % m]
      const next = ring[(i + 1) % m]
      if (prev === next) {
        ring.splice(i, 1)
        collapsed = true
        break
      }
    }
    if (collapsed) continue

    let bestValidIdx = -1
    let bestValidCost = Infinity
    let bestRelaxedIdx = -1
    let bestRelaxedCost = Infinity
    let bestFallbackIdx = -1
    let bestFallbackCost = Infinity

    for (let i = 0; i < m; i++) {
      const prev = ring[(i - 1 + m) % m]
      const curr = ring[i]
      const next = ring[(i + 1) % m]

      const ax = vx[prev], ay = vy[prev], az = vz[prev]
      const bx = vx[curr], by = vy[curr], bz = vz[curr]
      const cx = vx[next], cy = vy[next], cz = vz[next]

      const e1x = ax - bx, e1y = ay - by, e1z = az - bz
      const e2x = cx - bx, e2y = cy - by, e2z = cz - bz
      const len1 = Math.hypot(e1x, e1y, e1z)
      const len2 = Math.hypot(e2x, e2y, e2z)
      const chordLen = Math.hypot(cx - ax, cy - ay, cz - az)

      const q = triQuality3D(ax, ay, az, bx, by, bz, cx, cy, cz)

      // 局部 3D 表面法向（由相鄰三頂點之原網格局部法向加權平均，適應深凹槽立體轉折）
      const np = vertNormals.get(prev) ?? avgN
      const nc = vertNormals.get(curr) ?? avgN
      const nn = vertNormals.get(next) ?? avgN
      let lnx = np[0] + 2 * nc[0] + nn[0]
      let lny = np[1] + 2 * nc[1] + nn[1]
      let lnz = np[2] + 2 * nc[2] + nn[2]
      const lLen = Math.hypot(lnx, lny, lnz)
      if (lLen > 1e-12) {
        lnx /= lLen; lny /= lLen; lnz /= lLen
      } else {
        lnx = avgN[0]; lny = avgN[1]; lnz = avgN[2]
      }

      const dotLocal = q.area > 1e-14 ? (q.nx * lnx + q.ny * lny + q.nz * lnz) : 0

      // 計算 3D 內角（凸角 <= pi，反折凹角 > pi）
      let alpha = Math.PI
      if (len1 > 1e-12 && len2 > 1e-12) {
        const cosA = Math.max(-1, Math.min(1, (e1x * e2x + e1y * e2y + e1z * e2z) / (len1 * len2)))
        alpha = Math.acos(cosA)
      }
      const theta = dotLocal < -0.15 ? (2 * Math.PI - alpha) : alpha

      // 與相鄰兩條前緣邊所屬面之法向連續性（避免跨凹槽急折搭帳篷）
      const fn1 = frontEdgeNormals.get(edgePairKey(prev, curr)) ?? nc
      const fn2 = frontEdgeNormals.get(edgePairKey(curr, next)) ?? nc
      const d1 = q.area > 1e-14 ? (q.nx * fn1[0] + q.ny * fn1[1] + q.nz * fn1[2]) : 0
      const d2 = q.area > 1e-14 ? (q.nx * fn2[0] + q.ny * fn2[1] + q.nz * fn2[2]) : 0
      const adjDot = 0.5 * (d1 + d2)

      // 綜合代價（越小越優先）：最小 3D 夾角 ＋ 最短對角線 ＋ 最小面積 ＋ 法向連續性
      const angleNorm = theta / Math.PI
      const lenNorm = chordLen / avgEdgeLen
      const areaNorm = q.area / (avgEdgeLen * avgEdgeLen)
      const normalPenalty = 0.5 * (1 - adjDot)
      const cost = angleNorm * 2.0 + lenNorm * 1.6 + Math.sqrt(Math.max(0, areaNorm)) * 0.8 + normalPenalty * 0.9

      const chordExists = usedEdges.has(edgePairKey(prev, next))

      if (q.area > 1e-12 && cost < bestFallbackCost) {
        bestFallbackCost = cost
        bestFallbackIdx = i
      }

      if (chordExists) continue

      if (q.area > 1e-12 && cost < bestRelaxedCost) {
        bestRelaxedCost = cost
        bestRelaxedIdx = i
      }

      if (q.area <= 1e-12 || dotLocal <= -0.15 || adjDot <= -0.65 || cost >= bestValidCost) {
        continue
      }

      // 3D 局部頂點包圍檢查（僅於候選者優於目前最佳解時才執行，維持高效能）
      const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx)
      const minY = Math.min(ay, by, cy), maxY = Math.max(ay, by, cy)
      const minZ = Math.min(az, bz, cz), maxZ = Math.max(az, bz, cz)
      const planeTol = Math.max(chordLen * 0.25, avgEdgeLen * 0.15)
      let containsOther = false
      for (let j = 0; j < m; j++) {
        const vid = ring[j]
        if (vid === prev || vid === curr || vid === next) continue
        const px = vx[vid], py = vy[vid], pz = vz[vid]
        if (
          px < minX - planeTol || px > maxX + planeTol ||
          py < minY - planeTol || py > maxY + planeTol ||
          pz < minZ - planeTol || pz > maxZ + planeTol
        ) {
          continue
        }
        if (pointNearTri3D(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, q.nx, q.ny, q.nz, planeTol)) {
          containsOther = true
          break
        }
      }
      if (containsOther) continue

      bestValidCost = cost
      bestValidIdx = i
    }

    const pick =
      bestValidIdx !== -1
        ? bestValidIdx
        : bestRelaxedIdx !== -1
          ? bestRelaxedIdx
          : bestFallbackIdx !== -1
            ? bestFallbackIdx
            : 0

    const prev = ring[(pick - 1 + m) % m]
    const curr = ring[pick]
    const next = ring[(pick + 1) % m]

    const qPick = triQuality3D(
      vx[prev], vy[prev], vz[prev],
      vx[curr], vy[curr], vz[curr],
      vx[next], vy[next], vz[next],
    )

    if (qPick.area > 1e-14) {
      patchTris.push([prev, curr, next])
      frontEdgeNormals.set(edgePairKey(prev, next), [qPick.nx, qPick.ny, qPick.nz])
    } else {
      const fn1 = frontEdgeNormals.get(edgePairKey(prev, curr)) ?? avgN
      const fn2 = frontEdgeNormals.get(edgePairKey(curr, next)) ?? avgN
      const sx = fn1[0] + fn2[0], sy = fn1[1] + fn2[1], sz = fn1[2] + fn2[2]
      const sLen = Math.hypot(sx, sy, sz)
      frontEdgeNormals.set(
        edgePairKey(prev, next),
        sLen > 1e-12 ? [sx / sLen, sy / sLen, sz / sLen] : avgN,
      )
    }
    usedEdges.add(edgePairKey(prev, next))
    ring.splice(pick, 1)
  }

  if (ring.length === 3) {
    const [r0, r1, r2] = ring
    if (r0 !== r1 && r1 !== r2 && r2 !== r0) {
      const qLast = triQuality3D(
        vx[r0], vy[r0], vz[r0],
        vx[r1], vy[r1], vz[r1],
        vx[r2], vy[r2], vz[r2],
      )
      if (qLast.area > 1e-14) {
        patchTris.push([r0, r1, r2])
      }
    }
  }

  // 立即以原始邊界有向邊 (a -> b) 為基準執行 BFS 一致繞序修正
  enforceConsistentPatchWinding(mesh, patchTris, origBoundaryMap, avgN)

  // 若未開啟曲面平滑過渡或邊界點數 <= 8，直接回傳已完成法線定向的 3D 鋪面
  if (!smoothFill || n0 <= 8) {
    return patchTris
  }

  const boundarySet = new Set<number>(loop)
  const interiorVerts: number[] = []
  let tris = patchTris

  // 建立邊界無向邊集合（嚴格禁止切分邊界邊，保持與原網格 100% 無 T-junction 共形）
  const boundaryEdgeSet = new Set<string>(origBoundaryMap.keys())

  const subdivPasses = n0 > 20 ? 2 : 1
  const splitThreshold = avgEdgeLen * 1.38
  const targetTriArea = 0.4330127 * avgEdgeLen * avgEdgeLen

  for (let pass = 0; pass < subdivPasses; pass++) {
    if (tris.length >= MAX_PATCH_TRIS_PER_HOLE) break

    // (A) 先針對「三點皆為邊界點且面積偏大」的跨越三角形插入質心點（1 拆 3）
    const afterCentroid: [number, number, number][] = []
    for (let i = 0; i < tris.length; i++) {
      const [a, b, c] = tris[i]
      const allBound = boundarySet.has(a) && boundarySet.has(b) && boundarySet.has(c)
      const q = triQuality3D(vx[a], vy[a], vz[a], vx[b], vy[b], vz[b], vx[c], vy[c], vz[c])
      if (
        tris.length + afterCentroid.length < MAX_PATCH_TRIS_PER_HOLE &&
        ((allBound && q.area > targetTriArea * 1.1) || q.area > targetTriArea * 2.6)
      ) {
        const mIdx = vx.length
        vx.push((vx[a] + vx[b] + vx[c]) / 3)
        vy.push((vy[a] + vy[b] + vy[c]) / 3)
        vz.push((vz[a] + vz[b] + vz[c]) / 3)
        interiorVerts.push(mIdx)
        afterCentroid.push([a, b, mIdx], [b, c, mIdx], [c, a, mIdx])
      } else {
        afterCentroid.push([a, b, c])
      }
    }
    tris = afterCentroid

    // (B) 針對過長的內部邊（由 2 個補洞三角形共用且非邊界邊）執行中點切分（2 拆 4）
    const edgeToTris = new Map<string, number[]>()
    for (let i = 0; i < tris.length; i++) {
      const [a, b, c] = tris[i]
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const k = edgePairKey(u, v)
        if (boundaryEdgeSet.has(k)) continue
        let list = edgeToTris.get(k)
        if (!list) {
          list = [i]
          edgeToTris.set(k, list)
        } else {
          list.push(i)
        }
      }
    }

    // 找出本輪欲切分的長內部邊（每面最多切分 1 條最長邊，避免拓樸衝突）
    const triLocked = new Uint8Array(tris.length)
    const splitOps: { t1: number; t2: number; u: number; v: number }[] = []

    const longEdges: { k: string; u: number; v: number; len: number; t1: number; t2: number }[] = []
    for (const [k, list] of edgeToTris) {
      if (list.length !== 2) continue
      const [uStr, vStr] = k.split(',')
      const u = Number(uStr), v = Number(vStr)
      const len = Math.hypot(vx[v] - vx[u], vy[v] - vy[u], vz[v] - vz[u])
      if (len > splitThreshold) {
        longEdges.push({ k, u, v, len, t1: list[0], t2: list[1] })
      }
    }
    longEdges.sort((a, b) => b.len - a.len)

    for (const e of longEdges) {
      if (tris.length + splitOps.length * 2 >= MAX_PATCH_TRIS_PER_HOLE) break
      if (triLocked[e.t1] || triLocked[e.t2]) continue
      triLocked[e.t1] = 1
      triLocked[e.t2] = 1
      splitOps.push({ t1: e.t1, t2: e.t2, u: e.u, v: e.v })
    }

    if (splitOps.length > 0) {
      const nextTris: [number, number, number][] = []
      for (let i = 0; i < tris.length; i++) {
        if (!triLocked[i]) nextTris.push(tris[i])
      }
      for (const op of splitOps) {
        const mIdx = vx.length
        vx.push(0.5 * (vx[op.u] + vx[op.v]))
        vy.push(0.5 * (vy[op.u] + vy[op.v]))
        vz.push(0.5 * (vz[op.u] + vz[op.v]))
        interiorVerts.push(mIdx)

        for (const ti of [op.t1, op.t2]) {
          const [a, b, c] = tris[ti]
          if ((a === op.u && b === op.v) || (a === op.v && b === op.u)) {
            nextTris.push([a, mIdx, c], [mIdx, b, c])
          } else if ((b === op.u && c === op.v) || (b === op.v && c === op.u)) {
            nextTris.push([b, mIdx, a], [mIdx, c, a])
          } else {
            nextTris.push([c, mIdx, b], [mIdx, a, b])
          }
        }
      }
      tris = nextTris
    }

    // (C) Delaunay 風格內部邊翻轉（提升最小角品質）
    flipInteriorEdges(mesh, tris, boundaryEdgeSet)
  }

  // (D) 僅針對新增的內部頂點執行純內插拉普拉斯平均（每個內部頂點移向鄰居頂點的平均位置，
  // 邊界頂點完全鎖定、嚴禁沿法線向外額外推擠，確保補丁嚴格落在邊界包圍範圍內絕不膨脹）
  if (interiorVerts.length > 0) {
    const nbrs = new Map<number, Set<number>>()
    for (const v of interiorVerts) nbrs.set(v, new Set<number>())
    for (let i = 0; i < tris.length; i++) {
      const [a, b, c] = tris[i]
      if (nbrs.has(a)) { nbrs.get(a)!.add(b); nbrs.get(a)!.add(c) }
      if (nbrs.has(b)) { nbrs.get(b)!.add(a); nbrs.get(b)!.add(c) }
      if (nbrs.has(c)) { nbrs.get(c)!.add(a); nbrs.get(c)!.add(b) }
    }

    const nextX = new Float64Array(interiorVerts.length)
    const nextY = new Float64Array(interiorVerts.length)
    const nextZ = new Float64Array(interiorVerts.length)

    for (let iter = 0; iter < UMBRELLA_FAIRING_ITERS; iter++) {
      for (let i = 0; i < interiorVerts.length; i++) {
        const v = interiorVerts[i]
        const set = nbrs.get(v)!
        if (set.size === 0) {
          nextX[i] = vx[v]; nextY[i] = vy[v]; nextZ[i] = vz[v]
          continue
        }
        let sx = 0, sy = 0, sz = 0
        for (const nb of set) {
          sx += vx[nb]; sy += vy[nb]; sz += vz[nb]
        }
        const inv = 1 / set.size
        nextX[i] = vx[v] + UMBRELLA_LAMBDA * (sx * inv - vx[v])
        nextY[i] = vy[v] + UMBRELLA_LAMBDA * (sy * inv - vy[v])
        nextZ[i] = vz[v] + UMBRELLA_LAMBDA * (sz * inv - vz[v])
      }
      for (let i = 0; i < interiorVerts.length; i++) {
        const v = interiorVerts[i]
        vx[v] = nextX[i]
        vy[v] = nextY[i]
        vz[v] = nextZ[i]
      }
    }
  }

  // 細分、翻邊與平滑後再次執行邊界錨定 BFS，確保 100% 補洞面繞序一致朝外
  enforceConsistentPatchWinding(mesh, tris, origBoundaryMap, avgN)

  return tris
}

/** 內部邊品質翻轉（僅翻轉近共面的補洞內部邊，嚴格保護 3D 凹槽折角與一致繞序） */
function flipInteriorEdges(
  mesh: WeldedMesh,
  tris: [number, number, number][],
  boundaryEdgeSet: Set<string>,
): void {
  const { vx, vy, vz } = mesh

  for (let pass = 0; pass < 2; pass++) {
    const existingEdges = new Set<string>(boundaryEdgeSet)
    const edgeToTris = new Map<string, number[]>()

    for (let i = 0; i < tris.length; i++) {
      const [a, b, c] = tris[i]
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const k = edgePairKey(u, v)
        existingEdges.add(k)
        if (boundaryEdgeSet.has(k)) continue
        let list = edgeToTris.get(k)
        if (!list) {
          list = [i]
          edgeToTris.set(k, list)
        } else {
          list.push(i)
        }
      }
    }

    let flipped = 0
    const touched = new Uint8Array(tris.length)

    for (const [k, list] of edgeToTris) {
      if (list.length !== 2) continue
      const t1 = list[0], t2 = list[1]
      if (touched[t1] || touched[t2]) continue

      const tri1 = tris[t1]
      const tri2 = tris[t2]
      const [uStr, vStr] = k.split(',')
      const u = Number(uStr), v = Number(vStr)

      // 找出 (u -> v) 在 tri1 的方向，以及兩個對頂點 opp1, opp2
      let e0 = u, e1 = v, opp1 = -1
      if (tri1[0] === u && tri1[1] === v) { e0 = u; e1 = v; opp1 = tri1[2] }
      else if (tri1[1] === u && tri1[2] === v) { e0 = u; e1 = v; opp1 = tri1[0] }
      else if (tri1[2] === u && tri1[0] === v) { e0 = u; e1 = v; opp1 = tri1[1] }
      else if (tri1[0] === v && tri1[1] === u) { e0 = v; e1 = u; opp1 = tri1[2] }
      else if (tri1[1] === v && tri1[2] === u) { e0 = v; e1 = u; opp1 = tri1[0] }
      else if (tri1[2] === v && tri1[0] === u) { e0 = v; e1 = u; opp1 = tri1[1] }
      else continue

      // 嚴格確認 tri2 以相反方向 (e1 -> e0) 共用此邊，避免翻轉破壞一致繞序
      let opp2 = -1
      if (tri2[0] === e1 && tri2[1] === e0) opp2 = tri2[2]
      else if (tri2[1] === e1 && tri2[2] === e0) opp2 = tri2[0]
      else if (tri2[2] === e1 && tri2[0] === e0) opp2 = tri2[1]
      if (opp1 === -1 || opp2 === -1 || opp1 === opp2) continue

      const newKey = edgePairKey(opp1, opp2)
      if (existingEdges.has(newKey)) continue

      // 原三角形：(e0, e1, opp1) 與 (e1, e0, opp2)
      // 翻轉後：(e0, opp2, opp1) 與 (opp2, e1, opp1)
      const qOld1 = triQuality3D(vx[e0], vy[e0], vz[e0], vx[e1], vy[e1], vz[e1], vx[opp1], vy[opp1], vz[opp1])
      const qOld2 = triQuality3D(vx[e1], vy[e1], vz[e1], vx[e0], vy[e0], vz[e0], vx[opp2], vy[opp2], vz[opp2])

      // 保護 3D 凹槽折角：兩面夾角大於 ~45° 時禁止翻邊，防止跨槽拉平搭帳篷
      const oldDot = qOld1.nx * qOld2.nx + qOld1.ny * qOld2.ny + qOld1.nz * qOld2.nz
      if (oldDot < 0.7) continue

      const qNew1 = triQuality3D(vx[e0], vy[e0], vz[e0], vx[opp2], vy[opp2], vz[opp2], vx[opp1], vy[opp1], vz[opp1])
      const qNew2 = triQuality3D(vx[opp2], vy[opp2], vz[opp2], vx[e1], vy[e1], vz[e1], vx[opp1], vy[opp1], vz[opp1])

      const oldMin = Math.min(qOld1.quality, qOld2.quality)
      const newMin = Math.min(qNew1.quality, qNew2.quality)
      if (newMin <= oldMin + 0.05) continue

      // 確保翻轉後法線與原法線高度一致且絕不反折
      const refNx = qOld1.nx + qOld2.nx
      const refNy = qOld1.ny + qOld2.ny
      const refNz = qOld1.nz + qOld2.nz
      const refLen = Math.hypot(refNx, refNy, refNz)
      if (refLen > 1e-6) {
        const d1 = (qNew1.nx * refNx + qNew1.ny * refNy + qNew1.nz * refNz) / refLen
        const d2 = (qNew2.nx * refNx + qNew2.ny * refNy + qNew2.nz * refNz) / refLen
        if (d1 < 0.7 || d2 < 0.7) continue
      }

      tris[t1] = [e0, opp2, opp1]
      tris[t2] = [opp2, e1, opp1]
      existingEdges.add(newKey)
      touched[t1] = 1
      touched[t2] = 1
      flipped++
    }

    if (flipped === 0) break
  }
}

/** 將焊接後的存活三角形與新增補洞三角形壓實為緊湊 Float32Array / Uint32Array */
export function packRepairedMesh(
  mesh: WeldedMesh,
  extraTris: [number, number, number][],
): { positions: Float32Array; indices: Uint32Array; triangleCount: number } {
  const { vx, vy, vz, ta, tb, tc, alive } = mesh
  const vCount = vx.length
  const remap = new Int32Array(vCount)
  remap.fill(-1)

  let activeTriCount = 0
  for (let t = 0; t < ta.length; t++) {
    if (alive[t]) activeTriCount++
  }
  const totalTris = activeTriCount + extraTris.length
  const indices = new Uint32Array(totalTris * 3)
  const outPos: number[] = []

  const mapV = (v: number): number => {
    let id = remap[v]
    if (id === -1) {
      id = outPos.length / 3
      remap[v] = id
      outPos.push(vx[v], vy[v], vz[v])
    }
    return id
  }

  let ptr = 0
  for (let t = 0; t < ta.length; t++) {
    if (!alive[t]) continue
    indices[ptr++] = mapV(ta[t])
    indices[ptr++] = mapV(tb[t])
    indices[ptr++] = mapV(tc[t])
  }
  for (let i = 0; i < extraTris.length; i++) {
    const [a, b, c] = extraTris[i]
    indices[ptr++] = mapV(a)
    indices[ptr++] = mapV(b)
    indices[ptr++] = mapV(c)
  }

  return {
    positions: new Float32Array(outPos),
    indices,
    triangleCount: totalTris,
  }
}

/**
 * 模式 A：自動啃邊補洞（Auto-Erode & Fill）。
 * 1. 焊接頂點並追蹤所有開放破洞邊界迴路。
 * 2. 保護超過 maxHoleDiameterMm 的大型開放口（如掃描件底部開口），僅對目標破洞執行 N 圈啃邊。
 * 3. 執行孤立碎塊、懸掛邊與蝴蝶結頂點（Pinch Vertex）清理。
 * 4. 對每條乾淨目標邊界迴路執行 Advancing Front 補洞與選用細分＋傘狀平滑。
 */
export function runAutoErodeAndFill(
  source: RepairSourceMesh,
  worldMatrix: ArrayLike<number> | null,
  options: AutoRepairOptions,
): RepairMeshResult {
  const erodeRings = Math.max(0, Math.min(4, Math.round(options.erodeRings)))
  const maxDia = Math.max(0.5, Number.isFinite(options.maxHoleDiameterMm) ? options.maxHoleDiameterMm : 60)
  const smoothFill = Boolean(options.smoothFill)

  const mesh = weldSourceMesh(source, worldMatrix)
  const initialAliveCount = mesh.ta.length
  const vCount = mesh.vx.length

  const initialScan = traceBoundaryLoops(mesh)
  if (initialScan.loops.length === 0) {
    const packed = packRepairedMesh(mesh, [])
    return {
      ...packed,
      filledLoops: 0,
      skippedLargeLoops: 0,
      removedTriangles: 0,
      addedTriangles: 0,
      remainingLoops: 0,
    }
  }

  // 標記超過最大尺寸的開放口頂點為受保護區，避免啃邊誤傷底部大開口
  const protectedVerts = new Uint8Array(vCount)
  let frontier = new Uint8Array(vCount)
  const touchedVerts = new Uint8Array(vCount)
  let hasTarget = false

  for (const loop of initialScan.loops) {
    if (loop.diameterMm > maxDia) {
      for (const v of loop.vertices) protectedVerts[v] = 1
    } else {
      hasTarget = true
      for (const v of loop.vertices) {
        frontier[v] = 1
        touchedVerts[v] = 1
      }
    }
  }

  if (!hasTarget) {
    const packed = packRepairedMesh(mesh, [])
    return {
      ...packed,
      filledLoops: 0,
      skippedLargeLoops: initialScan.loops.length,
      removedTriangles: 0,
      addedTriangles: 0,
      remainingLoops: initialScan.loops.length,
    }
  }

  // 重複 N 圈往外啃邊刪除捲曲自交的毛邊三角形
  for (let ring = 0; ring < erodeRings; ring++) {
    const nextFrontier = new Uint8Array(vCount)
    let eroded = 0
    for (let t = 0; t < mesh.ta.length; t++) {
      if (!mesh.alive[t]) continue
      const a = mesh.ta[t], b = mesh.tb[t], c = mesh.tc[t]
      if (protectedVerts[a] || protectedVerts[b] || protectedVerts[c]) continue
      if (frontier[a] || frontier[b] || frontier[c]) {
        mesh.alive[t] = 0
        nextFrontier[a] = 1
        nextFrontier[b] = 1
        nextFrontier[c] = 1
        touchedVerts[a] = 1
        touchedVerts[b] = 1
        touchedVerts[c] = 1
        eroded++
      }
    }
    if (eroded === 0) break
    frontier = nextFrontier
  }

  // 清理刪除後產生的孤立碎塊、懸掛面與非流形蝴蝶結頂點
  cleanMeshAfterDeletion(mesh, touchedVerts, protectedVerts)

  // 重新追蹤乾淨開放邊界迴路並填補
  const postScan = traceBoundaryLoops(mesh)
  const addedTris: [number, number, number][] = []
  let filledLoops = 0
  let skippedLargeLoops = 0

  // 啃邊後直徑略為放大，允許適度寬容度（+25% 或 +4mm）避免原本可補的洞啃邊後被跳過
  const postMaxDia = maxDia + Math.max(4, maxDia * 0.25)

  for (const loop of postScan.loops) {
    const touchesProtected = loop.vertices.some((v) => protectedVerts[v] === 1)
    if (touchesProtected || loop.diameterMm > postMaxDia) {
      skippedLargeLoops++
      continue
    }
    const patch = triangulateHoleAndFair(mesh, loop.vertices, loop.directedEdges, smoothFill)
    if (patch.length > 0) {
      for (let i = 0; i < patch.length; i++) addedTris.push(patch[i])
      filledLoops++
    }
  }

  let aliveAfter = 0
  for (let t = 0; t < mesh.ta.length; t++) {
    if (mesh.alive[t]) aliveAfter++
  }
  const removedTriangles = Math.max(0, initialAliveCount - aliveAfter)

  const packed = packRepairedMesh(mesh, addedTris)
  return {
    ...packed,
    filledLoops,
    skippedLargeLoops,
    removedTriangles,
    addedTriangles: addedTris.length,
    remainingLoops: skippedLargeLoops,
  }
}

/**
 * 模式 B：筆刷抹除重鋪（類 Meshmixer F 鍵局部重鋪）。
 * 1. 刪除所有被筆刷選中的三角形。
 * 2. 自動清理 1 圈非流形懸掛邊、孤立碎塊與蝴蝶結頂點，抽出乾淨新邊界迴路。
 * 3. 僅針對筆刷抹除產生的新邊界迴路執行鋪面填補與曲面平滑過渡。
 */
export function runBrushEraseAndRefill(
  source: RepairSourceMesh,
  selectedFaces: ReadonlySet<number>,
  worldMatrix: ArrayLike<number> | null,
  options: BrushRepairOptions,
): RepairMeshResult {
  if (selectedFaces.size === 0) {
    throw new Error(t('wiz.repair.errBrushEmpty'))
  }

  const smoothFill = Boolean(options.smoothFill)
  const mesh = weldSourceMesh(source, worldMatrix)
  const initialAliveCount = mesh.ta.length
  const vCount = mesh.vx.length
  const touchedVerts = new Uint8Array(vCount)

  let deletedByBrush = 0
  for (const origFace of selectedFaces) {
    if (origFace < 0 || origFace >= mesh.origToWelded.length) continue
    const wt = mesh.origToWelded[origFace]
    if (wt < 0 || !mesh.alive[wt]) continue
    mesh.alive[wt] = 0
    touchedVerts[mesh.ta[wt]] = 1
    touchedVerts[mesh.tb[wt]] = 1
    touchedVerts[mesh.tc[wt]] = 1
    deletedByBrush++
  }

  if (deletedByBrush === 0) {
    throw new Error(t('wiz.repair.errNoValidEraseTris'))
  }

  // 自動清理非流形懸掛邊、孤立小碎塊與蝴蝶結頂點
  cleanMeshAfterDeletion(mesh, touchedVerts, null)

  // 抽出所有開放邊界迴路，僅對與筆刷抹除區域相連的新邊界迴路進行重鋪
  const postScan = traceBoundaryLoops(mesh)
  const addedTris: [number, number, number][] = []
  let filledLoops = 0
  let untouchedLoops = 0

  for (const loop of postScan.loops) {
    const isFromBrush = loop.vertices.some((v) => touchedVerts[v] === 1)
    if (!isFromBrush) {
      untouchedLoops++
      continue
    }
    const patch = triangulateHoleAndFair(mesh, loop.vertices, loop.directedEdges, smoothFill)
    if (patch.length > 0) {
      for (let i = 0; i < patch.length; i++) addedTris.push(patch[i])
      filledLoops++
    }
  }

  let aliveAfter = 0
  for (let t = 0; t < mesh.ta.length; t++) {
    if (mesh.alive[t]) aliveAfter++
  }
  const removedTriangles = Math.max(0, initialAliveCount - aliveAfter)

  const packed = packRepairedMesh(mesh, addedTris)
  return {
    ...packed,
    filledLoops,
    skippedLargeLoops: untouchedLoops,
    removedTriangles,
    addedTriangles: addedTris.length,
    remainingLoops: untouchedLoops,
  }
}

/**
 * 局部 Taubin 防縮水平滑（λ = 0.5, μ = -0.53）：
 * 僅針對剛補上的新面片頂點與周圍 1～2 圈接縫頂點執行平滑，並依圈數衰減權重，
 * 同時鎖定任何殘存開放邊界或非流形邊頂點不移動，確保自然過渡且不破口。
 */
function applyLocalTaubinSmoothing(
  mesh: WeldedMesh,
  addedTris: [number, number, number][],
  seedVerts: ReadonlySet<number>,
  ringCount = 2,
  iterations = 6,
): void {
  if (seedVerts.size === 0) return

  const { vx, vy, vz, ta, tb, tc, alive } = mesh
  const vCount = vx.length
  const stride = vCount + 1

  // 建立 1-ring 鄰接表與無向邊計數（邊計數 !== 2 者視為開放邊界／非流形邊並鎖定）
  const edgeCounts = new Map<number, number>()
  const adjSet: Set<number>[] = Array.from({ length: vCount }, () => new Set<number>())

  const addTri = (a: number, b: number, c: number) => {
    adjSet[a].add(b)
    adjSet[a].add(c)
    adjSet[b].add(a)
    adjSet[b].add(c)
    adjSet[c].add(a)
    adjSet[c].add(b)
    const k0 = undirKey(a, b, stride)
    const k1 = undirKey(b, c, stride)
    const k2 = undirKey(c, a, stride)
    edgeCounts.set(k0, (edgeCounts.get(k0) ?? 0) + 1)
    edgeCounts.set(k1, (edgeCounts.get(k1) ?? 0) + 1)
    edgeCounts.set(k2, (edgeCounts.get(k2) ?? 0) + 1)
  }

  for (let t = 0; t < ta.length; t++) {
    if (!alive[t]) continue
    addTri(ta[t], tb[t], tc[t])
  }
  for (let i = 0; i < addedTris.length; i++) {
    const [a, b, c] = addedTris[i]
    addTri(a, b, c)
  }

  const locked = new Uint8Array(vCount)
  for (const [key, cnt] of edgeCounts) {
    if (cnt !== 2) {
      const u = Math.floor(key / stride)
      const v = key - u * stride
      if (u >= 0 && u < vCount) locked[u] = 1
      if (v >= 0 && v < vCount) locked[v] = 1
    }
  }

  // BFS 擴張 1～2 圈接縫頂點，並依距離賦予衰減權重（新補面片與接縫 1.0，外擴第 1 圈 0.65，第 2 圈 0.35）
  const ringDist = new Int8Array(vCount)
  ringDist.fill(-1)
  let frontier: number[] = []
  for (const v of seedVerts) {
    if (v >= 0 && v < vCount && ringDist[v] === -1) {
      ringDist[v] = 0
      frontier.push(v)
    }
  }
  for (let r = 1; r <= ringCount; r++) {
    const next: number[] = []
    for (let i = 0; i < frontier.length; i++) {
      for (const nb of adjSet[frontier[i]]) {
        if (ringDist[nb] === -1) {
          ringDist[nb] = r
          next.push(nb)
        }
      }
    }
    frontier = next
    if (frontier.length === 0) break
  }

  const targetVerts: number[] = []
  const targetWeights: number[] = []
  const ringWeight = [1.0, 0.65, 0.35]
  for (let v = 0; v < vCount; v++) {
    const d = ringDist[v]
    if (d < 0 || locked[v]) continue
    if (adjSet[v].size === 0) continue
    targetVerts.push(v)
    targetWeights.push(ringWeight[d] ?? 0.25)
  }
  if (targetVerts.length === 0) return

  const adjArr: number[][] = targetVerts.map((v) => Array.from(adjSet[v]))
  const nx = new Float64Array(targetVerts.length)
  const ny = new Float64Array(targetVerts.length)
  const nz = new Float64Array(targetVerts.length)

  const TAUBIN_LAMBDA = 0.5
  const TAUBIN_MU = -0.53

  const stepPass = (factor: number) => {
    for (let i = 0; i < targetVerts.length; i++) {
      const v = targetVerts[i]
      const nbs = adjArr[i]
      let sx = 0
      let sy = 0
      let sz = 0
      for (let j = 0; j < nbs.length; j++) {
        const nb = nbs[j]
        sx += vx[nb]
        sy += vy[nb]
        sz += vz[nb]
      }
      const inv = 1 / nbs.length
      const w = factor * targetWeights[i]
      nx[i] = vx[v] + w * (sx * inv - vx[v])
      ny[i] = vy[v] + w * (sy * inv - vy[v])
      nz[i] = vz[v] + w * (sz * inv - vz[v])
    }
    for (let i = 0; i < targetVerts.length; i++) {
      const v = targetVerts[i]
      vx[v] = nx[i]
      vy[v] = ny[i]
      vz[v] = nz[i]
    }
  }

  for (let it = 0; it < iterations; it++) {
    stepPass(TAUBIN_LAMBDA)
    stepPass(TAUBIN_MU)
  }
}

/**
 * 3D 掃描版 Take off：一鍵抹除特徵（消孔／削凸起）四段自動巨集。
 * 1. 刪除選區：移除所有被塗抹選中的三角面，並自動清除可能產生的孤立碎塊。
 * 2. 微幅啃邊（Erode 1 圈）：向外擴張刪除 1 圈邊界三角面，徹底清掉孔口毛邊或浮雕根部殘留。
 * 3. 依曲率自動補洞：呼叫既有補洞演算法，將產生的破口封閉填平。
 * 4. 局部 Taubin 防縮水平滑：僅針對剛補上的新面片與周圍 1～2 圈接縫頂點執行 Taubin 局部平滑。
 */
export function runTakeoffEraseAndFill(
  source: RepairSourceMesh,
  selectedFaces: ReadonlySet<number>,
  worldMatrix: ArrayLike<number> | null,
): RepairMeshResult {
  if (selectedFaces.size === 0) {
    throw new Error(t('wiz.repair.errTakeoffEmpty'))
  }

  const mesh = weldSourceMesh(source, worldMatrix)
  const initialAliveCount = mesh.ta.length
  const vCount = mesh.vx.length
  const touchedVerts = new Uint8Array(vCount)

  // 保護原本就存在的開放邊界（例如底部大開口），避免啃邊時誤傷
  const preScan = traceBoundaryLoops(mesh)
  const protectedVerts = new Uint8Array(vCount)
  for (const loop of preScan.loops) {
    for (const v of loop.vertices) protectedVerts[v] = 1
  }

  // 1. 刪除選區並清除孤立碎塊
  let deletedByBrush = 0
  for (const origFace of selectedFaces) {
    if (origFace < 0 || origFace >= mesh.origToWelded.length) continue
    const wt = mesh.origToWelded[origFace]
    if (wt < 0 || !mesh.alive[wt]) continue
    mesh.alive[wt] = 0
    touchedVerts[mesh.ta[wt]] = 1
    touchedVerts[mesh.tb[wt]] = 1
    touchedVerts[mesh.tc[wt]] = 1
    // 若使用者刻意塗抹到原本開放孔口，解除該孔口頂點的保護以便完整消孔
    protectedVerts[mesh.ta[wt]] = 0
    protectedVerts[mesh.tb[wt]] = 0
    protectedVerts[mesh.tc[wt]] = 0
    deletedByBrush++
  }

  if (deletedByBrush === 0) {
    throw new Error(t('wiz.repair.errNoValidEraseTris'))
  }

  cleanMeshAfterDeletion(mesh, touchedVerts, protectedVerts)

  // 2. 微幅啃邊（Erode 1 圈）：向外擴張刪除 1 圈邊界三角面
  const midScan = traceBoundaryLoops(mesh)
  const frontier = new Uint8Array(vCount)
  for (const loop of midScan.loops) {
    if (!loop.vertices.some((v) => touchedVerts[v] === 1)) continue
    for (const v of loop.vertices) frontier[v] = 1
  }
  for (let t = 0; t < mesh.ta.length; t++) {
    if (!mesh.alive[t]) continue
    const a = mesh.ta[t], b = mesh.tb[t], c = mesh.tc[t]
    if (protectedVerts[a] || protectedVerts[b] || protectedVerts[c]) continue
    if (frontier[a] || frontier[b] || frontier[c]) {
      mesh.alive[t] = 0
      touchedVerts[a] = 1
      touchedVerts[b] = 1
      touchedVerts[c] = 1
    }
  }

  cleanMeshAfterDeletion(mesh, touchedVerts, protectedVerts)

  // 3. 依曲率自動補洞
  const postScan = traceBoundaryLoops(mesh)
  const addedTris: [number, number, number][] = []
  const seedVerts = new Set<number>()
  let filledLoops = 0
  let untouchedLoops = 0

  for (const loop of postScan.loops) {
    const isFromBrush = loop.vertices.some((v) => touchedVerts[v] === 1)
    if (!isFromBrush) {
      untouchedLoops++
      continue
    }
    const patch = triangulateHoleAndFair(mesh, loop.vertices, loop.directedEdges, true)
    if (patch.length > 0) {
      for (let i = 0; i < patch.length; i++) {
        const [a, b, c] = patch[i]
        addedTris.push(patch[i])
        seedVerts.add(a)
        seedVerts.add(b)
        seedVerts.add(c)
      }
      for (const v of loop.vertices) seedVerts.add(v)
      filledLoops++
    }
  }

  // 4. 局部 Taubin 防縮水平滑（新補面片 ＋ 周圍 1～2 圈接縫頂點）
  if (addedTris.length > 0) {
    applyLocalTaubinSmoothing(mesh, addedTris, seedVerts, 2, 6)
  }

  let aliveAfter = 0
  for (let t = 0; t < mesh.ta.length; t++) {
    if (mesh.alive[t]) aliveAfter++
  }
  const removedTriangles = Math.max(0, initialAliveCount - aliveAfter)

  const packed = packRepairedMesh(mesh, addedTris)
  return {
    ...packed,
    filledLoops,
    skippedLargeLoops: untouchedLoops,
    removedTriangles,
    addedTriangles: addedTris.length,
    remainingLoops: untouchedLoops,
  }
}

/** 將掃描網格依 4×4 column-major World Matrix 轉換至世界座標（供建立修補前 Binary STL 快照） */
export function transformMeshToWorld(
  source: RepairSourceMesh,
  worldMatrix: ArrayLike<number> | null,
): { positions: Float32Array; indices: Uint32Array } {
  if (!worldMatrix) {
    return {
      positions: new Float32Array(source.positions),
      indices: new Uint32Array(source.indices),
    }
  }
  const srcPos = source.positions
  const vCount = Math.floor(srcPos.length / 3)
  const outPos = new Float32Array(vCount * 3)
  const m0 = worldMatrix[0], m1 = worldMatrix[1], m2 = worldMatrix[2]
  const m4 = worldMatrix[4], m5 = worldMatrix[5], m6 = worldMatrix[6]
  const m8 = worldMatrix[8], m9 = worldMatrix[9], m10 = worldMatrix[10]
  const m12 = worldMatrix[12], m13 = worldMatrix[13], m14 = worldMatrix[14]

  for (let i = 0; i < vCount; i++) {
    const lx = srcPos[i * 3]
    const ly = srcPos[i * 3 + 1]
    const lz = srcPos[i * 3 + 2]
    outPos[i * 3] = m0 * lx + m4 * ly + m8 * lz + m12
    outPos[i * 3 + 1] = m1 * lx + m5 * ly + m9 * lz + m13
    outPos[i * 3 + 2] = m2 * lx + m6 * ly + m10 * lz + m14
  }

  const outIdx = new Uint32Array(source.indices)
  if (det3x3(worldMatrix) < 0) {
    for (let t = 0; t + 2 < outIdx.length; t += 3) {
      const tmp = outIdx[t + 1]
      outIdx[t + 1] = outIdx[t + 2]
      outIdx[t + 2] = tmp
    }
  }
  return { positions: outPos, indices: outIdx }
}
