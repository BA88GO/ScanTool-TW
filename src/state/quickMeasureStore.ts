// SPDX-License-Identifier: AGPL-3.0-only
// Frontend state store for Quick Measure tools (2-point distance, 3-point angle,
// continuous perimeter, point-to-plane distance, plane-to-plane angle, and mesh volume/area)
// in the 3D Precision Measure workspace.

import { create } from 'zustand'
import type { MeshVolumeAreaStats } from '../viewer/quickMeasureGeometry'
import { t } from '../i18n'

export type QuickMeasureMode =
  | 'distance'
  | 'angle'
  | 'perimeter'
  | 'pointToPlane'
  | 'planeAngle'
  | null

export type QuickVec3 = [number, number, number]

export interface QuickPlaneData {
  origin: QuickVec3
  normal: QuickVec3
  patchSize: number
}

export const QUICK_MEASURE_PALETTE = [
  '#00E5FF',
  '#FF9100',
  '#FFEA00',
  '#FF4081',
  '#B388FF',
  '#69F0AE',
] as const

export interface QuickDistanceItem {
  id: number
  kind: 'distance'
  color: string
  p1: QuickVec3
  p2: QuickVec3
}

export interface QuickAngleItem {
  id: number
  kind: 'angle'
  color: string
  a: QuickVec3
  b: QuickVec3
  c: QuickVec3
}

export interface QuickPerimeterItem {
  id: number
  kind: 'perimeter'
  color: string
  points: QuickVec3[]
}

export interface QuickPointToPlaneItem {
  id: number
  kind: 'pointToPlane'
  color: string
  point: QuickVec3
  plane: QuickPlaneData
}

export interface QuickPlaneAngleItem {
  id: number
  kind: 'planeAngle'
  color: string
  plane1: QuickPlaneData
  plane2: QuickPlaneData
}

export type QuickMeasureItem =
  | QuickDistanceItem
  | QuickAngleItem
  | QuickPerimeterItem
  | QuickPointToPlaneItem
  | QuickPlaneAngleItem

interface QuickMeasureState {
  mode: QuickMeasureMode
  items: QuickMeasureItem[]
  draftPoints: QuickVec3[]
  draftPlanes: QuickPlaneData[]
  statsOpen: boolean
  meshStats: MeshVolumeAreaStats | null
  setMode: (mode: QuickMeasureMode) => void
  toggleMode: (mode: Exclude<QuickMeasureMode, null>) => void
  exitMode: () => void
  addDraftPoint: (p: QuickVec3) => void
  addDraftPlane: (plane: QuickPlaneData) => void
  finishPerimeter: () => boolean
  removeItem: (id: number) => void
  clearAll: () => void
  toggleStats: () => void
  setMeshStats: (stats: MeshVolumeAreaStats | null) => void
  transformAll: (
    transformPoint: (p: QuickVec3) => QuickVec3,
    transformNormal: (n: QuickVec3) => QuickVec3,
  ) => void
}

let nextQuickId = 1
let nextColorIdx = 0

function allocQuickColor(): string {
  const hex = QUICK_MEASURE_PALETTE[nextColorIdx % QUICK_MEASURE_PALETTE.length]
  nextColorIdx++
  return hex
}

export function peekNextQuickColor(): string {
  return QUICK_MEASURE_PALETTE[nextColorIdx % QUICK_MEASURE_PALETTE.length]
}

