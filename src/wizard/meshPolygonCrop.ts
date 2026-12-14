// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 1「多邊形裁切」純前端幾何演算法（獨立於 src/core/、Worker 與 DOM）
// 1. 螢幕空間 2D 多邊形投影判定（射線法 Point-in-Polygon ＋ 可選穿透／僅正面法線過濾）
// 2. 刪除目標三角形、頂點焊接與非流形清理（沿用 meshHoleRepair 工具函式）
// 3. 連通區塊分析自動清除懸浮碎渣（< 50 面或 < 主體 1%）
// 4. 可選針對本次裁切新產生之開放邊界迴路自動鋪面封口與平滑過渡

import { t } from '../i18n'
import {
  cleanMeshAfterDeletion,
  packRepairedMesh,
  traceBoundaryLoops,
  triangulateHoleAndFair,
  weldSourceMesh,
  type RepairSourceMesh,
  type WeldedMesh,
} from './meshHoleRepair'

export type PolygonCropDirection = 'delete-inside' | 'keep-inside'

export interface ScreenPoint2D {
  x: number
  y: number
}

export interface PolygonSelectionCamera {
  /** projectionMatrix * matrixWorldInverse（4x4 column-major） */
  viewProjectionMatrix: ArrayLike<number>
  /** 相機世界座標位置（透視相機使用） */
  cameraPositionWorld: [number, number, number]
  /** 相機世界座標視線方向（單位向量，由相機指向目標；正交相機使用） */
  cameraForwardWorld: [number, number, number]
  /** 是否為正交相機 */
  isOrthographic: boolean
  /** 畫布 CSS 寬度（px） */
  viewportWidth: number
  /** 畫布 CSS 高度（px） */
  viewportHeight: number
}

export interface PolygonSelectionOptions {
  direction: PolygonCropDirection
  /** true = 穿透選取（前後貫穿）；false = 僅選取法線朝向相機的正面三角形 */
  selectThrough: boolean
}

export interface PolygonCropOptions {
  /** 是否在裁切後自動清除懸浮碎渣（< 50 面或 < 主體 1%） */
  removeIslands: boolean
  /** 是否針對本次裁切新產生的切口自動封口並平滑過渡 */
  autoCap: boolean
  /** 自動封口時是否開啟曲面平滑過渡（預設 true） */
  smoothFill?: boolean
}

export interface PolygonCropResult {
  /** 裁切後世界座標頂點陣列（mm） */
  positions: Float32Array
  /** 裁切後三角形索引陣列（外法線 CCW） */
  indices: Uint32Array
  /** 裁切後總三角形數 */
  triangleCount: number
  /** 總計移除的三角形數（含選區刪除、非流形清理與碎渣清除） */
  removedTriangles: number
  /** 自動清除的懸浮碎塊數量 */
  removedIslands: number
  /** 自動封口填補的新切口迴路數 */
  filledLoops: number
  /** 自動封口新增的三角形數 */
  addedTriangles: number
  /** 裁切後仍留存的開放邊界迴路數 */
  remainingLoops: number
}

/** 4x4 column-major 矩陣相乘：out = A * B */
function multiplyMat4(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(16)
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]
    const b1 = b[col * 4 + 1]
    const b2 = b[col * 4 + 2]
    const b3 = b[col * 4 + 3]
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3
  }
  return out
}

function det3x3(m: ArrayLike<number>): number {
  const a = m[0], b = m[4], c = m[8]
  const d = m[1], e = m[5], f = m[9]
  const g = m[2], h = m[6], i = m[10]
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
}

