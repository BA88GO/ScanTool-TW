// SPDX-License-Identifier: AGPL-3.0-only
// 獨立前端局部平滑筆刷幾何引擎（安全化 Taubin 防縮水拉普拉斯平滑）
// 零依賴 src/core/、Worker 與 DOM：
// 1. 空間頂點焊接（0.001 mm）建立共用頂點索引與 1-ring 鄰接表，並自動鎖定所有開放邊界／非流形邊頂點不移動。
// 2. 支援 60fps 即時局部塗抹：
//    - 法線朝向過濾（dot > 0.25，約夾角 < 75°）防止打穿薄壁背面。
//    - 3D 步距節流（距離 > max(0.5, radius * 0.25)）避免停在原地重複疊加發散。
//    - 安全化 Taubin 係數（λ = 0.33 * strength, μ = -0.34 * strength）＋單次位移上限（<= 0.25 × 周圍平均邊長）與 NaN/Infinity 防護。
// 3. 內建完整快照復原堆疊（Undo，於 beginStroke 深拷貝 weldedPositions）與世界座標匯出介面。

import { WELD_TOLERANCE_MM, weldVerticesSpatial } from './meshSelectionUtils'

/** 安全化 Taubin 防縮水基礎係數：正向平滑 λ = 0.33，反向微量膨脹 μ = -0.34 */
export const TAUBIN_LAMBDA = 0.33
export const TAUBIN_MU = -0.34
/** 筆刷法線同向過濾門檻（dot > 0.25，約夾角小於 75°），避免拉動薄壁背面或反向頂點 */
export const SMOOTH_NORMAL_MIN_DOT = 0.25
/** 單次位移上限：不可超過該頂點周圍平均邊長的 0.25 倍 */
const MAX_DISP_EDGE_RATIO = 0.25
/** 最大復原筆劃數 */
const MAX_UNDO_STROKES = 40

export interface SmoothDabOptions {
  /** 筆刷中心（模型局部座標，單位 mm） */
  center: readonly [number, number, number]
  /** 游標命中處表面單位法向量（模型局部座標） */
  hitNormal: readonly [number, number, number]
  /** 筆刷半徑（2 ～ 30 mm，預設 8 mm） */
  radiusMm: number
  /** 平滑強度（10 ～ 100 百分比，預設 40） */
  strengthPercent: number
  /** 是否啟用防縮水模式（Taubin λ=0.33, μ=-0.34）；關閉時為標準拉普拉斯平滑 */
  taubin: boolean
  /**
   * 由外部 BVH shapecast 預先篩出的候選頂點索引清單（不受 BVH index 重排影響）；
   * 優先使用此欄位。
   */
  candidateVertices?: readonly number[]
  /**
   * 由外部 BVH shapecast 預先篩出的候選三角形索引清單；
   * 若省略且未提供 candidateVertices，則自動退回全體頂點距離掃描。
   */
  candidateTriangles?: readonly number[]
}

/**
 * 局部平滑筆刷即時預覽工作階段：
 * 持有已焊接的 `positions`（weldedPositions）、`normals` 與 `indices`，
 * 並以完整 `Float32Array` 深拷貝快照管理 Undo 堆疊。
 */
export class SmoothBrushSession {
  readonly vertexCount: number
  readonly triCount: number
  readonly positions: Float32Array
  readonly normals: Float32Array
  readonly indices: Uint32Array
  /** 1 = 開放邊界或非流形邊鎖定頂點（永不移動），0 = 可平滑內部頂點 */
  readonly locked: Uint8Array
  readonly lockedVertexCount: number

  // 頂點 1-ring 鄰居（CSR 格式）
  private readonly adjOffsets: Int32Array
  private readonly adjNeighbors: Int32Array

  // 頂點關聯三角形（CSR 格式，用於局部快速重算頂點法線）
  private readonly vTriOffsets: Int32Array
  private readonly vTriList: Int32Array

  // 運算用暫存緩衝（零每幀 GC）
  private readonly tempMid: Float32Array
  private readonly tempNext: Float32Array
  private readonly activeMark: Uint8Array
  private readonly normalDirtyMark: Uint8Array

