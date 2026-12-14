// SPDX-License-Identifier: AGPL-3.0-only
// Draggable 3D measurement labels with SVG leader lines pointing back to the
// original 3D projected anchor. Left-drag offsets a label without orbiting the
// viewport; double-click resets its offset to zero.

const LEADER_THRESHOLD_PX = 12
const SVG_NS = 'http://www.w3.org/2000/svg'

export interface LabelOffset {
  dx: number
  dy: number
}

function parseAnchorFromTransform(transform: string): { x: number; y: number } | null {
  const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*$/.exec(transform)
  if (!m) return null
  const x = parseFloat(m[1])
  const y = parseFloat(m[2])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

/** Stable key for persisting a label's user drag offset across overlay rebuilds. */
function keyOfLabel(el: HTMLElement): string {
  if (el.dataset.dragKey) return el.dataset.dragKey
  const title = el.querySelector('.label-title')?.textContent?.trim() ?? ''
  const value = el.querySelector('.label-value')?.textContent?.trim() ?? ''
  return `${el.className}|${title}|${value}`
}

/**
 * Ray-box intersection from box center (cx, cy) toward anchor (ax, ay) on a
 * rectangle of half-size (hw, hh). Returns the point on the box edge.
 */
export function leaderEdgePoint(
  ax: number,
  ay: number,
  cx: number,
  cy: number,
  hw: number,
  hh: number,
): { x: number; y: number } {
  const vx = ax - cx
  const vy = ay - cy
  const tx = Math.abs(vx) > 1e-6 ? hw / Math.abs(vx) : Infinity
  const ty = Math.abs(vy) > 1e-6 ? hh / Math.abs(vy) : Infinity
  const t = Math.min(tx, ty, 1)
  return { x: cx + vx * t, y: cy + vy * t }
}

/** Strictly limit dragging and leader lines to dimension / tolerance / Quick Measure labels. */
function isDraggableLabel(el: HTMLElement): boolean {
  if (!el.classList.contains('viewport-label') || !el.classList.contains('draggable-label')) return false
  if (el.classList.contains('element-label') || el.classList.contains('stage-label')) return false
  return el.classList.contains('distance-label') || el.classList.contains('quick-measure-label')
}

export class LabelDragManager {
  private offsets = new Map<string, LabelOffset>()
  private svg: SVGSVGElement
  private dragging: {
    el: HTMLElement
    key: string
    startX: number
    startY: number
    baseDx: number
    baseDy: number
  } | null = null

  private onPointerDownBound: (e: PointerEvent) => void
  private onPointerMoveBound: (e: PointerEvent) => void
  private onPointerUpBound: (e: PointerEvent) => void
  private onDblClickBound: (e: MouseEvent) => void

  constructor(
    private container: HTMLElement,
    private labelDom: HTMLElement,
    private onReset?: () => void,
  ) {
    this.svg = document.createElementNS(SVG_NS, 'svg')
    this.svg.setAttribute('class', 'label-leader-svg')
    this.svg.setAttribute('aria-hidden', 'true')
    this.container.insertBefore(this.svg, this.labelDom)

    this.onPointerDownBound = (e) => this.handlePointerDown(e)
    this.onPointerMoveBound = (e) => this.handlePointerMove(e)
    this.onPointerUpBound = () => this.handlePointerUp()
    this.onDblClickBound = (e) => this.handleDblClick(e)

    this.labelDom.addEventListener('pointerdown', this.onPointerDownBound)
    this.labelDom.addEventListener('dblclick', this.onDblClickBound)
  }

  private findDraggable(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) return null
    if (target.closest('button, input, textarea, select, a')) return null
    const el = target.closest<HTMLElement>('.viewport-label.draggable-label')
    if (!el || !this.labelDom.contains(el) || !isDraggableLabel(el)) return null
    return el
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
    const el = this.findDraggable(e.target)
    if (!el) return

    e.stopPropagation()
    e.preventDefault()

    const key = keyOfLabel(el)
    const cur = this.offsets.get(key)
    const baseDx = cur ? cur.dx : 0
    const baseDy = cur ? cur.dy : parseFloat(el.style.top || '0') || 0

    el.classList.add('is-dragging')
    this.dragging = {
      el,
      key,
      startX: e.clientX,
      startY: e.clientY,
      baseDx,
      baseDy,
    }

    window.addEventListener('pointermove', this.onPointerMoveBound)
    window.addEventListener('pointerup', this.onPointerUpBound)
    window.addEventListener('pointercancel', this.onPointerUpBound)
  }

  private handlePointerMove(e: PointerEvent): void {
    const d = this.dragging
    if (!d) return
    e.stopPropagation()

    const dx = Math.round(d.baseDx + (e.clientX - d.startX))
    const dy = Math.round(d.baseDy + (e.clientY - d.startY))
    this.offsets.set(d.key, { dx, dy })
    d.el.dataset.dragged = '1'
    d.el.style.left = `${dx}px`
    d.el.style.top = `${dy}px`
    this.redrawLeaders()
  }

  private handlePointerUp(): void {
    const d = this.dragging
    if (!d) return
    d.el.classList.remove('is-dragging')
    this.dragging = null
    window.removeEventListener('pointermove', this.onPointerMoveBound)
    window.removeEventListener('pointerup', this.onPointerUpBound)
    window.removeEventListener('pointercancel', this.onPointerUpBound)
    this.redrawLeaders()
  }

  private handleDblClick(e: MouseEvent): void {
    const el = this.findDraggable(e.target)
    if (!el) return
    e.stopPropagation()
    e.preventDefault()

    const key = keyOfLabel(el)
    if (this.offsets.delete(key)) {
      delete el.dataset.dragged
      el.style.left = ''
      el.style.top = ''
      this.onReset?.()
      this.redrawLeaders()
    }
  }

  /**
   * Apply persisted drag offsets to all draggable labels (must run after
   * CSS2DRenderer.render and spreadLabels) and redraw SVG leader lines.
   */
  sync(): void {
    if (this.container.classList.contains('nolabels')) {
      this.clearSvg()
      return
    }
    const els = this.labelDom.querySelectorAll<HTMLElement>('.viewport-label.draggable-label')
    for (const el of els) {
      if (!isDraggableLabel(el)) continue
      const key = keyOfLabel(el)
      const off = this.offsets.get(key)
      if (off) {
        el.dataset.dragged = '1'
        el.style.left = `${off.dx}px`
        el.style.top = `${off.dy}px`
      } else {
        if (el.dataset.dragged) {
          delete el.dataset.dragged
          el.style.left = ''
        }
      }
    }
    this.redrawLeaders()
  }

  private clearSvg(): void {
    while (this.svg.firstChild) this.svg.removeChild(this.svg.firstChild)
  }

  private redrawLeaders(): void {
    this.clearSvg()
    if (this.container.classList.contains('nolabels')) return
    if (this.offsets.size === 0) return

    const els = this.labelDom.querySelectorAll<HTMLElement>('.viewport-label.draggable-label')
    for (const el of els) {
      if (!isDraggableLabel(el)) continue
      if (el.dataset.dragged !== '1') continue
      if (el.style.display === 'none' || el.classList.contains('cut-away')) continue

      const key = keyOfLabel(el)
      const off = this.offsets.get(key)
      if (!off) continue

      const dist = Math.hypot(off.dx, off.dy)
      if (dist <= LEADER_THRESHOLD_PX) continue

      const anchor = parseAnchorFromTransform(el.style.transform)
      if (!anchor) continue

      const cx = anchor.x + off.dx
      const cy = anchor.y + off.dy
      const hw = el.offsetWidth * 0.5
      const hh = el.offsetHeight * 0.5
      const edge = leaderEdgePoint(anchor.x, anchor.y, cx, cy, hw, hh)

      const line = document.createElementNS(SVG_NS, 'line')
      line.setAttribute('x1', anchor.x.toFixed(1))
      line.setAttribute('y1', anchor.y.toFixed(1))
      line.setAttribute('x2', edge.x.toFixed(1))
      line.setAttribute('y2', edge.y.toFixed(1))
      line.setAttribute('class', 'label-leader-line')
      this.svg.appendChild(line)

      const dot = document.createElementNS(SVG_NS, 'circle')
      dot.setAttribute('cx', anchor.x.toFixed(1))
      dot.setAttribute('cy', anchor.y.toFixed(1))
      dot.setAttribute('r', '3')
      dot.setAttribute('class', 'label-leader-dot')
      this.svg.appendChild(dot)
    }
  }

  dispose(): void {
    this.handlePointerUp()
    this.labelDom.removeEventListener('pointerdown', this.onPointerDownBound)
    this.labelDom.removeEventListener('dblclick', this.onDblClickBound)
    this.svg.remove()
  }
}