/** 2D 射線法（Ray-Casting）判定點 (px, py) 是否落於多邊形內 */
export function pointInPolygon2D(
  px: number,
  py: number,
  polyX: Float64Array,
  polyY: Float64Array,
): boolean {
  const n = polyX.length
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polyX[i]
    const yi = polyY[i]
    const xj = polyX[j]
    const yj = polyY[j]
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/**
 * 螢幕空間 2D 多邊形投影選取：
 * 將模型各三角形重心投影至螢幕 2D 座標，搭配射線法與可選正面法線過濾，
 * 回傳「即將被刪除」的原始三角形索引集合。
 */
export function selectFacesInScreenPolygon(
  source: RepairSourceMesh,
  partWorldMatrix: ArrayLike<number>,
  camera: PolygonSelectionCamera,
  polygon: ReadonlyArray<ScreenPoint2D>,
  options: PolygonSelectionOptions,
): Set<number> {
  const selected = new Set<number>()
  if (polygon.length < 3) return selected
  const w = camera.viewportWidth
  const h = camera.viewportHeight
  if (w <= 0 || h <= 0) return selected

  const nPoly = polygon.length
  const polyX = new Float64Array(nPoly)
  const polyY = new Float64Array(nPoly)
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < nPoly; i++) {
    const x = polygon[i].x
    const y = polygon[i].y
    polyX[i] = x
    polyY[i] = y
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  const mvp = multiplyMat4(camera.viewProjectionMatrix, partWorldMatrix)
  const m0 = mvp[0], m1 = mvp[1], m3 = mvp[3]
  const m4 = mvp[4], m5 = mvp[5], m7 = mvp[7]
  const m8 = mvp[8], m9 = mvp[9], m11 = mvp[11]
  const m12 = mvp[12], m13 = mvp[13], m15 = mvp[15]

  const wm0 = partWorldMatrix[0], wm1 = partWorldMatrix[1], wm2 = partWorldMatrix[2]
  const wm4 = partWorldMatrix[4], wm5 = partWorldMatrix[5], wm6 = partWorldMatrix[6]
  const wm8 = partWorldMatrix[8], wm9 = partWorldMatrix[9], wm10 = partWorldMatrix[10]
  const wm12 = partWorldMatrix[12], wm13 = partWorldMatrix[13], wm14 = partWorldMatrix[14]
  const flipNormal = det3x3(partWorldMatrix) < 0 ? -1 : 1

  const camPx = camera.cameraPositionWorld[0]
  const camPy = camera.cameraPositionWorld[1]
  const camPz = camera.cameraPositionWorld[2]
  // 指向相機的單位向量（正交相機固定為 -forward）
  const orthoToCamX = -camera.cameraForwardWorld[0]
  const orthoToCamY = -camera.cameraForwardWorld[1]
  const orthoToCamZ = -camera.cameraForwardWorld[2]

  const pos = source.positions
  const idx = source.indices
  const triCount = Math.floor(idx.length / 3)
  const halfW = w * 0.5
  const halfH = h * 0.5
  const deleteInside = options.direction === 'delete-inside'
  const selectThrough = options.selectThrough

  for (let t = 0; t < triCount; t++) {
    const i0 = idx[t * 3] * 3
    const i1 = idx[t * 3 + 1] * 3
    const i2 = idx[t * 3 + 2] * 3

    const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2]
    const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2]
    const cx = pos[i2], cy = pos[i2 + 1], cz = pos[i2 + 2]

    // 三角形局部重心
    const mx = (ax + bx + cx) / 3
    const my = (ay + by + cy) / 3
    const mz = (az + bz + cz) / 3

    // 投影至螢幕 2D 座標
    const clipW = m3 * mx + m7 * my + m11 * mz + m15
    let inside = false
    if (clipW > 1e-6) {
      const invW = 1 / clipW
      const ndcX = (m0 * mx + m4 * my + m8 * mz + m12) * invW
      const ndcY = (m1 * mx + m5 * my + m9 * mz + m13) * invW
      const sx = (ndcX + 1) * halfW
      const sy = (1 - ndcY) * halfH
      if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
        inside = pointInPolygon2D(sx, sy, polyX, polyY)
      }
    }

    let matched = inside
    if (matched && !selectThrough) {
      // 計算局部法向量並轉為世界法向量
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
      const lnx = (e1y * e2z - e1z * e2y) * flipNormal
      const lny = (e1z * e2x - e1x * e2z) * flipNormal
      const lnz = (e1x * e2y - e1y * e2x) * flipNormal
      const wnx = wm0 * lnx + wm4 * lny + wm8 * lnz
      const wny = wm1 * lnx + wm5 * lny + wm9 * lnz
      const wnz = wm2 * lnx + wm6 * lny + wm10 * lnz

      let dot: number
      if (camera.isOrthographic) {
        dot = wnx * orthoToCamX + wny * orthoToCamY + wnz * orthoToCamZ
      } else {
        const wmx = wm0 * mx + wm4 * my + wm8 * mz + wm12
        const wmy = wm1 * mx + wm5 * my + wm9 * mz + wm13
        const wmz = wm2 * mx + wm6 * my + wm10 * mz + wm14
        dot = wnx * (camPx - wmx) + wny * (camPy - wmy) + wnz * (camPz - wmz)
      }
      if (dot <= 0) matched = false
    }

    if (deleteInside ? matched : !matched) {
      selected.add(t)
    }
  }

  return selected
}

/**
 * 連通區塊分析並移除懸浮碎塊：
 * 移除面數小於 `max(50, floor(最大主體面數 * 1%))` 的獨立連通碎塊（保留最大主體）。
 */
