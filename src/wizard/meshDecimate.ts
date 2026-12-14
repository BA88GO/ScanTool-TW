// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 1 純前端網格降面引擎（零依賴 src/core/、Worker 與 DOM）：
// 透過實際總表面積 totalArea 推算空間網格分群邊長 cellSize = sqrt(2 * totalArea / targetFaces)，
// 避免細長零件或薄板件因包圍盒對角線／體積過大而被過度降面。

export interface IndexedMeshInput {
  positions: Float32Array
  indices: Uint32Array
}

export interface MeshDecimateResult {
  /** 降面後頂點座標陣列（每點 3 個 float，單位 mm） */
  positions: Float32Array
  /** 降面後三角形頂點索引陣列（每面 3 個 uint32） */
  indices: Uint32Array
  /** 降面後三角面數 */
  triangleCount: number
  /** 原始模型實際總表面積（mm^2） */
  totalArea: number
  /** 最終採用的空間網格邊長（mm） */
  cellSize: number
}

/** 累計索引三角網格的實際總表面積（mm^2） */
export function computeMeshSurfaceArea(mesh: IndexedMeshInput): number {
  const { positions, indices } = mesh
  const triCount = Math.floor(indices.length / 3)
  let totalArea = 0
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3] * 3
    const i1 = indices[t * 3 + 1] * 3
    const i2 = indices[t * 3 + 2] * 3
    const ax = positions[i0]
    const ay = positions[i0 + 1]
    const az = positions[i0 + 2]
    const abx = positions[i1] - ax
    const aby = positions[i1 + 1] - ay
    const abz = positions[i1 + 2] - az
    const acx = positions[i2] - ax
    const acy = positions[i2 + 1] - ay
    const acz = positions[i2 + 2] - az
    const cx = aby * acz - abz * acy
    const cy = abz * acx - abx * acz
    const cz = abx * acy - aby * acx
    totalArea += 0.5 * Math.hypot(cx, cy, cz)
  }
  return totalArea
}

/** 依實際總表面積與目標三角面數推算空間網格邊長（mm） */
export function estimateDecimateCellSize(totalArea: number, targetFaces: number): number {
  if (!(totalArea > 0) || !(targetFaces > 0)) return 0
  return Math.sqrt((2 * totalArea) / targetFaces)
}

interface ClusterPassResult {
  positions: Float32Array
  indices: Uint32Array
  triangleCount: number
  cellSize: number
}

const PACK_STRIDE = 131072 // 2^17，三軸打包上限 2^51 < Number.MAX_SAFE_INTEGER

