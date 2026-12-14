// SPDX-License-Identifier: AGPL-3.0-only
// Composite PNG snapshot utility for the 3D Precision Measure viewport:
// renders the latest WebGL frame onto an offscreen 2D canvas and draws all
// visible 3D-projected measurement & Quick Measure HTML labels on top.

import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { t } from '../i18n'
import { leaderEdgePoint } from './labelDrag'

const LEADER_THRESHOLD_PX = 12

interface LabelLine {
  text: string
  role: 'title' | 'value' | 'note'
  color: string
  font: string
  lineHeight: number
}

interface ProjectedLabel {
  cx: number
  cy: number
  anchorX: number
  anchorY: number
  isDragged: boolean
  ndcZ: number
  lines: LabelLine[]
  accentColor: string | null
  isStageLabel: boolean
  isCompact: boolean
}

function isObjectVisibleInHierarchy(obj: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj
  while (cur) {
    if (!cur.visible) return false
    cur = cur.parent
  }
  return true
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5)
  ctx.beginPath()
  ctx.moveTo(x + rad, y)
  ctx.arcTo(x + w, y, x + w, y + h, rad)
  ctx.arcTo(x + w, y + h, x, y + h, rad)
  ctx.arcTo(x, y + h, x, y, rad)
  ctx.arcTo(x, y, x + w, y, rad)
  ctx.closePath()
}

function collectLabelLines(el: HTMLElement, dark: boolean): LabelLine[] {
  const lines: LabelLine[] = []
  const fallbackInk = dark ? '#F3F4F6' : '#18181B'
  const fallbackDim = dark ? '#9CA3AF' : '#6B7280'

  for (const child of Array.from(el.children)) {
    if (!(child instanceof HTMLElement)) continue
    const text = child.textContent?.trim()
    if (!text) continue
    const cs = window.getComputedStyle(child)
    if (cs.display === 'none' || cs.visibility === 'hidden') continue

    if (child.classList.contains('label-title')) {
      lines.push({
        text,
        role: 'title',
        color: cs.color || fallbackDim,
        font: '600 9.5px "Barlow Semi Condensed", "Barlow", "Microsoft JhengHei", system-ui, sans-serif',
        lineHeight: 13,
      })
    } else if (child.classList.contains('label-value')) {
      const compact = el.classList.contains('qm-compact')
      lines.push({
        text,
        role: 'value',
        color: cs.color || fallbackInk,
        font: compact
          ? '700 10.5px "B612 Mono", "Microsoft JhengHei", ui-monospace, monospace'
          : '700 11.5px "B612 Mono", "Microsoft JhengHei", ui-monospace, monospace',
        lineHeight: compact ? 14 : 16,
      })
    } else {
      lines.push({
        text,
        role: 'note',
        color: cs.color || fallbackDim,
        font: '500 9.5px "B612 Mono", "Barlow", "Microsoft JhengHei", system-ui, sans-serif',
        lineHeight: 13,
      })
    }
  }

  if (lines.length === 0) {
    const raw = el.textContent?.trim()
    if (raw) {
      lines.push({
        text: raw,
        role: 'value',
        color: fallbackInk,
        font: '700 11px "B612 Mono", "Microsoft JhengHei", ui-monospace, monospace',
        lineHeight: 15,
      })
    }
  }
  return lines
}

export interface SnapshotContext {
  scene: THREE.Scene
  camera: THREE.Camera
  webglCanvas: HTMLCanvasElement
  container: HTMLElement
  cssWidth: number
  cssHeight: number
  renderLatestFrame: () => void
}

/**
 * Renders the latest 3D frame and composites all visible measurement and
 * Quick Measure CSS2D labels onto an offscreen 2D canvas, returning a PNG Blob.
 */
