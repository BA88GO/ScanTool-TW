// SPDX-License-Identifier: AGPL-3.0-only
// 獨立前端網格拓樸索引與魔棒（Magic Wand）依夾角連續面選取演算法
// 零依賴 src/core/、Worker 與 DOM；延遲建立並快取頂點空間焊接索引（0.001 mm）與共邊三角形鄰接表。

/** 空間頂點焊接容差（單位 mm） */
export const WELD_TOLERANCE_MM = 0.001
/** 魔棒防繞背安全上限：擴散面與種子面初始法線之最大夾角（度） */
export const MAGIC_WAND_MAX_SEED_ANGLE_DEG = 80
/** 魔棒相鄰面夾角容差範圍（度） */
export const MAGIC_WAND_MIN_ANGLE_DEG = 5
export const MAGIC_WAND_MAX_ANGLE_DEG = 60
export const MAGIC_WAND_DEFAULT_ANGLE_DEG = 20

/** 單一網格的快取拓樸索引（唯讀） */
export interface MeshAdjacencyIndex {
  readonly triCount: number
  readonly weldedVertexCount: number
  /** 每個三角形對應的 3 個焊接後頂點索引（長度 triCount * 3） */
  readonly weldedTriVerts: Uint32Array
  /** 每個三角形的單位外法線（長度 triCount * 3；退化面為 0,0,0） */
  readonly faceNormals: Float32Array
  /** 三角形是否退化（1 = 有效，0 = 退化） */
  readonly validFace: Uint8Array
  /** CSR 格式之共邊鄰接三角形索引偏移量（長度 triCount + 1） */
  readonly adjOffsets: Int32Array
  /** CSR 格式之共邊鄰接三角形清單 */
  readonly adjNeighbors: Int32Array
}

interface CachedEntry {
  indices: Uint32Array
  index: MeshAdjacencyIndex
}

/** 依 positions 緩衝參照快取，供步驟 1 與步驟 3 共用，避免重複建表 */
const adjacencyCache = new WeakMap<Float32Array, CachedEntry>()

/** 當模型頂點原地更新（例如套用對齊變換）或替換掃描檔時清除快取 */
export function invalidateMeshAdjacencyCache(positions?: Float32Array | null): void {
  if (positions) {
    adjacencyCache.delete(positions)
  }
}

/**
 * 空間頂點焊接（容差 0.001 mm）：
 * 使用整數空間雜湊格網，將距離小於容差的頂點合併至同一個焊接索引，
 * 回傳每個原始頂點對應的焊接索引 `vertMap` 與焊接後總頂點數。
 */
export function weldVerticesSpatial(
  positions: Float32Array,
  toleranceMm = WELD_TOLERANCE_MM,
): { vertMap: Uint32Array; weldedVertexCount: number; weldedPositions: Float32Array } {
  const rawVertCount = Math.floor(positions.length / 3)
  const vertMap = new Uint32Array(rawVertCount)
  if (rawVertCount === 0) {
    return { vertMap, weldedVertexCount: 0, weldedPositions: new Float32Array(0) }
  }

  const invTol = 1 / Math.max(toleranceMm, 1e-6)
  const tolSq = toleranceMm * toleranceMm
  const buckets = new Map<string, number[]>()
  const outCoords = new Float32Array(rawVertCount * 3)
  let weldedCount = 0

  for (let i = 0; i < rawVertCount; i++) {
    const x = positions[i * 3]
    const y = positions[i * 3 + 1]
    const z = positions[i * 3 + 2]
    const gx = Math.round(x * invTol)
    const gy = Math.round(y * invTol)
    const gz = Math.round(z * invTol)
    const key = `${gx},${gy},${gz}`

    let bucket = buckets.get(key)
    let matched = -1
    if (bucket) {
      for (let k = 0; k < bucket.length; k++) {
        const vid = bucket[k]
        const dx = outCoords[vid * 3] - x
        const dy = outCoords[vid * 3 + 1] - y
        const dz = outCoords[vid * 3 + 2] - z
        if (dx * dx + dy * dy + dz * dz <= tolSq) {
          matched = vid
          break
        }
      }
    }

    if (matched >= 0) {
      vertMap[i] = matched
    } else {
      const vid = weldedCount++
      outCoords[vid * 3] = x
      outCoords[vid * 3 + 1] = y
      outCoords[vid * 3 + 2] = z
      vertMap[i] = vid
      if (bucket) {
        bucket.push(vid)
      } else {
        buckets.set(key, [vid])
      }
    }
  }

  return {
    vertMap,
    weldedVertexCount: weldedCount,
    weldedPositions: outCoords.subarray(0, weldedCount * 3).slice(),
  }
}