function runGridClusterPass(
  mesh: IndexedMeshInput,
  cellSize: number,
  minX: number,
  minY: number,
  minZ: number,
  maxSpan: number,
): ClusterPassResult {
  const { positions, indices } = mesh
  const vertCount = Math.floor(positions.length / 3)
  const triCount = Math.floor(indices.length / 3)
  const invCell = 1 / cellSize
  const useNumericKey = maxSpan * invCell < PACK_STRIDE - 2

  const vertCluster = new Uint32Array(vertCount)
  let cap = Math.min(vertCount, Math.max(1024, Math.ceil(triCount / 2)))
  let sumX = new Float64Array(cap)
  let sumY = new Float64Array(cap)
  let sumZ = new Float64Array(cap)
  let counts = new Uint32Array(cap)
  let clusterCount = 0

  const ensureCap = (need: number) => {
    if (need <= cap) return
    const nextCap = Math.max(need, cap * 2)
    const nx = new Float64Array(nextCap)
    const ny = new Float64Array(nextCap)
    const nz = new Float64Array(nextCap)
    const nc = new Uint32Array(nextCap)
    nx.set(sumX)
    ny.set(sumY)
    nz.set(sumZ)
    nc.set(counts)
    sumX = nx
    sumY = ny
    sumZ = nz
    counts = nc
    cap = nextCap
  }

  if (useNumericKey) {
    const cellMap = new Map<number, number>()
    for (let v = 0; v < vertCount; v++) {
      const o = v * 3
      const x = positions[o]
      const y = positions[o + 1]
      const z = positions[o + 2]
      const ix = Math.floor((x - minX) * invCell)
      const iy = Math.floor((y - minY) * invCell)
      const iz = Math.floor((z - minZ) * invCell)
      const key = (ix * PACK_STRIDE + iy) * PACK_STRIDE + iz
      let cid = cellMap.get(key)
      if (cid === undefined) {
        cid = clusterCount++
        ensureCap(clusterCount)
        cellMap.set(key, cid)
      }
      vertCluster[v] = cid
      sumX[cid] += x
      sumY[cid] += y
      sumZ[cid] += z
      counts[cid] += 1
    }
  } else {
    const cellMap = new Map<string, number>()
    for (let v = 0; v < vertCount; v++) {
      const o = v * 3
      const x = positions[o]
      const y = positions[o + 1]
      const z = positions[o + 2]
      const ix = Math.floor((x - minX) * invCell)
      const iy = Math.floor((y - minY) * invCell)
      const iz = Math.floor((z - minZ) * invCell)
      const key = `${ix},${iy},${iz}`
      let cid = cellMap.get(key)
      if (cid === undefined) {
        cid = clusterCount++
        ensureCap(clusterCount)
        cellMap.set(key, cid)
      }
      vertCluster[v] = cid
      sumX[cid] += x
      sumY[cid] += y
      sumZ[cid] += z
      counts[cid] += 1
    }
  }

  // 計算每個網格群集的代表頂點座標（平均位置）
  const outPositions = new Float32Array(clusterCount * 3)
  for (let c = 0; c < clusterCount; c++) {
    const inv = 1 / counts[c]
    const o = c * 3
    outPositions[o] = sumX[c] * inv
    outPositions[o + 1] = sumY[c] * inv
    outPositions[o + 2] = sumZ[c] * inv
  }

  // 第一趟計算有效非退化三角面數
  let outTris = 0
  for (let t = 0; t < triCount; t++) {
    const c0 = vertCluster[indices[t * 3]]
    const c1 = vertCluster[indices[t * 3 + 1]]
    const c2 = vertCluster[indices[t * 3 + 2]]
    if (c0 === c1 || c1 === c2 || c2 === c0) continue
    const o0 = c0 * 3
    const o1 = c1 * 3
    const o2 = c2 * 3
    const abx = outPositions[o1] - outPositions[o0]
    const aby = outPositions[o1 + 1] - outPositions[o0 + 1]
    const abz = outPositions[o1 + 2] - outPositions[o0 + 2]
    const acx = outPositions[o2] - outPositions[o0]
    const acy = outPositions[o2 + 1] - outPositions[o0 + 1]
    const acz = outPositions[o2 + 2] - outPositions[o0 + 2]
    const cx = aby * acz - abz * acy
    const cy = abz * acx - abx * acz
    const cz = abx * acy - aby * acx
    if (cx * cx + cy * cy + cz * cz <= 1e-18) continue
    outTris++
  }

  const outIndices = new Uint32Array(outTris * 3)
  let ptr = 0
  for (let t = 0; t < triCount; t++) {
    const c0 = vertCluster[indices[t * 3]]
    const c1 = vertCluster[indices[t * 3 + 1]]
    const c2 = vertCluster[indices[t * 3 + 2]]
    if (c0 === c1 || c1 === c2 || c2 === c0) continue
    const o0 = c0 * 3
    const o1 = c1 * 3
    const o2 = c2 * 3
    const abx = outPositions[o1] - outPositions[o0]
    const aby = outPositions[o1 + 1] - outPositions[o0 + 1]
    const abz = outPositions[o1 + 2] - outPositions[o0 + 2]
    const acx = outPositions[o2] - outPositions[o0]
    const acy = outPositions[o2 + 1] - outPositions[o0 + 1]
    const acz = outPositions[o2 + 2] - outPositions[o0 + 2]
    const cx = aby * acz - abz * acy
    const cy = abz * acx - abx * acz
    const cz = abx * acy - aby * acx
    if (cx * cx + cy * cy + cz * cz <= 1e-18) continue
    outIndices[ptr++] = c0
    outIndices[ptr++] = c1
    outIndices[ptr++] = c2
  }

  return { positions: outPositions, indices: outIndices, triangleCount: outTris, cellSize }
}

/**
 * 以實際總表面積推算網格邊長的空間分群降面。
 * 若首次結果與 targetFaces 差距超過 ±25%，自動依面數比例微調一次 cellSize 重算。
 */
export function decimateMeshBySurfaceArea(
  mesh: IndexedMeshInput,
  targetFaces: number,
): MeshDecimateResult {
  const triCount = Math.floor(mesh.indices.length / 3)
  const totalArea = computeMeshSurfaceArea(mesh)
  if (triCount <= targetFaces || !(totalArea > 0) || !(targetFaces > 0)) {
    return {
      positions: new Float32Array(mesh.positions),
      indices: new Uint32Array(mesh.indices),
      triangleCount: triCount,
      totalArea,
      cellSize: estimateDecimateCellSize(totalArea, targetFaces),
    }
  }

  const { positions } = mesh
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  const vertCount = Math.floor(positions.length / 3)
  for (let v = 0; v < vertCount; v++) {
    const o = v * 3
    const x = positions[o]
    const y = positions[o + 1]
    const z = positions[o + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  const maxSpan = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-3)

  const initialCellSize = Math.max(1e-5, estimateDecimateCellSize(totalArea, targetFaces))
  const first = runGridClusterPass(mesh, initialCellSize, minX, minY, minZ, maxSpan)

  let best = first
  if (
    first.triangleCount > 0 &&
    Math.abs(first.triangleCount - targetFaces) / targetFaces > 0.25
  ) {
    const refinedCellSize = Math.max(
      1e-5,
      initialCellSize * Math.sqrt(first.triangleCount / targetFaces),
    )
    const second = runGridClusterPass(mesh, refinedCellSize, minX, minY, minZ, maxSpan)
    if (
      second.triangleCount > 0 &&
      Math.abs(second.triangleCount - targetFaces) < Math.abs(first.triangleCount - targetFaces)
    ) {
      best = second
    }
  }

  return {
    positions: best.positions,
    indices: best.indices,
    triangleCount: best.triangleCount,
    totalArea,
    cellSize: best.cellSize,
  }
}
