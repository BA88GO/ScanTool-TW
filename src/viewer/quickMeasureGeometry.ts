// SPDX-License-Identifier: AGPL-3.0-only
// Pure frontend Three.js geometry helpers for Quick Measure:
// 1. Local surface plane fitting around a raycast hit (BVH shapecast + normal angle filter)
// 2. Triangle mesh total surface area and signed volume calculation

import * as THREE from 'three'
import { INTERSECTED, NOT_INTERSECTED } from 'three-mesh-bvh'
import type { PickHit } from './SceneManager'
import type { QuickPlaneData, QuickVec3 } from '../state/quickMeasureStore'

/** Maximum angle between neighbor triangle normal and hit normal (25 deg). */
const LOCAL_PLANE_MIN_DOT = Math.cos((25 * Math.PI) / 180)

export interface MeshVolumeAreaStats {
  areaMm2: number
  areaCm2: number
  volumeMm3: number
  volumeCm3: number
  triangleCount: number
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/**
 * Fits a local plane around a raycast hit on the scan mesh by collecting
 * nearby triangles within ~2.5% of the bounding-box diagonal whose normals
 * are within 25° of the hit normal (preventing bleeding across sharp edges).
 */
export function fitLocalPlaneFromHit(
  scanGeo: THREE.BufferGeometry | null,
  scanMesh: { positions: Float32Array; indices: Uint32Array } | null,
  hit: PickHit,
  modelRadius: number,
): QuickPlaneData {
  const hitN = new THREE.Vector3(hit.normal[0], hit.normal[1], hit.normal[2])
  if (hitN.lengthSq() < 1e-12) {
    hitN.set(0, 0, 1)
  } else {
    hitN.normalize()
  }

  // modelRadius is half the bounding-box diagonal; 2.5% of full diagonal = 0.05 * modelRadius
  const safeR = Math.max(modelRadius, 1)
  const sampleRadius = clamp(safeR * 0.05, 0.4, Math.max(2.0, safeR * 0.14))
  const patchSize = clamp(sampleRadius * 2.2, Math.min(2.5, safeR * 0.06), Math.max(5.0, safeR * 0.22))

  if (!scanGeo || !scanMesh) {
    return {
      origin: [hit.point[0], hit.point[1], hit.point[2]],
      normal: [hitN.x, hitN.y, hitN.z],
      patchSize,
    }
  }

  const r2 = sampleRadius * sampleRadius
  const centre = new THREE.Vector3(hit.point[0], hit.point[1], hit.point[2])
  const sumN = new THREE.Vector3()
  const sumC = new THREE.Vector3()
  let sumArea = 0

  const bvh = (
    scanGeo as THREE.BufferGeometry & {
      boundsTree?: {
        shapecast: (cb: {
          intersectsBounds: (box: THREE.Box3) => number
          intersectsTriangle: (tri: THREE.Triangle, triIndex: number) => boolean
        }) => void
      }
    }
  ).boundsTree

  if (bvh) {
    const sphere = new THREE.Sphere(centre, sampleRadius)
    const near = new THREE.Vector3()
    const e1 = new THREE.Vector3()
    const e2 = new THREE.Vector3()

    bvh.shapecast({
      intersectsBounds: (box) => (sphere.intersectsBox(box) ? INTERSECTED : NOT_INTERSECTED),
      intersectsTriangle: (tri) => {
        tri.closestPointToPoint(centre, near)
        if (near.distanceToSquared(centre) > r2) return false
        e1.subVectors(tri.b, tri.a)
        e2.subVectors(tri.c, tri.a)
        e1.cross(e2)
        const twiceArea = e1.length()
        if (twiceArea <= 1e-12) return false
        if (e1.dot(hitN) < LOCAL_PLANE_MIN_DOT * twiceArea) return false
        sumN.add(e1)
        const area = twiceArea * 0.5
        sumArea += area
        sumC.x += ((tri.a.x + tri.b.x + tri.c.x) / 3) * area
        sumC.y += ((tri.a.y + tri.b.y + tri.c.y) / 3) * area
        sumC.z += ((tri.a.z + tri.b.z + tri.c.z) / 3) * area
        return false
      },
    })
  } else {
    const pos = scanMesh.positions
    const idx = scanMesh.indices
    const totalTris = Math.floor(idx.length / 3)
    const cx = centre.x
    const cy = centre.y
    const cz = centre.z
    const hnx = hitN.x
    const hny = hitN.y
    const hnz = hitN.z

    for (let t = 0; t < totalTris; t++) {
      const ia = idx[t * 3] * 3
      const ib = idx[t * 3 + 1] * 3
      const ic = idx[t * 3 + 2] * 3
      const mx = (pos[ia] + pos[ib] + pos[ic]) / 3
      const my = (pos[ia + 1] + pos[ib + 1] + pos[ic + 1]) / 3
      const mz = (pos[ia + 2] + pos[ib + 2] + pos[ic + 2]) / 3
      const dx = mx - cx
      const dy = my - cy
      const dz = mz - cz
      if (dx * dx + dy * dy + dz * dz > r2) continue

      const ux = pos[ib] - pos[ia]
      const uy = pos[ib + 1] - pos[ia + 1]
      const uz = pos[ib + 2] - pos[ia + 2]
      const vx = pos[ic] - pos[ia]
      const vy = pos[ic + 1] - pos[ia + 1]
      const vz = pos[ic + 2] - pos[ia + 2]
      const nx = uy * vz - uz * vy
      const ny = uz * vx - ux * vz
      const nz = ux * vy - uy * vx
      const twiceArea = Math.hypot(nx, ny, nz)
      if (twiceArea <= 1e-12) continue
      if ((nx * hnx + ny * hny + nz * hnz) / twiceArea < LOCAL_PLANE_MIN_DOT) continue
      sumN.x += nx
      sumN.y += ny
      sumN.z += nz
      const area = twiceArea * 0.5
      sumArea += area
      sumC.x += mx * area
      sumC.y += my * area
      sumC.z += mz * area
    }
  }

  const normal = sumN.lengthSq() > 1e-12 ? sumN.normalize() : hitN
  let origin: QuickVec3 = [hit.point[0], hit.point[1], hit.point[2]]

  if (sumArea > 1e-12) {
    const centroid = sumC.divideScalar(sumArea)
    // Project the clicked point onto the fitted plane so the visual patch sits
    // right where the user clicked while lying on the exact fitted plane.
    const signedOffset = centre.clone().sub(centroid).dot(normal)
    const snapped = centre.clone().addScaledVector(normal, -signedOffset)
    origin = [snapped.x, snapped.y, snapped.z]
  }

  return {
    origin,
    normal: [normal.x, normal.y, normal.z],
    patchSize,
  }
}

/**
 * Computes total surface area (mm² / cm²) and signed triangle-mesh volume
 * (mm³ / cm³) directly from the Three.js BufferGeometry on the main thread.
 */
export function computeMeshVolumeAndArea(geometry: THREE.BufferGeometry | null): MeshVolumeAreaStats | null {
  if (!geometry) return null
  const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!posAttr || posAttr.count < 3) return null