  // 完整快照復原堆疊（每筆落筆前深拷貝 weldedPositions）
  private readonly undoStack: Float32Array[] = []
  private strokeOpen = false
  private strokeModified = false
  // 步距節流：記錄本筆劃上一次實際觸發平滑的 3D 擊中點
  private lastDabCenter: [number, number, number] | null = null

  constructor(rawPositions: Float32Array, rawIndices: Uint32Array, toleranceMm = WELD_TOLERANCE_MM) {
    const { vertMap, weldedVertexCount, weldedPositions } = weldVerticesSpatial(
      rawPositions,
      toleranceMm,
    )

    const rawTriCount = Math.floor(rawIndices.length / 3)
    const cleanTris = new Uint32Array(rawTriCount * 3)
    let triCount = 0

    for (let t = 0; t < rawTriCount; t++) {
      const a = vertMap[rawIndices[t * 3]]
      const b = vertMap[rawIndices[t * 3 + 1]]
      const c = vertMap[rawIndices[t * 3 + 2]]
      if (a === b || b === c || c === a) continue
      cleanTris[triCount * 3] = a
      cleanTris[triCount * 3 + 1] = b
      cleanTris[triCount * 3 + 2] = c
      triCount++
    }

    this.vertexCount = weldedVertexCount
    this.triCount = triCount
    this.positions = weldedPositions
    this.indices = cleanTris.subarray(0, triCount * 3).slice()
    this.normals = new Float32Array(weldedVertexCount * 3)
    this.locked = new Uint8Array(weldedVertexCount)

    this.tempMid = new Float32Array(weldedVertexCount * 3)
    this.tempNext = new Float32Array(weldedVertexCount * 3)
    this.activeMark = new Uint8Array(weldedVertexCount)
    this.normalDirtyMark = new Uint8Array(weldedVertexCount)

    // 1. 建立無向邊計數表（辨識開放邊界與 1-ring 鄰居）與頂點關聯三角形數
    const edgeStride = Math.max(weldedVertexCount + 1, 1)
    const edgeCounts = new Map<number, number>()
    const vTriDeg = new Int32Array(weldedVertexCount)

    const addEdge = (u: number, v: number) => {
      const a = u < v ? u : v
      const b = u < v ? v : u
      const key = a * edgeStride + b
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1)
    }

    for (let t = 0; t < triCount; t++) {
      const a = this.indices[t * 3]
      const b = this.indices[t * 3 + 1]
      const c = this.indices[t * 3 + 2]
      vTriDeg[a]++
      vTriDeg[b]++
      vTriDeg[c]++
      addEdge(a, b)
      addEdge(b, c)
      addEdge(c, a)
    }

    // 2. 鎖定所有開放邊界（count === 1）與非流形邊（count > 2）上的頂點，同時統計 1-ring 鄰居度數
    const vAdjDeg = new Int32Array(weldedVertexCount)
    for (const [key, count] of edgeCounts) {
      const a = Math.floor(key / edgeStride)
      const b = key - a * edgeStride
      vAdjDeg[a]++
      vAdjDeg[b]++
      if (count !== 2) {
        this.locked[a] = 1
        this.locked[b] = 1
      }
    }

    let lockedCnt = 0
    for (let v = 0; v < weldedVertexCount; v++) {
      if (this.locked[v] || vAdjDeg[v] === 0) {
        this.locked[v] = 1
        lockedCnt++
      }
    }
    this.lockedVertexCount = lockedCnt

    // 3. 組裝 1-ring 鄰接 CSR
    this.adjOffsets = new Int32Array(weldedVertexCount + 1)
    for (let v = 0; v < weldedVertexCount; v++) {
      this.adjOffsets[v + 1] = this.adjOffsets[v] + vAdjDeg[v]
    }
    this.adjNeighbors = new Int32Array(this.adjOffsets[weldedVertexCount])
    const adjCur = this.adjOffsets.slice(0, weldedVertexCount)
    for (const key of edgeCounts.keys()) {
      const a = Math.floor(key / edgeStride)
      const b = key - a * edgeStride
      this.adjNeighbors[adjCur[a]++] = b
      this.adjNeighbors[adjCur[b]++] = a
    }

