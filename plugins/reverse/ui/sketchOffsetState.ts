// SPDX-License-Identifier: AGPL-3.0-only
// Shared frontend UI state and pure 2D preview/commit helpers for 2D Sketch
// Offset mode so the bottom bar, radial menu guard, keyboard Esc handler, and
// 2D sheet live preview stay in sync without touching core or workers.

import { create } from 'zustand'
import type { FlatFit, Vec2 } from '../../../src/core/flat/types'
import { addEntity, cloneSketch, type Sketch, type SketchArc, type SketchCircle, type SketchLine } from '../core/sketch'
import { useReverse } from '../state/reStore'

export interface SketchOffsetState {
  active: boolean
  distMm: number
  setActive: (active: boolean) => void
  setDistMm: (distMm: number) => void
  exit: () => void
}

export const useSketchOffset = create<SketchOffsetState>((set) => ({
  active: false,
  distMm: 2,
  setActive: (active) => set({ active }),
  setDistMm: (distMm) => set({ distMm }),
  exit: () => set({ active: false }),
}))

interface OffsetLineSeg {
  srcId: number
  srcA: Vec2
  srcB: Vec2
  a: Vec2
  b: Vec2
  dir: Vec2
}

type OffsetEntitySpec =
  | Omit<SketchLine, 'id'>
  | Omit<SketchCircle, 'id'>
  | Omit<SketchArc, 'id'>

const PT_TOL = 1e-2

function samePt(p: Vec2, q: Vec2): boolean {
  return Math.hypot(p[0] - q[0], p[1] - q[1]) <= PT_TOL
}

function intersectLines(p1: Vec2, d1: Vec2, p2: Vec2, d2: Vec2): Vec2 | null {
  const det = d1[0] * d2[1] - d1[1] * d2[0]
  if (Math.abs(det) < 1e-6) return null
  const dx = p2[0] - p1[0]
  const dy = p2[1] - p1[1]
  const t = (dx * d2[1] - dy * d2[0]) / det
  return [p1[0] + t * d1[0], p1[1] + t * d1[1]]
}

/** Compute miter-intersected offset entities for the selected lines, circles,
 *  and arcs without mutating the sketch. Shared by live preview and apply. */
export function computeOffsetEntities(
  sketch: Sketch,
  selection: readonly number[],
  distMm: number,
): OffsetEntitySpec[] {
  if (selection.length === 0 || !Number.isFinite(distMm) || Math.abs(distMm) < 1e-6) return []

  const selected = selection
    .map((id) => sketch.entities.find((e) => e.id === id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e))

  const lines: SketchLine[] = []
  const specs: OffsetEntitySpec[] = []

  for (const e of selected) {
    if (e.kind === 'line') {
      lines.push(e)
    } else if (e.kind === 'circle') {
      const r = e.r + distMm
      if (r > 0.05) {
        specs.push({ kind: 'circle', c: [e.c[0], e.c[1]], r })
      }
    } else if (e.kind === 'arc') {
      const r = e.r + distMm
      if (r > 0.05) {
        specs.push({ kind: 'arc', c: [e.c[0], e.c[1]], r, start: e.start, sweep: e.sweep })
      }
    }
  }

  if (lines.length > 0) {
    const segs: OffsetLineSeg[] = []
    for (const l of lines) {
      const dx = l.b[0] - l.a[0]
      const dy = l.b[1] - l.a[1]
      const len = Math.hypot(dx, dy)
      if (len < 1e-6) continue
      const ux = dx / len
      const uy = dy / len
      const nx = -uy
      const ny = ux
      segs.push({
        srcId: l.id,
        srcA: l.a,
        srcB: l.b,
        a: [l.a[0] + nx * distMm, l.a[1] + ny * distMm],
        b: [l.b[0] + nx * distMm, l.b[1] + ny * distMm],
        dir: [ux, uy],
      })
    }

    // Miter shared vertices between selected lines so offset corners stay connected.
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const s1 = segs[i]
        const s2 = segs[j]
        const pairs: [Vec2, Vec2, 'a' | 'b', 'a' | 'b'][] = [
          [s1.srcA, s2.srcA, 'a', 'a'],
          [s1.srcA, s2.srcB, 'a', 'b'],
          [s1.srcB, s2.srcA, 'b', 'a'],
          [s1.srcB, s2.srcB, 'b', 'b'],
        ]
        for (const [p1, p2, end1, end2] of pairs) {
          if (!samePt(p1, p2)) continue
          const corner = intersectLines(s1.a, s1.dir, s2.a, s2.dir)
          if (corner && Math.hypot(corner[0] - p1[0], corner[1] - p1[1]) < Math.abs(distMm) * 8 + 1) {
            s1[end1] = corner
            s2[end2] = corner
          }
        }
      }
    }

    for (const seg of segs) {
      if (Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]) > 1e-4) {
        specs.push({ kind: 'line', a: seg.a, b: seg.b })
      }
    }
  }

  return specs
}

/** Build FlatFit preview primitives for the 2D sheet draft layer. */
export function offsetPreviewFits(
  sketch: Sketch,
  selection: readonly number[],
  distMm: number,
): FlatFit[] {
  const specs = computeOffsetEntities(sketch, selection, distMm)
  const fits: FlatFit[] = []
  for (const s of specs) {
    if (s.kind === 'line') {
      const dx = s.b[0] - s.a[0]
      const dy = s.b[1] - s.a[1]
      const length = Math.hypot(dx, dy)
      if (length < 1e-6) continue
      fits.push({
        kind: 'line',
        center: [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2],
        dir: [dx / length, dy / length],
        length,
        sigma: 0,
        usedPoints: 0,
      })
    } else if (s.kind === 'circle') {
      fits.push({ kind: 'circle', center: s.c, radius: s.r, sigma: 0, usedPoints: 0 })
    } else if (s.kind === 'arc') {
      fits.push({ kind: 'arc', center: s.c, radius: s.r, start: s.start, sweep: s.sweep, sigma: 0, usedPoints: 0 })
    }
  }
  return fits
}

/** Offset the currently selected sketch lines, circles, and arcs by `distMm`.
 *  Returns the count of newly created entities. */
export function applySketchOffset(distMm: number): number {
  const re = useReverse.getState()
  const draft = re.sketchDraft
  if (!draft || draft.selection.length === 0) return 0

  const specs = computeOffsetEntities(draft.sketch, draft.selection, distMm)
  if (specs.length === 0) return 0

  const next = cloneSketch(draft.sketch)
  for (const spec of specs) {
    addEntity(next, spec)
  }
  re.setSketch(next)
  return specs.length
}