function removeFloatingIslands(mesh: WeldedMesh): number {
  const triCount = mesh.ta.length
  const stride = mesh.vx.length + 1
  // 建立無向邊 -> 三角形清單鄰接表
  const edgeMap = new Map<number, number[]>()
  const addEdge = (u: number, v: number, t: number) => {
    const key = u < v ? u * stride + v : v * stride + u
    let list = edgeMap.get(key)
    if (!list) {
      list = [t]
      edgeMap.set(key, list)
    } else {
      list.push(t)
    }
  }

  for (let t = 0; t < triCount; t++) {
    if (!mesh.alive[t]) continue
    const a = mesh.ta[t]
    const b = mesh.tb[t]
    const c = mesh.tc[t]
    addEdge(a, b, t)
    addEdge(b, c, t)
    addEdge(c, a, t)
  }

  const visited = new Uint8Array(triCount)
  const components: number[][] = []
  let maxCompSize = 0
  let maxCompIdx = -1

  for (let start = 0; start < triCount; start++) {
    if (!mesh.alive[start] || visited[start]) continue
    const comp: number[] = []
    const queue: number[] = [start]
    visited[start] = 1
    let head = 0

    while (head < queue.length) {
      const cur = queue[head++]
      comp.push(cur)
      const a = mesh.ta[cur]
      const b = mesh.tb[cur]
      const c = mesh.tc[cur]
      const edges: [number, number][] = [
        [a, b],
        [b, c],
        [c, a],
      ]
      for (let e = 0; e < 3; e++) {
        const u = edges[e][0]
        const v = edges[e][1]
        const key = u < v ? u * stride + v : v * stride + u
        const neighbors = edgeMap.get(key)
        if (!neighbors) continue
        for (let k = 0; k < neighbors.length; k++) {
          const nb = neighbors[k]
          if (!visited[nb] && mesh.alive[nb]) {
            visited[nb] = 1
            queue.push(nb)
          }
        }
      }
    }

    if (comp.length > maxCompSize) {
      maxCompSize = comp.length
      maxCompIdx = components.length
    }
    components.push(comp)
  }

  if (components.length <= 1) return 0

  const minKeep = Math.max(50, Math.floor(maxCompSize * 0.01))
  let removedIslands = 0
  for (let i = 0; i < components.length; i++) {
    if (i === maxCompIdx) continue
    const comp = components[i]
    if (comp.length < minKeep) {
      for (let k = 0; k < comp.length; k++) {
        mesh.alive[comp[k]] = 0
      }
      removedIslands++
    }
  }

  return removedIslands
}

/**
 * 執行多邊形裁切：
 * 1. 焊接頂點並刪除目標三角形。
 * 2. 執行非流形懸掛邊與蝴蝶結頂點清理。
 * 3. 若開啟 removeIslands，移除獨立小於 50 面（或小於主體 1%）之懸浮碎渣。
 * 4. 若開啟 autoCap，僅針對本次裁切新產生的開放邊界迴路呼叫既有補洞與平滑過渡函式自動封口。
 */
export function runPolygonCrop(
  source: RepairSourceMesh,
  facesToDelete: ReadonlySet<number>,
  worldMatrix: ArrayLike<number> | null,
  options: PolygonCropOptions,
): PolygonCropResult {
  if (facesToDelete.size === 0) {
    throw new Error(t('wiz.crop.errNoSelection'))
  }

  const mesh = weldSourceMesh(source, worldMatrix)
  const initialAliveCount = mesh.ta.length
  const vCount = mesh.vx.length
  const touchedVerts = new Uint8Array(vCount)

  let deletedCount = 0
  for (const origFace of facesToDelete) {
    if (origFace < 0 || origFace >= mesh.origToWelded.length) continue
    const wt = mesh.origToWelded[origFace]
    if (wt < 0 || !mesh.alive[wt]) continue
    mesh.alive[wt] = 0
    touchedVerts[mesh.ta[wt]] = 1
    touchedVerts[mesh.tb[wt]] = 1
    touchedVerts[mesh.tc[wt]] = 1
    deletedCount++
  }

  if (deletedCount === 0) {
    throw new Error(t('wiz.crop.errNoValidTris'))
  }

  // 清理非流形懸掛邊、孤立單片與蝴蝶結頂點
  cleanMeshAfterDeletion(mesh, touchedVerts, null)

  // 可選：連通區塊分析，清除懸浮碎渣
  const removedIslands = options.removeIslands ? removeFloatingIslands(mesh) : 0

  // 確認至少還保留有效三角形
  let aliveAfter = 0
  for (let t = 0; t < mesh.ta.length; t++) {
    if (mesh.alive[t]) aliveAfter++
  }
  if (aliveAfter === 0) {
    throw new Error(t('wiz.crop.errDeletesWholeModel'))
  }

  const addedTris: [number, number, number][] = []
  let filledLoops = 0
  let remainingLoops = 0

  if (options.autoCap) {
    const smoothFill = options.smoothFill ?? true
    const postScan = traceBoundaryLoops(mesh)
    for (const loop of postScan.loops) {
      // 僅封閉本次裁切新產生的切口，避免誤封原本保留開放的大底面
      const isFromCrop = loop.vertices.some((v) => touchedVerts[v] === 1)
      if (!isFromCrop) {
        remainingLoops++
        continue
      }
      const patch = triangulateHoleAndFair(mesh, loop.vertices, loop.directedEdges, smoothFill)
      if (patch.length > 0) {
        for (let i = 0; i < patch.length; i++) addedTris.push(patch[i])
        filledLoops++
      } else {
        remainingLoops++
      }
    }
  } else {
    remainingLoops = traceBoundaryLoops(mesh).loops.length
  }

  const removedTriangles = Math.max(0, initialAliveCount - aliveAfter)
  const packed = packRepairedMesh(mesh, addedTris)

  return {
    ...packed,
    removedTriangles,
    removedIslands,
    filledLoops,
    addedTriangles: addedTris.length,
    remainingLoops,
  }
}