    // 4. 組裝頂點關聯三角形 CSR
    this.vTriOffsets = new Int32Array(weldedVertexCount + 1)
    for (let v = 0; v < weldedVertexCount; v++) {
      this.vTriOffsets[v + 1] = this.vTriOffsets[v] + vTriDeg[v]
    }
    this.vTriList = new Int32Array(this.vTriOffsets[weldedVertexCount])
    const triCur = this.vTriOffsets.slice(0, weldedVertexCount)
    for (let t = 0; t < triCount; t++) {
      const a = this.indices[t * 3]
      const b = this.indices[t * 3 + 1]
      const c = this.indices[t * 3 + 2]
      this.vTriList[triCur[a]++] = t
      this.vTriList[triCur[b]++] = t
      this.vTriList[triCur[c]++] = t
    }

    // 5. 計算初始全體頂點平滑法線
    this.recomputeAllNormals()
  }

  /**
   * 開始一筆新的塗抹筆劃：
   * 落筆前先以 `new Float32Array(this.positions)` 深拷貝快照存入 undoStack。
   */
  beginStroke(): void {
    if (this.strokeOpen) {
      this.endStroke()
    }
    this.undoStack.push(new Float32Array(this.positions))
    if (this.undoStack.length > MAX_UNDO_STROKES) {
      this.undoStack.shift()
    }
    this.strokeOpen = true
    this.strokeModified = false
    this.lastDabCenter = null
  }

  /**
   * 結束目前筆劃；若本筆未修改任何頂點則將落筆前存入之快照彈出，
   * 回傳本筆劃是否有實際修改頂點。
   */
  endStroke(): boolean {
    if (!this.strokeOpen) return false
    this.strokeOpen = false
    this.lastDabCenter = null

    if (!this.strokeModified) {
      this.undoStack.pop()
      return false
    }
    this.strokeModified = false
    return true
  }

  /** 復原上一筆平滑筆劃：彈出快照並以 `.set()` 寫回 weldedPositions */
  undo(): boolean {
    if (this.strokeOpen) {
      this.endStroke()
    }
    const snapshot = this.undoStack.pop()
    if (!snapshot) return false

    this.positions.set(snapshot)
    this.recomputeAllNormals()
    return true
  }

  undoCount(): number {
    if (this.strokeOpen && !this.strokeModified) {
      return Math.max(0, this.undoStack.length - 1)
    }
    return this.undoStack.length
  }

  hasChanges(): boolean {
    return this.undoCount() > 0
  }

  /**
   * 查詢筆刷半徑內、未被鎖定且法線同向之頂點索引與餘弦衰減權重（供 3D 即時高亮預覽使用）。
   * 結果寫入呼叫端提供的陣列以避免每幀 GC。
   */
  queryAffectedVertices(
    center: readonly [number, number, number],
    hitNormal: readonly [number, number, number],
    radiusMm: number,
    candidateVertices: readonly number[] | undefined,
    outVerts: number[],
    outWeights: number[],
  ): number {
    outVerts.length = 0
    outWeights.length = 0

    const cx = center[0]
    const cy = center[1]
    const cz = center[2]
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) {
      return 0
    }

    const radius = Math.max(0.5, Number.isFinite(radiusMm) ? radiusMm : 8)
    const r2 = radius * radius

    const hnx = hitNormal[0]
    const hny = hitNormal[1]
    const hnz = hitNormal[2]
    const hLen =
      Number.isFinite(hnx) && Number.isFinite(hny) && Number.isFinite(hnz)
        ? Math.hypot(hnx, hny, hnz)
        : 0
    const useNormalFilter = hLen > 1e-6
    const nfx = useNormalFilter ? hnx / hLen : 0
    const nfy = useNormalFilter ? hny / hLen : 0
    const nfz = useNormalFilter ? hnz / hLen : 0

    const pos = this.positions
    const nrm = this.normals
    const locked = this.locked
    const activeMark = this.activeMark

    const testVertex = (v: number) => {
      if (v < 0 || v >= this.vertexCount) return
      if (activeMark[v] || locked[v]) return
      const vx = pos[v * 3]
      const vy = pos[v * 3 + 1]
      const vz = pos[v * 3 + 2]
      if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) return

      const dx = vx - cx
      const dy = vy - cy
      const dz = vz - cz
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 >= r2) return

      if (useNormalFilter) {
        const vnx = nrm[v * 3]
        const vny = nrm[v * 3 + 1]
        const vnz = nrm[v * 3 + 2]
        if (!Number.isFinite(vnx) || !Number.isFinite(vny) || !Number.isFinite(vnz)) return
        const dot = vnx * nfx + vny * nfy + vnz * nfz
        if (dot <= SMOOTH_NORMAL_MIN_DOT) return
      }

      const t = Math.sqrt(d2) / radius
      const weight = 0.5 * (1 + Math.cos(Math.PI * t))
      if (!Number.isFinite(weight) || weight <= 1e-4) return

      activeMark[v] = 1
      outVerts.push(v)
      outWeights.push(weight)
    }

    if (candidateVertices && candidateVertices.length > 0) {
      for (let i = 0; i < candidateVertices.length; i++) {
        testVertex(candidateVertices[i])
      }
    } else {
      for (let v = 0; v < this.vertexCount; v++) {
        testVertex(v)
      }
    }

    for (let i = 0; i < outVerts.length; i++) {
      activeMark[outVerts[i]] = 0
    }
    return outVerts.length
  }

  /**
   * 對筆刷範圍內的未鎖定同向頂點執行一次安全化局部平滑（Taubin 或標準拉普拉斯）：
   * - 步距節流：與上次觸發點 3D 距離需 > max(0.5, radius * 0.25)
   * - 法線朝向過濾：頂點法線與擊中面法線點積 > 0.25（約夾角 < 75°）
   * - 位移上限 Clamp：單次位移不超過周圍平均邊長 × 0.25，並防護 NaN / Infinity
   * 回傳實際移動的頂點數量。
   */
  applyDab(opts: SmoothDabOptions): number {
    const cx = opts.center[0]
    const cy = opts.center[1]
    const cz = opts.center[2]
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) {
      return 0
    }

    const radius = Math.max(0.5, Number.isFinite(opts.radiusMm) ? opts.radiusMm : 8)
    const r2 = radius * radius

    // 步距節流（Stroke Spacing）：拖曳過程中僅當與上次觸發點 3D 距離超過門檻才執行
    if (this.strokeOpen && this.lastDabCenter !== null) {
      const minSpacing = Math.max(0.5, radius * 0.25)
      const sdx = cx - this.lastDabCenter[0]
      const sdy = cy - this.lastDabCenter[1]
      const sdz = cz - this.lastDabCenter[2]
      if (sdx * sdx + sdy * sdy + sdz * sdz <= minSpacing * minSpacing) {
        return 0
      }
    }

    const strength = Math.max(
      0.1,
      Math.min(1.0, (Number.isFinite(opts.strengthPercent) ? opts.strengthPercent : 40) / 100),
    )
    const hnx = opts.hitNormal[0]
    const hny = opts.hitNormal[1]
    const hnz = opts.hitNormal[2]
    const hLen =
      Number.isFinite(hnx) && Number.isFinite(hny) && Number.isFinite(hnz)
        ? Math.hypot(hnx, hny, hnz)
        : 0
    const useNormalFilter = hLen > 1e-6
    const nfx = useNormalFilter ? hnx / hLen : 0
    const nfy = useNormalFilter ? hny / hLen : 0
    const nfz = useNormalFilter ? hnz / hLen : 0

    const pos = this.positions
    const nrm = this.normals
    const locked = this.locked
    const activeMark = this.activeMark

    // 1. 收集筆刷球體內的未鎖定且同向頂點（dot > 0.25）與餘弦衰減權重
    const affectedVerts: number[] = []
    const affectedWeights: number[] = []

    const testVertex = (v: number) => {
      if (v < 0 || v >= this.vertexCount) return
      if (activeMark[v] || locked[v]) return
      const vx = pos[v * 3]
      const vy = pos[v * 3 + 1]
      const vz = pos[v * 3 + 2]
      if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) return

      const dx = vx - cx
      const dy = vy - cy
      const dz = vz - cz
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 >= r2) return

      if (useNormalFilter) {
        const vnx = nrm[v * 3]
        const vny = nrm[v * 3 + 1]
        const vnz = nrm[v * 3 + 2]
        if (!Number.isFinite(vnx) || !Number.isFinite(vny) || !Number.isFinite(vnz)) return
        const dot = vnx * nfx + vny * nfy + vnz * nfz
        if (dot <= SMOOTH_NORMAL_MIN_DOT) return
      }

      const t = Math.sqrt(d2) / radius
      const weight = 0.5 * (1 + Math.cos(Math.PI * t))
      if (!Number.isFinite(weight) || weight <= 1e-4) return

      activeMark[v] = 1
      affectedVerts.push(v)
      affectedWeights.push(weight)
    }

    if (opts.candidateVertices && opts.candidateVertices.length > 0) {
      const cands = opts.candidateVertices
      for (let i = 0; i < cands.length; i++) {
        testVertex(cands[i])
      }
    } else if (opts.candidateTriangles && opts.candidateTriangles.length > 0) {
      const idx = this.indices
      const cands = opts.candidateTriangles
      for (let i = 0; i < cands.length; i++) {
        const tri = cands[i]
        if (tri < 0 || tri >= this.triCount) continue
        const base = tri * 3
        testVertex(idx[base])
        testVertex(idx[base + 1])
        testVertex(idx[base + 2])
      }
    } else {
      for (let v = 0; v < this.vertexCount; v++) {
        testVertex(v)
      }
    }

    const count = affectedVerts.length
    if (count === 0) return 0

    // 記錄本次觸發點以供步距節流比對
    if (this.strokeOpen) {
      this.lastDabCenter = [cx, cy, cz]
    }

    // 2. Pass 1：正向拉普拉斯平滑（λ = 0.33 * strength），同時計算各頂點單次最大允許位移（0.25 × 平均邊長）
    const adjOffsets = this.adjOffsets
    const adjNeighbors = this.adjNeighbors
    const tempMid = this.tempMid
    const tempNext = this.tempNext
    const lambdaBase = TAUBIN_LAMBDA * strength
    const maxDisps = new Float32Array(count)

    for (let i = 0; i < count; i++) {
      const v = affectedVerts[i]
      const vx = pos[v * 3]
      const vy = pos[v * 3 + 1]
      const vz = pos[v * 3 + 2]
      const start = adjOffsets[v]
      const end = adjOffsets[v + 1]

      let sx = 0
      let sy = 0
      let sz = 0
      let edgeLenSum = 0
      let validDeg = 0

      for (let p = start; p < end; p++) {
        const nb = adjNeighbors[p]
        const nbx = pos[nb * 3]
        const nby = pos[nb * 3 + 1]
        const nbz = pos[nb * 3 + 2]
        if (!Number.isFinite(nbx) || !Number.isFinite(nby) || !Number.isFinite(nbz)) continue
        sx += nbx
        sy += nby
        sz += nbz
        edgeLenSum += Math.hypot(nbx - vx, nby - vy, nbz - vz)
        validDeg++
      }

      if (validDeg <= 0) {
        tempMid[v * 3] = vx
        tempMid[v * 3 + 1] = vy
        tempMid[v * 3 + 2] = vz
        maxDisps[i] = 0
        continue
      }

      const invDeg = 1 / validDeg
      const avgEdgeLen = edgeLenSum * invDeg
      const maxDisp = Number.isFinite(avgEdgeLen) && avgEdgeLen > 0 ? avgEdgeLen * MAX_DISP_EDGE_RATIO : 0
      maxDisps[i] = maxDisp

      const factor = lambdaBase * affectedWeights[i]
      let dx = factor * (sx * invDeg - vx)
      let dy = factor * (sy * invDeg - vy)
      let dz = factor * (sz * invDeg - vz)

      if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) || maxDisp <= 0) {
        tempMid[v * 3] = vx
        tempMid[v * 3 + 1] = vy
        tempMid[v * 3 + 2] = vz
        continue
      }

      const disp = Math.hypot(dx, dy, dz)
      if (disp > maxDisp && disp > 1e-12) {
        const scale = maxDisp / disp
        dx *= scale
        dy *= scale
        dz *= scale
      }

      tempMid[v * 3] = vx + dx
      tempMid[v * 3 + 1] = vy + dy
      tempMid[v * 3 + 2] = vz + dz
    }

    // 3. Pass 2（防縮水 Taubin 模式）：反向微量膨脹（μ = -0.34 * strength），並嚴格 Clamp 總位移量
    let movedCount = 0
    if (opts.taubin) {
      const muBase = TAUBIN_MU * strength
      for (let i = 0; i < count; i++) {
        const v = affectedVerts[i]
        const vx = pos[v * 3]
        const vy = pos[v * 3 + 1]
        const vz = pos[v * 3 + 2]
        const mx = tempMid[v * 3]
        const my = tempMid[v * 3 + 1]
        const mz = tempMid[v * 3 + 2]
        const maxDisp = maxDisps[i]

        if (maxDisp <= 0 || !Number.isFinite(mx) || !Number.isFinite(my) || !Number.isFinite(mz)) {
          tempNext[v * 3] = vx
          tempNext[v * 3 + 1] = vy
          tempNext[v * 3 + 2] = vz
          continue
        }

        const start = adjOffsets[v]
        const end = adjOffsets[v + 1]
        let sx = 0
        let sy = 0
        let sz = 0
        let validDeg = 0

        for (let p = start; p < end; p++) {
          const nb = adjNeighbors[p]
          const nbx = activeMark[nb] ? tempMid[nb * 3] : pos[nb * 3]
          const nby = activeMark[nb] ? tempMid[nb * 3 + 1] : pos[nb * 3 + 1]
          const nbz = activeMark[nb] ? tempMid[nb * 3 + 2] : pos[nb * 3 + 2]
          if (!Number.isFinite(nbx) || !Number.isFinite(nby) || !Number.isFinite(nbz)) continue
          sx += nbx
          sy += nby
          sz += nbz
          validDeg++
        }

        if (validDeg <= 0) {
          tempNext[v * 3] = mx
          tempNext[v * 3 + 1] = my
          tempNext[v * 3 + 2] = mz
          continue
        }

        const invDeg = 1 / validDeg
        const factor = muBase * affectedWeights[i]
        let nx = mx + factor * (sx * invDeg - mx)
        let ny = my + factor * (sy * invDeg - my)
        let nz = mz + factor * (sz * invDeg - mz)

        if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
          tempNext[v * 3] = vx
          tempNext[v * 3 + 1] = vy
          tempNext[v * 3 + 2] = vz
          continue
        }

        // 限制相對原點之單次總位移不超過周圍平均邊長的 0.25 倍
        const tdx = nx - vx
        const tdy = ny - vy
        const tdz = nz - vz
        const totalDisp = Math.hypot(tdx, tdy, tdz)
        if (totalDisp > maxDisp && totalDisp > 1e-12) {
          const scale = maxDisp / totalDisp
          nx = vx + tdx * scale
          ny = vy + tdy * scale
          nz = vz + tdz * scale
        }

        tempNext[v * 3] = nx
        tempNext[v * 3 + 1] = ny
        tempNext[v * 3 + 2] = nz
      }

      for (let i = 0; i < count; i++) {
        const v = affectedVerts[i]
        activeMark[v] = 0
        const nx = tempNext[v * 3]
        const ny = tempNext[v * 3 + 1]
        const nz = tempNext[v * 3 + 2]
        if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) continue
        if (nx !== pos[v * 3] || ny !== pos[v * 3 + 1] || nz !== pos[v * 3 + 2]) {
          pos[v * 3] = nx
          pos[v * 3 + 1] = ny
          pos[v * 3 + 2] = nz
          movedCount++
        }
      }
    } else {
      for (let i = 0; i < count; i++) {
        const v = affectedVerts[i]
        activeMark[v] = 0
        const nx = tempMid[v * 3]
        const ny = tempMid[v * 3 + 1]
        const nz = tempMid[v * 3 + 2]
        if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) continue
        if (nx !== pos[v * 3] || ny !== pos[v * 3 + 1] || nz !== pos[v * 3 + 2]) {
          pos[v * 3] = nx
          pos[v * 3 + 1] = ny
          pos[v * 3 + 2] = nz
          movedCount++
        }
      }
    }

    if (movedCount > 0) {
      if (this.strokeOpen) {
        this.strokeModified = true
      }
      this.recomputeNormalsAround(affectedVerts)
    }

    return movedCount
  }

  /** 將目前平滑後的網格套用模型 4×4 World Matrix，轉回世界座標以匯出 Binary STL */
  exportWorldMesh(worldMatrixElements: ArrayLike<number>): {
    positions: Float32Array
    indices: Uint32Array
  } {
    const m = worldMatrixElements
    const out = new Float32Array(this.positions.length)
    const src = this.positions
    for (let i = 0; i < this.vertexCount; i++) {
      const x = src[i * 3]
      const y = src[i * 3 + 1]
      const z = src[i * 3 + 2]
      out[i * 3] = m[0] * x + m[4] * y + m[8] * z + m[12]
      out[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
      out[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
    }
    return {
      positions: out,
      indices: this.indices.slice(),
    }
  }

  private recomputeAllNormals(): void {
    const pos = this.positions
    const idx = this.indices
    const nrm = this.normals
    nrm.fill(0)

    for (let t = 0; t < this.triCount; t++) {
      const a = idx[t * 3]
      const b = idx[t * 3 + 1]
      const c = idx[t * 3 + 2]
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2]
      const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az
      const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az
      const nx = uy * vz - uz * vy
      const ny = uz * vx - ux * vz
      const nz = ux * vy - uy * vx
      nrm[a * 3] += nx; nrm[a * 3 + 1] += ny; nrm[a * 3 + 2] += nz
      nrm[b * 3] += nx; nrm[b * 3 + 1] += ny; nrm[b * 3 + 2] += nz
      nrm[c * 3] += nx; nrm[c * 3 + 1] += ny; nrm[c * 3 + 2] += nz
    }

    for (let v = 0; v < this.vertexCount; v++) {
      const nx = nrm[v * 3]
      const ny = nrm[v * 3 + 1]
      const nz = nrm[v * 3 + 2]
      const len = Math.hypot(nx, ny, nz)
      if (len > 1e-12 && Number.isFinite(len)) {
        nrm[v * 3] = nx / len
        nrm[v * 3 + 1] = ny / len
        nrm[v * 3 + 2] = nz / len
      } else {
        nrm[v * 3] = 0
        nrm[v * 3 + 1] = 0
        nrm[v * 3 + 2] = 1
      }
    }
  }

  private recomputeNormalsAround(verts: ArrayLike<number>): void {
    const dirtyMark = this.normalDirtyMark
    const dirtyList: number[] = []
    const adjOffsets = this.adjOffsets
    const adjNeighbors = this.adjNeighbors

    for (let i = 0; i < verts.length; i++) {
      const v = verts[i]
      if (!dirtyMark[v]) {
        dirtyMark[v] = 1
        dirtyList.push(v)
      }
      const start = adjOffsets[v]
      const end = adjOffsets[v + 1]
      for (let p = start; p < end; p++) {
        const nb = adjNeighbors[p]
        if (!dirtyMark[nb]) {
          dirtyMark[nb] = 1
          dirtyList.push(nb)
        }
      }
    }

    const pos = this.positions
    const idx = this.indices
    const nrm = this.normals
    const vTriOffsets = this.vTriOffsets
    const vTriList = this.vTriList

    for (let i = 0; i < dirtyList.length; i++) {
      const v = dirtyList[i]
      dirtyMark[v] = 0
      const start = vTriOffsets[v]
      const end = vTriOffsets[v + 1]
      let snx = 0
      let sny = 0
      let snz = 0

      for (let p = start; p < end; p++) {
        const t = vTriList[p]
        const a = idx[t * 3]
        const b = idx[t * 3 + 1]
        const c = idx[t * 3 + 2]
        const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2]
        const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az
        const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az
        snx += uy * vz - uz * vy
        sny += uz * vx - ux * vz
        snz += ux * vy - uy * vx
      }

      const len = Math.hypot(snx, sny, snz)
      if (len > 1e-12 && Number.isFinite(len)) {
        nrm[v * 3] = snx / len
        nrm[v * 3 + 1] = sny / len
        nrm[v * 3 + 2] = snz / len
      } else {
        nrm[v * 3] = 0
        nrm[v * 3 + 1] = 0
        nrm[v * 3 + 2] = 1
      }
    }
  }
}