export async function captureMeasureSnapshot(ctxInfo: SnapshotContext): Promise<Blob> {
  const { scene, camera, webglCanvas, container, cssWidth, cssHeight, renderLatestFrame } = ctxInfo

  // Synchronously render WebGL + gizmo + CSS2D labels so drawing buffer is fresh
  renderLatestFrame()

  const pixelW = Math.max(1, webglCanvas.width)
  const pixelH = Math.max(1, webglCanvas.height)
  const logicalW = Math.max(1, cssWidth || webglCanvas.clientWidth || pixelW)
  const logicalH = Math.max(1, cssHeight || webglCanvas.clientHeight || pixelH)

  const out = document.createElement('canvas')
  out.width = pixelW
  out.height = pixelH
  const ctx = out.getContext('2d')
  if (!ctx) throw new Error(t('ui.snapshot.noCanvas'))

  // 1. Draw the 3D WebGL canvas
  ctx.drawImage(webglCanvas, 0, 0, pixelW, pixelH)

  // 2. Composite visible 3D-projected labels
  if (!container.classList.contains('nolabels')) {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark'
    const canvasRect = webglCanvas.getBoundingClientRect()
    camera.updateMatrixWorld(true)

    const worldPos = new THREE.Vector3()
    const projected: ProjectedLabel[] = []

    scene.traverse((obj) => {
      if (!(obj instanceof CSS2DObject)) return
      if (!isObjectVisibleInHierarchy(obj)) return
      const el = obj.element
      if (!(el instanceof HTMLElement)) return
      if (!el.classList.contains('viewport-label')) return
      if (el.classList.contains('cut-away')) return
      if (el.classList.contains('grip-field')) return

      const cs = window.getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return

      obj.getWorldPosition(worldPos)
      worldPos.project(camera)
      if (!Number.isFinite(worldPos.x) || !Number.isFinite(worldPos.y) || worldPos.z < -1 || worldPos.z > 1) {
        return
      }

      const anchorX = (worldPos.x * 0.5 + 0.5) * logicalW
      const anchorY = (-worldPos.y * 0.5 + 0.5) * logicalH
      let cx = anchorX
      let cy = anchorY

      // Match spreadLabels and user drag screen-space offset when element is live in the DOM
      if (el.isConnected && canvasRect.width > 0 && canvasRect.height > 0) {
        const r = el.getBoundingClientRect()
        if (r.width > 0 && r.height > 0) {
          cx = r.left - canvasRect.left + r.width * 0.5
          cy = r.top - canvasRect.top + r.height * 0.5
        }
      }

      if (cx < -220 || cx > logicalW + 220 || cy < -120 || cy > logicalH + 120) return

      const lines = collectLabelLines(el, dark)
      if (lines.length === 0) return

      const accent = el.classList.contains('quick-measure-label')
        ? el.style.getPropertyValue('--qm-accent').trim() || null
        : null

      projected.push({
        cx,
        cy,
        anchorX,
        anchorY,
        isDragged: el.dataset.dragged === '1',
        ndcZ: worldPos.z,
        lines,
        accentColor: accent,
        isStageLabel: el.classList.contains('stage-label'),
        isCompact: el.classList.contains('qm-compact'),
      })
    })

    // Draw far-to-near so closer labels remain cleanly readable on top
    projected.sort((a, b) => b.ndcZ - a.ndcZ)

    ctx.save()
    ctx.scale(pixelW / logicalW, pixelH / logicalH)

    for (const item of projected) {
      const padX = item.isCompact ? 6 : 8
      const padY = item.isCompact ? 3 : 4
      const accentBarW = item.accentColor ? 3 : 0
      const lineGap = 1

      let maxW = 0
      let totalH = 0
      for (let i = 0; i < item.lines.length; i++) {
        const line = item.lines[i]
        ctx.font = line.font
        const w = ctx.measureText(line.text).width
        if (w > maxW) maxW = w
        totalH += line.lineHeight + (i > 0 ? lineGap : 0)
      }

      const boxW = Math.ceil(maxW + padX * 2 + accentBarW)
      const boxH = Math.ceil(totalH + padY * 2)
      const left = Math.round(item.cx - boxW * 0.5)
      const top = Math.round(item.cy - boxH * 0.5)

      // Draw leader line + anchor dot when label was dragged away from its 3D anchor
      if (item.isDragged) {
        const dist = Math.hypot(item.cx - item.anchorX, item.cy - item.anchorY)
        if (dist > LEADER_THRESHOLD_PX) {
          const edge = leaderEdgePoint(
            item.anchorX,
            item.anchorY,
            item.cx,
            item.cy,
            boxW * 0.5,
            boxH * 0.5,
          )
          ctx.save()
          ctx.strokeStyle = dark ? 'rgba(226, 232, 240, 0.55)' : 'rgba(24, 24, 27, 0.45)'
          ctx.lineWidth = 1.25
          ctx.setLineDash([4, 3])
          ctx.beginPath()
          ctx.moveTo(item.anchorX, item.anchorY)
          ctx.lineTo(edge.x, edge.y)
          ctx.stroke()
          ctx.setLineDash([])
          ctx.fillStyle = dark ? 'rgba(226, 232, 240, 0.78)' : 'rgba(24, 24, 27, 0.65)'
          ctx.beginPath()
          ctx.arc(item.anchorX, item.anchorY, 3, 0, Math.PI * 2)
          ctx.fill()
          ctx.restore()
        }
      }

      ctx.save()
      if (!item.isStageLabel) {
        ctx.shadowColor = dark ? 'rgba(0, 0, 0, 0.48)' : 'rgba(0, 0, 0, 0.16)'
        ctx.shadowBlur = 5
        ctx.shadowOffsetY = 1
      }
      ctx.fillStyle = item.isStageLabel
        ? dark
          ? 'rgba(35, 36, 39, 0.78)'
          : 'rgba(255, 255, 255, 0.78)'
        : dark
          ? 'rgba(35, 36, 39, 0.94)'
          : 'rgba(255, 255, 255, 0.95)'
      roundRectPath(ctx, left, top, boxW, boxH, 4)
      ctx.fill()
      ctx.restore()

      if (!item.isStageLabel) {
        ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.14)'
        ctx.lineWidth = 1
        roundRectPath(ctx, left + 0.5, top + 0.5, boxW - 1, boxH - 1, 4)
        ctx.stroke()
      }

      if (item.accentColor) {
        ctx.save()
        roundRectPath(ctx, left, top, boxW, boxH, 4)
        ctx.clip()
        ctx.fillStyle = item.accentColor
        ctx.fillRect(left, top, accentBarW, boxH)
        ctx.restore()
      }

      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      let y = top + padY
      const textCenterX = left + accentBarW + (boxW - accentBarW) * 0.5
      for (let i = 0; i < item.lines.length; i++) {
        const line = item.lines[i]
        ctx.font = line.font
        ctx.fillStyle = line.color
        ctx.fillText(line.text, textCenterX, y + line.lineHeight * 0.5)
        y += line.lineHeight + lineGap
      }
    }

    ctx.restore()
  }

  return new Promise<Blob>((resolve, reject) => {
    out.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error(t('ui.snapshot.encodeFailed')))),
      'image/png',
    )
  })
}