  const pos = posAttr.array as Float32Array
  const idxAttr = geometry.getIndex()
  const idx = idxAttr ? (idxAttr.array as Uint16Array | Uint32Array) : null
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(posAttr.count / 3)
  if (triCount <= 0) return null

  // Shift coordinates by the first vertex to avoid floating-point cancellation
  // when the mesh is far from the world origin.
  const firstIdx = idx ? idx[0] * 3 : 0
  const ox = pos[firstIdx]
  const oy = pos[firstIdx + 1]
  const oz = pos[firstIdx + 2]

  let areaSum = 0
  let signedVol6 = 0

  for (let t = 0; t < triCount; t++) {
    const ia = (idx ? idx[t * 3] : t * 3) * 3
    const ib = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3
    const ic = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3

    const ax = pos[ia] - ox
    const ay = pos[ia + 1] - oy
    const az = pos[ia + 2] - oz

    const bx = pos[ib] - ox
    const by = pos[ib + 1] - oy
    const bz = pos[ib + 2] - oz

    const cx = pos[ic] - ox
    const cy = pos[ic + 1] - oy
    const cz = pos[ic + 2] - oz

    // Surface area: 0.5 * |(b - a) x (c - a)|
    const e1x = bx - ax
    const e1y = by - ay
    const e1z = bz - az
    const e2x = cx - ax
    const e2y = cy - ay
    const e2z = cz - az

    const crx = e1y * e2z - e1z * e2y
    const cry = e1z * e2x - e1x * e2z
    const crz = e1x * e2y - e1y * e2x
    areaSum += 0.5 * Math.hypot(crx, cry, crz)

    // Signed tetrahedron volume * 6: a · (b x c)
    const bcx = by * cz - bz * cy
    const bcy = bz * cx - bx * cz
    const bcz = bx * cy - by * cx
    signedVol6 += ax * bcx + ay * bcy + az * bcz
  }

  const volumeMm3 = Math.abs(signedVol6) / 6.0
  return {
    areaMm2: areaSum,
    areaCm2: areaSum / 100.0,
    volumeMm3,
    volumeCm3: volumeMm3 / 1000.0,
    triangleCount: triCount,
  }
}