export const useQuickMeasure = create<QuickMeasureState>((set, get) => ({
  mode: null,
  items: [],
  draftPoints: [],
  draftPlanes: [],
  statsOpen: false,
  meshStats: null,

  setMode: (mode) => set({ mode, draftPoints: [], draftPlanes: [] }),

  toggleMode: (target) => {
    const cur = get().mode
    set({ mode: cur === target ? null : target, draftPoints: [], draftPlanes: [] })
  },

  exitMode: () => set({ mode: null, draftPoints: [], draftPlanes: [] }),

  addDraftPoint: (p) => {
    const { mode, draftPoints, items } = get()
    if (!mode) return
    const pt: QuickVec3 = [p[0], p[1], p[2]]
    if (mode === 'distance') {
      if (draftPoints.length === 0) {
        set({ draftPoints: [pt] })
      } else {
        const item: QuickDistanceItem = {
          id: nextQuickId++,
          kind: 'distance',
          color: allocQuickColor(),
          p1: draftPoints[0],
          p2: pt,
        }
        set({ items: [...items, item], draftPoints: [] })
      }
      return
    }
    if (mode === 'angle') {
      if (draftPoints.length < 2) {
        set({ draftPoints: [...draftPoints, pt] })
      } else {
        const item: QuickAngleItem = {
          id: nextQuickId++,
          kind: 'angle',
          color: allocQuickColor(),
          a: draftPoints[0],
          b: draftPoints[1],
          c: pt,
        }
        set({ items: [...items, item], draftPoints: [] })
      }
      return
    }
    if (mode === 'pointToPlane') {
      if (draftPoints.length === 0) {
        set({ draftPoints: [pt], draftPlanes: [] })
      }
      return
    }
    if (mode === 'perimeter') {
      // skip duplicate points right on top of the previous vertex
      const prev = draftPoints[draftPoints.length - 1]
      if (prev) {
        const dx = pt[0] - prev[0]
        const dy = pt[1] - prev[1]
        const dz = pt[2] - prev[2]
        if (dx * dx + dy * dy + dz * dz < 1e-6) return
      }
      set({ draftPoints: [...draftPoints, pt] })
    }
  },

  addDraftPlane: (plane) => {
    const { mode, draftPoints, draftPlanes, items } = get()
    const copy: QuickPlaneData = {
      origin: [plane.origin[0], plane.origin[1], plane.origin[2]],
      normal: [plane.normal[0], plane.normal[1], plane.normal[2]],
      patchSize: plane.patchSize,
    }
    if (mode === 'pointToPlane') {
      if (draftPoints.length === 0) return
      const item: QuickPointToPlaneItem = {
        id: nextQuickId++,
        kind: 'pointToPlane',
        color: allocQuickColor(),
        point: draftPoints[0],
        plane: copy,
      }
      set({ items: [...items, item], draftPoints: [], draftPlanes: [] })
      return
    }
    if (mode === 'planeAngle') {
      if (draftPlanes.length === 0) {
        set({ draftPlanes: [copy] })
      } else {
        const item: QuickPlaneAngleItem = {
          id: nextQuickId++,
          kind: 'planeAngle',
          color: allocQuickColor(),
          plane1: draftPlanes[0],
          plane2: copy,
        }
        set({ items: [...items, item], draftPlanes: [] })
      }
    }
  },

  finishPerimeter: () => {
    const { mode, draftPoints, items } = get()
    if (mode !== 'perimeter' || draftPoints.length < 2) return false
    const item: QuickPerimeterItem = {
      id: nextQuickId++,
      kind: 'perimeter',
      color: allocQuickColor(),
      points: [...draftPoints],
    }
    set({ items: [...items, item], draftPoints: [] })
    return true
  },

  removeItem: (id) =>
    set((s) => ({
      items: s.items.filter((it) => it.id !== id),
    })),

  clearAll: () => {
    nextColorIdx = 0
    set({ items: [], draftPoints: [], draftPlanes: [] })
  },

  toggleStats: () => set((s) => ({ statsOpen: !s.statsOpen })),

  setMeshStats: (stats) => set({ meshStats: stats }),

  transformAll: (transformPoint, transformNormal) => {
    const { items, draftPoints, draftPlanes } = get()
    if (items.length === 0 && draftPoints.length === 0 && draftPlanes.length === 0) return
    const xformPlane = (pl: QuickPlaneData): QuickPlaneData => ({
      origin: transformPoint(pl.origin),
      normal: transformNormal(pl.normal),
      patchSize: pl.patchSize,
    })
    const nextItems: QuickMeasureItem[] = items.map((it) => {
      if (it.kind === 'distance') return { ...it, p1: transformPoint(it.p1), p2: transformPoint(it.p2) }
      if (it.kind === 'angle') {
        return {
          ...it,
          a: transformPoint(it.a),
          b: transformPoint(it.b),
          c: transformPoint(it.c),
        }
      }
      if (it.kind === 'perimeter') return { ...it, points: it.points.map(transformPoint) }
      if (it.kind === 'pointToPlane') {
        return { ...it, point: transformPoint(it.point), plane: xformPlane(it.plane) }
      }
      return { ...it, plane1: xformPlane(it.plane1), plane2: xformPlane(it.plane2) }
    })
    set({
      items: nextItems,
      draftPoints: draftPoints.map(transformPoint),
      draftPlanes: draftPlanes.map(xformPlane),
    })
  },
}))

/** Hint text for the viewport top capsule bar while Quick Measure is active. */
export function quickMeasureHint(
  mode: QuickMeasureMode,
  draftCount: number,
  draftPlaneCount = 0,
): string | null {
  if (mode === 'distance') {
    if (draftCount === 0) return t('coord.qm.hintDist0')
    return t('coord.qm.hintDist1')
  }
  if (mode === 'angle') {
    if (draftCount === 0) return t('coord.qm.hintAngle0')
    if (draftCount === 1) return t('coord.qm.hintAngle1')
    return t('coord.qm.hintAngle2')
  }
  if (mode === 'perimeter') {
    if (draftCount < 2) return t('coord.qm.hintPeri0')
    return t('coord.qm.hintPeriN', { count: draftCount })
  }
  if (mode === 'pointToPlane') {
    if (draftCount === 0) return t('coord.qm.hintP2P0')
    return t('coord.qm.hintP2P1')
  }
  if (mode === 'planeAngle') {
    if (draftPlaneCount === 0) return t('coord.qm.hintPlaneAngle0')
    return t('coord.qm.hintPlaneAngle1')
  }
  return null
}