/** 取得（或延遲建立）指定掃描網格之頂點焊接與共邊三角形鄰接表 */
export function getOrBuildMeshAdjacency(
  positions: Float32Array,
  indices: Uint32Array,
): MeshAdjacencyIndex {
  const cached = adjacencyCache.get(positions)
  if (cached && cached.indices === indices) {
    return cached.index
  }

  const index = buildMeshAdjacency(positions, indices)
  adjacencyCache.set(positions, { indices, index })
  return index
}

/** 建立共邊三角形鄰接表（CSR 緊湊格式）與各面單位法線 */
export function buildMeshAdjacency(
  positions: Float32Array,
  indices: Uint32Array,
  toleranceMm = WELD_TOLERANCE_MM,
): MeshAdjacencyIndex {
  const triCount = Math.floor(indices.length / 3)
  const { vertMap, weldedVertexCount } = weldVerticesSpatial(positions, toleranceMm)

  const weldedTriVerts = new Uint32Array(triCount * 3)
  const faceNormals = new Float32Array(triCount * 3)
  const validFace = new Uint8Array(triCount)

  // 無向邊鍵值：weldedVertexCount < 2^26（約 6,700 萬頂點）內無溢位風險
  const edgeStride = Math.max(weldedVertexCount + 1, 1)
  const edgeFirst = new Map<number, number>()
  // 僅用於超過 2 個面共用的非流形邊（極少數）
  const nonManifoldEdges = new Map<number, number[]>()

  // 先暫存所有共邊配對（對稱雙向邊：a <-> b），再組裝為零額外物件的 CSR 陣列
  const pairA: number[] = []
  const pairB: number[] = []
  const deg = new Int32Array(triCount)

  const linkEdge = (u: number, v: number, t: number) => {
    const a = u < v ? u : v
    const b = u < v ? v : u
    const key = a * edgeStride + b
    const prev = edgeFirst.get(key)
    if (prev === undefined) {
      edgeFirst.set(key, t)
      return
    }
    if (prev >= 0) {
      // 標準流形邊：兩面相鄰
      pairA.push(prev)
      pairB.push(t)
      deg[prev]++
      deg[t]++
      edgeFirst.set(key, -1)
      nonManifoldEdges.set(key, [prev, t])
      return
    }
    // 非流形邊：3 面以上共用同一條邊
    const list = nonManifoldEdges.get(key)
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const other = list[i]
        pairA.push(other)
        pairB.push(t)
        deg[other]++
        deg[t]++
      }
      list.push(t)
    }
  }

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3]
    const i1 = indices[t * 3 + 1]
    const i2 = indices[t * 3 + 2]
    const v0 = vertMap[i0]
    const v1 = vertMap[i1]
    const v2 = vertMap[i2]
    weldedTriVerts[t * 3] = v0
    weldedTriVerts[t * 3 + 1] = v1
    weldedTriVerts[t * 3 + 2] = v2

    if (v0 === v1 || v1 === v2 || v2 === v0) continue

    const ax = positions[i0 * 3]
    const ay = positions[i0 * 3 + 1]
    const az = positions[i0 * 3 + 2]
    const ux = positions[i1 * 3] - ax
    const uy = positions[i1 * 3 + 1] - ay
    const uz = positions[i1 * 3 + 2] - az
    const vx = positions[i2 * 3] - ax
    const vy = positions[i2 * 3 + 1] - ay
    const vz = positions[i2 * 3 + 2] - az

    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const nLen = Math.hypot(nx, ny, nz)
    if (nLen <= 1e-12) continue

    faceNormals[t * 3] = nx / nLen
    faceNormals[t * 3 + 1] = ny / nLen
    faceNormals[t * 3 + 2] = nz / nLen
    validFace[t] = 1

    linkEdge(v0, v1, t)
    linkEdge(v1, v2, t)
    linkEdge(v2, v0, t)
  }

  // 組裝 CSR 鄰接陣列
  const adjOffsets = new Int32Array(triCount + 1)
  for (let t = 0; t < triCount; t++) {
    adjOffsets[t + 1] = adjOffsets[t] + deg[t]
  }
  const adjNeighbors = new Int32Array(adjOffsets[triCount])
  const cursor = adjOffsets.slice(0, triCount)

  for (let i = 0; i < pairA.length; i++) {
    const a = pairA[i]
    const b = pairB[i]
    adjNeighbors[cursor[a]++] = b
    adjNeighbors[cursor[b]++] = a
  }

  return {
    triCount,
    weldedVertexCount,
    weldedTriVerts,
    faceNormals,
    validFace,
    adjOffsets,
    adjNeighbors,
  }
}

/**
 * 魔棒（Magic Wand）BFS 區域擴散選取：
 * 1. 相鄰面夾角條件：僅擴散至與目前面法線夾角小於 `angleToleranceDeg`（5°～60°）之共邊鄰居，遇銳角稜線自動停止。
 * 2. 防繞背安全上限：同時限制擴散面與種子面初始法線夾角不超過 `maxSeedAngleDeg`（預設 80°），防止在圓柱或曲面上繞至背面。
 */
export function magicWandSelect(
  index: MeshAdjacencyIndex,
  seedFaceIndex: number,
  angleToleranceDeg = MAGIC_WAND_DEFAULT_ANGLE_DEG,
  maxSeedAngleDeg = MAGIC_WAND_MAX_SEED_ANGLE_DEG,
): Int32Array {
  const { triCount, faceNormals, validFace, adjOffsets, adjNeighbors } = index
  if (seedFaceIndex < 0 || seedFaceIndex >= triCount) {
    return new Int32Array(0)
  }
  if (!validFace[seedFaceIndex]) {
    return new Int32Array([seedFaceIndex])
  }

  const clampedAdjDeg = Math.max(
    MAGIC_WAND_MIN_ANGLE_DEG,
    Math.min(MAGIC_WAND_MAX_ANGLE_DEG, Number.isFinite(angleToleranceDeg) ? angleToleranceDeg : MAGIC_WAND_DEFAULT_ANGLE_DEG),
  )
  const minAdjDot = Math.cos((clampedAdjDeg * Math.PI) / 180)
  const minSeedDot = Math.cos((maxSeedAngleDeg * Math.PI) / 180)

  const snx = faceNormals[seedFaceIndex * 3]
  const sny = faceNormals[seedFaceIndex * 3 + 1]
  const snz = faceNormals[seedFaceIndex * 3 + 2]

  const visited = new Uint8Array(triCount)
  const queue = new Int32Array(triCount)
  visited[seedFaceIndex] = 1
  queue[0] = seedFaceIndex
  let head = 0
  let tail = 1

  while (head < tail) {
    const cur = queue[head++]
    const cnx = faceNormals[cur * 3]
    const cny = faceNormals[cur * 3 + 1]
    const cnz = faceNormals[cur * 3 + 2]

    const start = adjOffsets[cur]
    const end = adjOffsets[cur + 1]
    for (let p = start; p < end; p++) {
      const nb = adjNeighbors[p]
      if (visited[nb] || !validFace[nb]) continue

      const nnx = faceNormals[nb * 3]
      const nny = faceNormals[nb * 3 + 1]
      const nnz = faceNormals[nb * 3 + 2]

      // 相鄰面夾角檢核
      if (cnx * nnx + cny * nny + cnz * nnz < minAdjDot) continue
      // 防繞背安全上限檢核（與種子點初始法線夾角 ≤ 80°）
      if (snx * nnx + sny * nny + snz * nnz < minSeedDot) continue

      visited[nb] = 1
      queue[tail++] = nb
    }
  }

  return queue.subarray(0, tail).slice()
}
