// SPDX-License-Identifier: AGPL-3.0-only
// 獨立的「2D 剖面細修畫布（SectionEditorModal）」：
// 全畫面深色工業風 2D Canvas 編輯器，支援滾輪縮放、右鍵／中鍵／空白鍵平移，
// 左側提供 4 個新手修線工具（框選刪除、端點補線、簡化淨化、角度正交吸附），
// 右側整合「模組 2 智慧歸整」（公制標準孔偵測與一鍵歸整為 CIRCLE、孔距整數化微調對齊、
// 圓周陣列 BCD 偵測，以及紅黃綠擬合誤差著色與圖例）。

import { Component, useCallback, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from 'react'
import type { Section } from '../state/sectionModel'
import { usePrefs } from '../state/prefsStore'
import { useLength } from '../app/useUnits'
import {
  allocEntityId,
  arcSweep,
  autoBridgeSmallGaps,
  buildDxfLayerName,
  cloneEntities,
  computeBounds2D,
  distanceToEntity,
  entityIntersectsBox,
  extractSection2D,
  findConnectedComponentIds,
  findOpenEndpoints,
  removeShortFragments,
  sectionAxisInfo,
  simplifyAndRegularize,
  snapOrthogonal,
  type Section2DData,
  type SectionEntity2D,
  type Vec2D,
} from './sectionGeometry'
import {
  alignHoleDistances,
  analyzeSmartSnap,
  buildRawSectionReference,
  computeFittingDeviations,
  DEV_GREEN_MAX_MM,
  DEV_YELLOW_MAX_MM,
  snapHolesToMetricCircles,
  type HoleDistancePair,
} from './smartSnap'

export type EditorTool = 'delete' | 'bridge' | 'simplify' | 'ortho'

export interface SectionEditorModalProps {
  section: Section
  initialData: Section2DData
  onApply: (data: Section2DData) => void
  onClose: () => void
}

interface ViewState {
  /** 畫布中央對應的世界座標 X（mm） */
  cx: number
  /** 畫布中央對應的世界座標 Y（mm） */
  cy: number
  /** 縮放比例（px / mm） */
  scale: number
}

interface SnapPoint {
  id: string
  x: number
  y: number
  isOpen: boolean
}

interface BridgeAnchor {
  x: number
  y: number
  isOpen: boolean
  snapped: boolean
}

const MAX_UNDO = 50
const MIN_SCALE = 0.05
const MAX_SCALE = 2000
const SNAP_RADIUS_PX = 20

/** 驗證 2D 視角狀態是否為合法有限數值，防止 NaN / Infinity 導致畫布異常 */
function isValidView(v: ViewState): boolean {
  return (
    Number.isFinite(v.cx) &&
    Number.isFinite(v.cy) &&
    Number.isFinite(v.scale) &&
    v.scale >= MIN_SCALE &&
    v.scale <= MAX_SCALE
  )
}

interface ErrorBoundaryProps {
  sectionName: string
  onClose: () => void
  onReset: () => void
  children: ReactNode
}

interface ErrorBoundaryState {
  error: Error | null
}

/** 獨立防黑屏保護罩：攔截 2D 細修畫布內部未預期例外，避免影響主程式與已載入 3D 模型 */
export class SectionEditorErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[SectionEditorModal] 2D 細修畫布發生例外：', error, info.componentStack)
  }

  private handleRecover = () => {
    this.setState({ error: null })
    this.props.onReset()
  }

  render() {
    if (!this.state.error) return this.props.children

    const msg = this.state.error.message || '未知繪圖或互動錯誤'
    return (
      <div
        className="sec-ed-back"
        data-test="section-editor-error-boundary"
        role="dialog"
        aria-modal="true"
        aria-label={`2D 剖面細修畫布異常 — ${this.props.sectionName}`}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div
          className="sec-ed-modal"
          style={{
            maxWidth: 520,
            height: 'auto',
            minHeight: 0,
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>2D 剖面細修畫布發生異常</h2>
            <span className="sec-ed-badge">{this.props.sectionName}</span>
          </div>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: '#cbd5e1' }}>
            2D 細修畫布偵測到未預期的錯誤，已自動隔離以保護主視窗與已載入的 3D 模型資料。
          </p>
          <pre
            style={{
              margin: 0,
              padding: '10px 12px',
              background: '#0e1114',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              borderRadius: 4,
              color: '#f87171',
              fontSize: 12,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 140,
              overflow: 'auto',
            }}
          >
            {msg}
          </pre>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" onClick={this.props.onClose}>
              關閉畫布
            </button>
            <button
              type="button"
              className="primary"
              data-test="sec-ed-recover"
              onClick={this.handleRecover}
            >
              重設視角並恢復編輯
            </button>
          </div>
        </div>
      </div>
    )
  }
}

/** 選擇視覺清爽的十進位格線間距（1 / 2 / 5 * 10^k） */
function niceGridStep(minWorldStep: number): number {
  const safe = Math.max(minWorldStep, 1e-4)
  const exp = Math.floor(Math.log10(safe))
  const base = Math.pow(10, exp)
  const f = safe / base
  if (f <= 1) return base
  if (f <= 2) return 2 * base
  if (f <= 5) return 5 * base
  return 10 * base
}

/** 在畫布上繪製暗色工業圓角膠囊標籤 */
function drawCanvasPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  borderColor: string,
  textColor: string,
  bgColor = 'rgba(14, 17, 20, 0.90)',
) {
  ctx.save()
  ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace'
  const metrics = ctx.measureText(text)
  const padX = 6
  const h = 18
  const w = metrics.width + padX * 2
  const rx = x - w / 2
  const ry = y - h / 2
  ctx.fillStyle = bgColor
  ctx.strokeStyle = borderColor
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(rx, ry, w, h, 3)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = textColor
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x, y + 0.5)
  ctx.restore()
}

export function SectionEditorModal(props: SectionEditorModalProps) {
  const [resetKey, setResetKey] = useState(0)
  return (
    <SectionEditorErrorBoundary
      sectionName={props.section.name}
      onClose={props.onClose}
      onReset={() => setResetKey((k) => k + 1)}
    >
      <SectionEditorModalInner key={resetKey} {...props} />
    </SectionEditorErrorBoundary>
  )
}

const CANVAS_PALETTE = {
  light: {
    bg: '#F7F8FA',
    gridMinor: 'rgba(229, 231, 235, 0.72)',
    gridMajor: '#E5E7EB',
    axisX: '#CBD5E1',
    axisY: '#CBD5E1',
    lineDefault: '#1E6BFF',
    curveDefault: '#1557D6',
    deviation: { green: '#059669', yellow: '#D97706', red: '#DC2626' } as Record<'green' | 'yellow' | 'red', string>,
    openEndpoint: '#EA580C',
    openEndpointFill: 'rgba(234, 88, 12, 0.20)',
    openEndpointHover: '#C2410C',
    openEndpointDot: 'rgba(234, 88, 12, 0.85)',
    scaleStroke: '#6B7280',
    scaleText: '#18181B',
    holeText: '#18181B',
    pillBg: 'rgba(255, 255, 255, 0.92)',
    pillTextBcd: '#1E6BFF',
    pillTextOk: '#059669',
    pillTextWarn: '#D97706',
  },
  dark: {
    bg: '#18191B',
    gridMinor: 'rgba(42, 44, 48, 0.72)',
    gridMajor: '#2A2C30',
    axisX: 'rgba(220, 90, 90, 0.35)',
    axisY: 'rgba(90, 195, 125, 0.35)',
    lineDefault: '#2E7BFF',
    curveDefault: '#5C98FF',
    deviation: { green: '#10B981', yellow: '#F59E0B', red: '#EF4444' } as Record<'green' | 'yellow' | 'red', string>,
    openEndpoint: '#FB923C',
    openEndpointFill: 'rgba(251, 146, 60, 0.24)',
    openEndpointHover: '#FDBA74',
    openEndpointDot: 'rgba(251, 146, 60, 0.78)',
    scaleStroke: '#9CA3AF',
    scaleText: '#F3F4F6',
    holeText: '#F3F4F6',
    pillBg: 'rgba(35, 36, 39, 0.92)',
    pillTextBcd: '#93C5FD',
    pillTextOk: '#6EE7B7',
    pillTextWarn: '#FCD34D',
  },
}

function SectionEditorModalInner({ section, initialData, onApply, onClose }: SectionEditorModalProps) {
  const len = useLength()
  const dark = usePrefs((s) => s.dark)
  const layerName = useMemo(() => buildDxfLayerName(section), [section])
  const rawReference = useMemo(() => buildRawSectionReference(section), [section])

  const [entities, setEntities] = useState<SectionEntity2D[]>(() => cloneEntities(initialData.entities))
  const [undoStack, setUndoStack] = useState<SectionEntity2D[][]>([])
  const [tool, setTool] = useState<EditorTool>('delete')
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set())
  const [hoveredEntityId, setHoveredEntityId] = useState<number | null>(null)
  const [bridgeFirst, setBridgeFirst] = useState<BridgeAnchor | null>(null)
  const [hoveredSnap, setHoveredSnap] = useState<SnapPoint | null>(null)
  const [cursorWorld, setCursorWorld] = useState<Vec2D | null>(null)
  const [feedback, setFeedback] = useState<string>('可使用左側工具修線，或於右側執行公制標準孔、孔距與 BCD 智慧歸整。')

  // 工具參數（內部單位皆為 mm / 度）
  const [minFragmentMm, setMinFragmentMm] = useState(2.0)
  const [autoBridgeMm, setAutoBridgeMm] = useState(2.0)
  const [simplifyTolMm, setSimplifyTolMm] = useState(0.1)
  const [orthoAngleDeg, setOrthoAngleDeg] = useState(2.0)

  // 模組 2 智慧歸整與誤差著色狀態（擬合誤差著色預設開啟）
  const [showDeviation, setShowDeviation] = useState(true)
  const [showSmartAnnotations, setShowSmartAnnotations] = useState(true)
  const [uncheckedHoleIds, setUncheckedHoleIds] = useState<Record<string, true>>({})
  const [hoveredHoleId, setHoveredHoleId] = useState<string | null>(null)
  const [hoveredPairId, setHoveredPairId] = useState<string | null>(null)
  const [hoveredBcdId, setHoveredBcdId] = useState<string | null>(null)

  // 畫布與互動 ref
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [canvasSize, setCanvasSize] = useState({ width: 860, height: 600 })
  const [view, setView] = useState<ViewState>({ cx: 0, cy: 0, scale: 4 })
  const viewInitializedRef = useRef(false)
  const spaceHeldRef = useRef(false)
  const [spaceHeld, setSpaceHeld] = useState(false)

  // 拖曳狀態（平移或框選）
  const panRef = useRef<{
    startX: number
    startY: number
    origCx: number
    origCy: number
    button: number
    moved: boolean
  } | null>(null)
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const marqueeStartRef = useRef<{ x: number; y: number; shift: boolean } | null>(null)

  // 計算開放端點、全部線段端點、幾何統計、模組 2 智慧歸整偵測與擬合誤差著色
  const openEndpoints = useMemo(() => findOpenEndpoints(entities), [entities])
  const allSegmentEndpoints = useMemo<SnapPoint[]>(() => {
    const pts: SnapPoint[] = []
    for (const e of entities) {
      if (e.kind === 'line') {
        pts.push({ id: `v:${e.id}:1`, x: e.x1, y: e.y1, isOpen: false })
        pts.push({ id: `v:${e.id}:2`, x: e.x2, y: e.y2, isOpen: false })
      } else if (e.kind === 'arc') {
        pts.push({
          id: `v:${e.id}:1`,
          x: e.cx + e.r * Math.cos(e.startAngle),
          y: e.cy + e.r * Math.sin(e.startAngle),
          isOpen: false,
        })
        pts.push({
          id: `v:${e.id}:2`,
          x: e.cx + e.r * Math.cos(e.endAngle),
          y: e.cy + e.r * Math.sin(e.endAngle),
          isOpen: false,
        })
      }
    }
    return pts
  }, [entities])
  const smart = useMemo(() => analyzeSmartSnap(entities), [entities])
  const deviation = useMemo(
    () => (showDeviation ? computeFittingDeviations(entities, rawReference) : null),
    [showDeviation, entities, rawReference],
  )

  const counts = useMemo(() => {
    let lines = 0
    let arcs = 0
    let circles = 0
    for (const e of entities) {
      if (e.kind === 'line') lines++
      else if (e.kind === 'arc') arcs++
      else circles++
    }
    return { total: entities.length, lines, arcs, circles }
  }, [entities])

  // 可歸整之公制標準孔清單與勾選統計
  const actionableHoles = useMemo(
    () => smart.suggestedHoles.filter((h) => !h.alreadySnapped),
    [smart.suggestedHoles],
  )
  const checkedActionableHoles = useMemo(
    () => actionableHoles.filter((h) => !uncheckedHoleIds[h.id]),
    [actionableHoles, uncheckedHoleIds],
  )
  const unalignedPairs = useMemo(
    () => smart.distancePairs.filter((p) => !p.alreadyAligned),
    [smart.distancePairs],
  )

  /** 推進 Undo 堆疊並更新幾何實體 */
  const commitEntities = useCallback((next: SectionEntity2D[], message: string) => {
    setEntities((prev) => {
      setUndoStack((stack) => {
        const appended = [...stack, prev]
        return appended.length > MAX_UNDO ? appended.slice(appended.length - MAX_UNDO) : appended
      })
      return next
    })
    setSelectedIds(new Set())
    setBridgeFirst(null)
    setFeedback(message)
  }, [])

  const handleUndo = useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack
      const prev = stack[stack.length - 1]
      setEntities(prev)
      setSelectedIds(new Set())
      setBridgeFirst(null)
      setFeedback('已復原上一步操作。')
      return stack.slice(0, -1)
    })
  }, [])

  const handleResetRaw = () => {
    const raw = extractSection2D(section)
    setUncheckedHoleIds({})
    commitEntities(raw.entities, `已重設為原始剖面（${raw.entities.length} 條線段）。`)
  }

  /** 將畫布視角縮放對齊目前所有幾何 */
  const fitView = useCallback(
    (targetEntities?: readonly SectionEntity2D[], sizeOverride?: { width: number; height: number }) => {
      const list = targetEntities ?? entities
      const sz = sizeOverride ?? canvasSize
      const b = computeBounds2D(list)
      if (!b || sz.width <= 0 || sz.height <= 0) {
        setView({ cx: 0, cy: 0, scale: 4 })
        return
      }
      const w = Math.max(b.maxX - b.minX, 1)
      const h = Math.max(b.maxY - b.minY, 1)
      const pad = 0.82
      const rawScale = Math.min((sz.width * pad) / w, (sz.height * pad) / h)
      const next: ViewState = {
        cx: (b.minX + b.maxX) / 2,
        cy: (b.minY + b.maxY) / 2,
        scale: Math.max(MIN_SCALE, Math.min(MAX_SCALE, rawScale)),
      }
      if (isValidView(next)) {
        setView(next)
      } else {
        setView({ cx: 0, cy: 0, scale: 4 })
      }
    },
    [entities, canvasSize],
  )

  // 監測容器尺寸變化，初次量到尺寸即自動 Fit View
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const updateSize = () => {
      const rect = el.getBoundingClientRect()
      const w = Math.max(200, Math.floor(rect.width))
      const h = Math.max(200, Math.floor(rect.height))
      setCanvasSize({ width: w, height: h })
      if (!viewInitializedRef.current && w > 200 && h > 200) {
        viewInitializedRef.current = true
        fitView(initialData.entities, { width: w, height: h })
      }
    }
    updateSize()
    const ro = new ResizeObserver(updateSize)
    ro.observe(el)
    return () => ro.disconnect()
  }, [fitView, initialData.entities])

  // 唯一座標轉換函式：世界座標 (u, v)（Y 向上） <-> 畫布區域 CSS 像素 (sx, sy)（Y 向下）
  // worldToScreen 與 localToWorld 嚴格互為反函式；screenToWorld 先扣除 canvas.getBoundingClientRect()
  const worldToScreen = useCallback(
    (u: number, v: number): Vec2D => ({
      x: canvasSize.width / 2 + (u - view.cx) * view.scale,
      y: canvasSize.height / 2 - (v - view.cy) * view.scale,
    }),
    [canvasSize.width, canvasSize.height, view],
  )

  const localToWorld = useCallback(
    (sx: number, sy: number): Vec2D => ({
      x: view.cx + (sx - canvasSize.width / 2) / view.scale,
      y: view.cy - (sy - canvasSize.height / 2) / view.scale,
    }),
    [canvasSize.width, canvasSize.height, view],
  )

  const clientToScreen = useCallback((clientX: number, clientY: number): Vec2D | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    return { x, y }
  }, [])

  const screenToWorld = useCallback(
    (clientX: number, clientY: number): Vec2D | null => {
      const local = clientToScreen(clientX, clientY)
      if (!local) return null
      const w = localToWorld(local.x, local.y)
      if (!Number.isFinite(w.x) || !Number.isFinite(w.y)) return null
      return w
    },
    [clientToScreen, localToWorld],
  )

  /** 刪除目前已選取的實體 */
  const handleDeleteSelected = useCallback(() => {
    if (selectedIds.size === 0) return
    const count = selectedIds.size
    const next = entities.filter((e) => !selectedIds.has(e.id))
    commitEntities(next, `已刪除 ${count} 個選取元素。`)
  }, [selectedIds, entities, commitEntities])

  /** 一鍵刪除孤立短碎線 */
  const handleRemoveFragments = () => {
    const { entities: next, removed } = removeShortFragments(entities, minFragmentMm)
    if (removed === 0) {
      setFeedback(`未偵測到總長小於 ${len.fmt(minFragmentMm, 1)} 的孤立碎線。`)
      return
    }
    commitEntities(next, `已清除 ${removed} 個孤立碎線元素（門檻 ${len.fmt(minFragmentMm, 1)}）。`)
  }

  /** 一鍵自動橋接小缺口 */
  const handleAutoBridge = () => {
    const { entities: next, added } = autoBridgeSmallGaps(entities, autoBridgeMm)
    if (added === 0) {
      setFeedback(`未找到距離小於 ${len.fmt(autoBridgeMm, 1)} 的可橋接缺口。`)
      return
    }
    commitEntities(next, `已自動橋接 ${added} 處缺口（門檻 ${len.fmt(autoBridgeMm, 1)}）。`)
  }

  /** 一鍵執行 Douglas-Peucker 簡化與圓弧／圓歸整 */
  const handleSimplify = () => {
    const before = entities.length
    const next = simplifyAndRegularize(entities, simplifyTolMm)
    const arcs = next.filter((e) => e.kind === 'arc').length
    const circles = next.filter((e) => e.kind === 'circle').length
    commitEntities(
      next,
      `簡化完成：${before} -> ${next.length} 個元素（圓 ${circles}、圓弧 ${arcs}，誤差 ${len.fmt(simplifyTolMm, 2)}）。`,
    )
  }

  /** 一鍵角度正交吸附 */
  const handleOrthoSnap = () => {
    const { entities: next, snappedCount } = snapOrthogonal(entities, orthoAngleDeg)
    if (snappedCount === 0) {
      setFeedback(`沒有夾角小於 ${orthoAngleDeg.toFixed(1)}° 的線段需要拉正。`)
      return
    }
    commitEntities(next, `已完成正交吸附，共拉正 ${snappedCount} 條線段（門檻 ${orthoAngleDeg.toFixed(1)}°）。`)
  }

  /** 模組 2：切換單孔勾選 */
  const toggleHoleChecked = (holeId: string) => {
    setUncheckedHoleIds((prev) => {
      const next = { ...prev }
      if (next[holeId]) delete next[holeId]
      else next[holeId] = true
      return next
    })
  }

  /** 模組 2：一鍵歸整所有標準孔為精準 CIRCLE */
  const handleSnapAllMetricHoles = () => {
    if (actionableHoles.length === 0) return
    const ids = new Set(actionableHoles.map((h) => h.id))
    const { entities: next, snappedCount } = snapHolesToMetricCircles(entities, smart.holes, ids)
    if (snappedCount === 0) return
    commitEntities(next, `已將 ${snappedCount} 個孔位歸整為公制標準精準圓（CIRCLE）。`)
  }

  /** 模組 2：僅歸整已勾選的標準孔 */
  const handleSnapCheckedMetricHoles = () => {
    if (checkedActionableHoles.length === 0) return
    const ids = new Set(checkedActionableHoles.map((h) => h.id))
    const { entities: next, snappedCount } = snapHolesToMetricCircles(entities, smart.holes, ids)
    if (snappedCount === 0) return
    commitEntities(next, `已將勾選的 ${snappedCount} 個孔位歸整為公制標準精準圓（CIRCLE）。`)
  }

  /** 模組 2：一鍵微調對齊所有整數化孔距 */
  const handleAlignAllPitches = () => {
    if (unalignedPairs.length === 0) return
    const { entities: next, adjustedHoles } = alignHoleDistances(entities, smart.holes, unalignedPairs)
    if (adjustedHoles === 0) {
      setFeedback('所有偵測孔距已在目標整數倍範圍內。')
      return
    }
    commitEntities(next, `已微調對齊 ${adjustedHoles} 個孔心座標，符合 0.5 / 1.0 倍數標準孔距。`)
  }

  /** 模組 2：單組孔距微調對齊 */
  const handleAlignSinglePitch = (pair: HoleDistancePair) => {
    if (pair.alreadyAligned) return
    const { entities: next, adjustedHoles } = alignHoleDistances(entities, smart.holes, [pair])
    if (adjustedHoles === 0) return
    commitEntities(
      next,
      `已微調 ${pair.labelA}–${pair.labelB} 孔心距至 ${len.fmt(pair.targetMm, 1)}。`,
    )
  }

  // 鍵盤快捷鍵（捕獲並阻斷冒泡，避免觸發背後主畫面熱鍵）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        e.stopPropagation()
        handleUndo()
        return
      }
      if (inInput) return

      if (e.code === 'Space') {
        e.preventDefault()
        e.stopPropagation()
        if (!spaceHeldRef.current) {
          spaceHeldRef.current = true
          setSpaceHeld(true)
        }
        return
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        e.stopPropagation()
        handleDeleteSelected()
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (bridgeFirst) {
          setBridgeFirst(null)
          setFeedback('已取消目前補線起點。')
        } else if (selectedIds.size > 0) {
          setSelectedIds(new Set())
        } else {
          onClose()
        }
        return
      }
      if (e.key.toLowerCase() === 'f') {
        e.preventDefault()
        e.stopPropagation()
        fitView()
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceHeldRef.current = false
        setSpaceHeld(false)
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
    }
  }, [handleUndo, handleDeleteSelected, bridgeFirst, selectedIds.size, onClose, fitView])

  // 尋找游標附近最近的實體或開放端點
  const pickEntityAt = useCallback(
    (worldPt: Vec2D): SectionEntity2D | null => {
      const maxWorldDist = 9 / view.scale
      let best: SectionEntity2D | null = null
      let bestDist = maxWorldDist
      for (const e of entities) {
        const d = distanceToEntity(worldPt, e)
        if (d <= bestDist) {
          bestDist = d
          best = e
        }
      }
      return best
    },
    [entities, view.scale],
  )

  // 以螢幕像素距離（20 px 以內）尋找最近吸附端點：優先開放端點，其次全部線段起終點
  const findSnapAtScreen = useCallback(
    (sx: number, sy: number): SnapPoint | null => {
      let bestOpen: SnapPoint | null = null
      let bestOpenDist = SNAP_RADIUS_PX
      for (const ep of openEndpoints) {
        const sp = worldToScreen(ep.x, ep.y)
        const d = Math.hypot(sp.x - sx, sp.y - sy)
        if (d <= bestOpenDist) {
          bestOpenDist = d
          bestOpen = { id: `open:${ep.id}`, x: ep.x, y: ep.y, isOpen: true }
        }
      }
      if (bestOpen) return bestOpen

      let bestVertex: SnapPoint | null = null
      let bestVertexDist = SNAP_RADIUS_PX
      for (const vp of allSegmentEndpoints) {
        const sp = worldToScreen(vp.x, vp.y)
        const d = Math.hypot(sp.x - sx, sp.y - sy)
        if (d <= bestVertexDist) {
          bestVertexDist = d
          bestVertex = vp
        }
      }
      return bestVertex
    },
    [openEndpoints, allSegmentEndpoints, worldToScreen],
  )

  // 全域放開與視窗失焦保護：確保滑鼠移出瀏覽器放開或切換視窗時一定解除拖曳狀態，不卡死左右鍵
  useEffect(() => {
    const clearDrag = () => {
      panRef.current = null
      if (marqueeStartRef.current) {
        marqueeStartRef.current = null
        setMarquee(null)
      }
    }
    const handleBlur = () => {
      clearDrag()
      if (spaceHeldRef.current) {
        spaceHeldRef.current = false
        setSpaceHeld(false)
      }
    }
    window.addEventListener('mouseup', clearDrag)
    window.addEventListener('pointerup', clearDrag)
    window.addEventListener('blur', handleBlur)
    return () => {
      window.removeEventListener('mouseup', clearDrag)
      window.removeEventListener('pointerup', clearDrag)
      window.removeEventListener('blur', handleBlur)
    }
  }, [])

  // ---- Canvas 滑鼠與滾輪互動 ----
  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault()
    e.stopPropagation()
    const pt = clientToScreen(e.clientX, e.clientY)
    const before = screenToWorld(e.clientX, e.clientY)
    if (!pt || !before || !Number.isFinite(e.deltaY)) return
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
    const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, view.scale * factor))
    if (!Number.isFinite(nextScale) || nextScale <= 0) return
    const nextCx = before.x - (pt.x - canvasSize.width / 2) / nextScale
    const nextCy = before.y + (pt.y - canvasSize.height / 2) / nextScale
    const nextView: ViewState = { cx: nextCx, cy: nextCy, scale: nextScale }
    if (isValidView(nextView)) {
      setView(nextView)
    }
  }

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.stopPropagation()
    if (e.button === 1 || e.button === 2) {
      e.preventDefault()
    }
    const pt = clientToScreen(e.clientX, e.clientY)
    if (!pt) return

    // 右鍵、中鍵或空白鍵+左鍵：平移視口（短按右鍵於放開時取消補線起點）
    if (e.button === 2 || e.button === 1 || (e.button === 0 && spaceHeldRef.current)) {
      if (isValidView(view)) {
        panRef.current = {
          startX: pt.x,
          startY: pt.y,
          origCx: view.cx,
          origCy: view.cy,
          button: e.button,
          moved: false,
        }
      }
      return
    }
    if (e.button !== 0) return

    const worldPt = screenToWorld(e.clientX, e.clientY)
    if (!worldPt) return

    if (tool === 'bridge') {
      const snap = findSnapAtScreen(pt.x, pt.y)
      setHoveredSnap(snap)
      const target: Vec2D = snap ? { x: snap.x, y: snap.y } : worldPt

      if (!bridgeFirst) {
        setBridgeFirst({
          x: target.x,
          y: target.y,
          isOpen: snap?.isOpen ?? false,
          snapped: Boolean(snap),
        })
        setFeedback(
          snap
            ? `已鎖定吸附起點 (${len.fmt(target.x, 2, { bare: true })}, ${len.fmt(target.y, 2, { bare: true })})，請點擊終點完成補線（Esc 或右鍵取消）。`
            : `已鎖定自由起點 (${len.fmt(target.x, 2, { bare: true })}, ${len.fmt(target.y, 2, { bare: true })})，請點擊終點完成補線（Esc 或右鍵取消）。`,
        )
        return
      }

      const dist = Math.hypot(target.x - bridgeFirst.x, target.y - bridgeFirst.y)
      if (dist < 1e-4) {
        setBridgeFirst(null)
        setFeedback('起終點重合，已取消目前補線起點。')
        return
      }

      const newLine: SectionEntity2D = {
        id: allocEntityId(),
        kind: 'line',
        x1: bridgeFirst.x,
        y1: bridgeFirst.y,
        x2: target.x,
        y2: target.y,
      }
      commitEntities([...entities, newLine], `已補齊直線段（長度 ${len.fmt(dist, 2)}）。`)
      return
    }

    if (tool === 'delete') {
      marqueeStartRef.current = { x: pt.x, y: pt.y, shift: e.shiftKey }
    }
  }

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = clientToScreen(e.clientX, e.clientY)
    if (!pt) return
    const worldPt = screenToWorld(e.clientX, e.clientY)
    if (worldPt) {
      setCursorWorld(worldPt)
    }

    const pan = panRef.current
    if (pan) {
      const dx = pt.x - pan.startX
      const dy = pt.y - pan.startY
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return
      if (Math.hypot(dx, dy) > 4) {
        pan.moved = true
      }
      const { origCx, origCy } = pan
      setView((v) => {
        if (!Number.isFinite(v.scale) || v.scale <= 0) return v
        const nextCx = origCx - dx / v.scale
        const nextCy = origCy + dy / v.scale
        const nextView: ViewState = { ...v, cx: nextCx, cy: nextCy }
        return isValidView(nextView) ? nextView : v
      })
      return
    }

    if (marqueeStartRef.current) {
      const st = marqueeStartRef.current
      if (Math.hypot(pt.x - st.x, pt.y - st.y) > 4) {
        setMarquee({ x0: st.x, y0: st.y, x1: pt.x, y1: pt.y })
      }
      return
    }

    if (tool === 'bridge') {
      setHoveredSnap(findSnapAtScreen(pt.x, pt.y))
      setHoveredEntityId(null)
    } else if (tool === 'delete' && worldPt) {
      setHoveredSnap(null)
      const hit = pickEntityAt(worldPt)
      setHoveredEntityId(hit ? hit.id : null)
    } else {
      setHoveredSnap(null)
      setHoveredEntityId(null)
    }
  }

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.stopPropagation()
    if (panRef.current) {
      const wasShortRightClick = panRef.current.button === 2 && !panRef.current.moved
      panRef.current = null
      if (wasShortRightClick && tool === 'bridge' && bridgeFirst) {
        setBridgeFirst(null)
        setFeedback('已取消目前補線起點。')
      }
      return
    }
    if (!marqueeStartRef.current) return

    const st = marqueeStartRef.current
    marqueeStartRef.current = null
    const pt = clientToScreen(e.clientX, e.clientY)
    if (!pt) {
      setMarquee(null)
      return
    }

    if (marquee && Math.hypot(pt.x - st.x, pt.y - st.y) > 4) {
      // 完成框選
      const w0 = localToWorld(Math.min(st.x, pt.x), Math.max(st.y, pt.y))
      const w1 = localToWorld(Math.max(st.x, pt.x), Math.min(st.y, pt.y))
      const box = { minX: w0.x, minY: w0.y, maxX: w1.x, maxY: w1.y }
      const hits: number[] = []
      for (const ent of entities) {
        if (entityIntersectsBox(ent, box)) hits.push(ent.id)
      }
      setSelectedIds((prev) => {
        const next = st.shift ? new Set(prev) : new Set<number>()
        for (const id of hits) next.add(id)
        return next
      })
      setMarquee(null)
      setFeedback(hits.length > 0 ? `已框選 ${hits.length} 個元素，可按 Delete 刪除。` : '框選範圍內沒有線段。')
      return
    }

    setMarquee(null)
    // 單擊選取
    const worldPt = screenToWorld(e.clientX, e.clientY)
    if (!worldPt) return
    const hit = pickEntityAt(worldPt)
    if (!hit) {
      if (!st.shift) setSelectedIds(new Set())
      return
    }
    setSelectedIds((prev) => {
      const next = st.shift ? new Set(prev) : new Set<number>()
      if (st.shift && next.has(hit.id)) next.delete(hit.id)
      else next.add(hit.id)
      return next
    })
  }

  const handleMouseLeave = () => {
    setHoveredSnap(null)
    setHoveredEntityId(null)
  }

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.stopPropagation()
    if (tool !== 'delete') return
    const worldPt = screenToWorld(e.clientX, e.clientY)
    if (!worldPt) return
    const hit = pickEntityAt(worldPt)
    if (!hit) return
    const comp = findConnectedComponentIds(entities, hit.id)
    setSelectedIds(comp)
    setFeedback(`已選取整條連通輪廓（共 ${comp.size} 個元素），按 Delete 可整組刪除。`)
  }

  // ---- High-DPI Canvas 繪製 ----
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    const w = canvasSize.width
    const h = canvasSize.height
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr)
      canvas.height = Math.floor(h * dpr)
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const pal = dark ? CANVAS_PALETTE.dark : CANVAS_PALETTE.light

    ctx.save()
    ctx.scale(dpr, dpr)

    // 1. 畫布底板（跟隨淺色／深色主題）
    ctx.fillStyle = pal.bg
    ctx.fillRect(0, 0, w, h)

    // 2. 自適應 CAD 格線
    const minWorldX = view.cx - w / (2 * view.scale)
    const maxWorldX = view.cx + w / (2 * view.scale)
    const minWorldY = view.cy - h / (2 * view.scale)
    const maxWorldY = view.cy + h / (2 * view.scale)

    const minorStep = niceGridStep(28 / view.scale)
    const majorStep = minorStep * 5

    const drawGridLines = (step: number, stroke: string) => {
      ctx.beginPath()
      ctx.strokeStyle = stroke
      ctx.lineWidth = 1
      const startX = Math.floor(minWorldX / step) * step
      for (let gx = startX; gx <= maxWorldX + step; gx += step) {
        const sx = Math.round(worldToScreen(gx, 0).x) + 0.5
        ctx.moveTo(sx, 0)
        ctx.lineTo(sx, h)
      }
      const startY = Math.floor(minWorldY / step) * step
      for (let gy = startY; gy <= maxWorldY + step; gy += step) {
        const sy = Math.round(worldToScreen(0, gy).y) + 0.5
        ctx.moveTo(0, sy)
        ctx.lineTo(w, sy)
      }
      ctx.stroke()
    }

    drawGridLines(minorStep, pal.gridMinor)
    drawGridLines(majorStep, pal.gridMajor)

    // 世界原點十字軸
    const orig = worldToScreen(0, 0)
    if (orig.y >= 0 && orig.y <= h) {
      ctx.beginPath()
      ctx.strokeStyle = pal.axisX
      ctx.lineWidth = 1
      ctx.moveTo(0, Math.round(orig.y) + 0.5)
      ctx.lineTo(w, Math.round(orig.y) + 0.5)
      ctx.stroke()
    }
    if (orig.x >= 0 && orig.x <= w) {
      ctx.beginPath()
      ctx.strokeStyle = pal.axisY
      ctx.lineWidth = 1
      ctx.moveTo(Math.round(orig.x) + 0.5, 0)
      ctx.lineTo(Math.round(orig.x) + 0.5, h)
      ctx.stroke()
    }

    // 3. 模組 2 智慧標註底層：BCD 虛線分度圓與孔距參考尺寸線
    if (showSmartAnnotations) {
      // 3a. 圓周陣列（BCD）虛線分度圓
      for (const bcd of smart.bcds) {
        const isHoverBcd = hoveredBcdId === bcd.id
        const c = worldToScreen(bcd.cx, bcd.cy)
        const rPx = bcd.radiusMm * view.scale

        ctx.save()
        ctx.beginPath()
        ctx.setLineDash([8, 5])
        ctx.strokeStyle = isHoverBcd ? '#38bdf8' : 'rgba(56, 189, 248, 0.72)'
        ctx.lineWidth = isHoverBcd ? 2.2 : 1.4
        ctx.arc(c.x, c.y, rPx, 0, Math.PI * 2)
        ctx.stroke()

        // BCD 圓心十字記號
        ctx.setLineDash([])
        ctx.beginPath()
        ctx.strokeStyle = isHoverBcd ? '#38bdf8' : 'rgba(56, 189, 248, 0.65)'
        ctx.lineWidth = 1.1
        ctx.moveTo(c.x - 6, c.y)
        ctx.lineTo(c.x + 6, c.y)
        ctx.moveTo(c.x, c.y - 6)
        ctx.lineTo(c.x, c.y + 6)
        ctx.stroke()
        ctx.restore()

        const bcdShownDia = bcd.nominalDiameterMm ?? bcd.diameterMm
        const bcdLabel = `BCD Ø${len.fmt(bcdShownDia, 1)} × ${bcd.count} 孔`
        const labelX = c.x
        const labelY = c.y - rPx - 14
        drawCanvasPill(
          ctx,
          labelX,
          labelY,
          bcdLabel,
          isHoverBcd ? '#38bdf8' : 'rgba(56, 189, 248, 0.75)',
          '#e0f2fe',
        )
      }

      // 3b. 孔距整數化參考尺寸線
      for (const pair of smart.distancePairs) {
        const isHoverPair = hoveredPairId === pair.id
        const pa = worldToScreen(pair.ax, pair.ay)
        const pb = worldToScreen(pair.bx, pair.by)
        const distPx = Math.hypot(pb.x - pa.x, pb.y - pa.y)
        if (distPx < 18) continue

        ctx.save()
        ctx.beginPath()
        ctx.setLineDash([4, 4])
        ctx.strokeStyle = isHoverPair
          ? '#fbbf24'
          : pair.alreadyAligned
            ? 'rgba(74, 222, 128, 0.55)'
            : 'rgba(251, 191, 36, 0.58)'
        ctx.lineWidth = isHoverPair ? 2.0 : 1.1
        ctx.moveTo(pa.x, pa.y)
        ctx.lineTo(pb.x, pb.y)
        ctx.stroke()

        // 兩端小垂直端點記號
        const ux = (pb.x - pa.x) / distPx
        const uy = (pb.y - pa.y) / distPx
        const nx = -uy * 4
        const ny = ux * 4
        ctx.setLineDash([])
        ctx.beginPath()
        ctx.moveTo(pa.x - nx, pa.y - ny)
        ctx.lineTo(pa.x + nx, pa.y + ny)
        ctx.moveTo(pb.x - nx, pb.y - ny)
        ctx.lineTo(pb.x + nx, pb.y + ny)
        ctx.stroke()
        ctx.restore()

        // 在中點旁微偏移繪製標準孔距尺寸標籤（如 40.0 mm）
        const mx = (pa.x + pb.x) * 0.5
        const my = (pa.y + pb.y) * 0.5
        const tagText = len.fmt(pair.targetMm, 1)
        drawCanvasPill(
          ctx,
          mx,
          my,
          tagText,
          isHoverPair ? '#fbbf24' : pair.alreadyAligned ? 'rgba(74, 222, 128, 0.7)' : 'rgba(251, 191, 36, 0.7)',
          isHoverPair ? '#fef3c7' : pair.alreadyAligned ? '#bbf7d0' : '#fde68a',
        )
      }
    }

    // 4. 繪製所有 2D 幾何實體（支援擬合誤差紅黃綠著色）
    const drawEntity = (e: SectionEntity2D, stroke: string, width: number) => {
      ctx.beginPath()
      ctx.strokeStyle = stroke
      ctx.lineWidth = width
      ctx.lineCap = 'round'
      if (e.kind === 'line') {
        const p1 = worldToScreen(e.x1, e.y1)
        const p2 = worldToScreen(e.x2, e.y2)
        ctx.moveTo(p1.x, p1.y)
        ctx.lineTo(p2.x, p2.y)
      } else if (e.kind === 'circle') {
        const c = worldToScreen(e.cx, e.cy)
        ctx.arc(c.x, c.y, e.r * view.scale, 0, Math.PI * 2)
      } else {
        // Canvas 的 Y 軸向下，因此世界座標角 θ 對應畫布角 -θ，且逆時針方向反轉
        const c = worldToScreen(e.cx, e.cy)
        const sweep = arcSweep(e)
        const canvasStart = -e.startAngle
        const canvasEnd = -(e.startAngle + sweep)
        const canvasAntiClockwise = sweep > 0
        ctx.arc(c.x, c.y, e.r * view.scale, canvasStart, canvasEnd, canvasAntiClockwise)
      }
      ctx.stroke()
    }

    const drawEntityWithDeviation = (e: SectionEntity2D) => {
      const vis = deviation?.byEntityId.get(e.id)
      if (!vis || vis.segments.length === 0) {
        drawEntity(e, e.kind === 'line' ? pal.lineDefault : pal.curveDefault, 1.7)
        return
      }
      ctx.lineCap = 'round'
      ctx.lineWidth = 1.9
      for (const seg of vis.segments) {
        const p1 = worldToScreen(seg.x1, seg.y1)
        const p2 = worldToScreen(seg.x2, seg.y2)
        ctx.beginPath()
        ctx.strokeStyle = pal.deviation[seg.band]
        ctx.moveTo(p1.x, p1.y)
        ctx.lineTo(p2.x, p2.y)
        ctx.stroke()
      }
    }

    // 先畫未選取實體，再畫選取與滑過高亮
    for (const e of entities) {
      if (selectedIds.has(e.id) || e.id === hoveredEntityId) continue
      if (showDeviation && deviation) {
        drawEntityWithDeviation(e)
      } else {
        const color = e.kind === 'line' ? pal.lineDefault : pal.curveDefault
        drawEntity(e, color, 1.6)
      }
    }
    for (const e of entities) {
      if (!selectedIds.has(e.id)) continue
      drawEntity(e, '#f59e0b', 2.8)
    }
    if (hoveredEntityId !== null) {
      const hEnt = entities.find((e) => e.id === hoveredEntityId)
      if (hEnt) drawEntity(hEnt, '#f87171', 3.0)
    }

    // 5. 模組 2 圓孔中心十字與高亮外框
    if (showSmartAnnotations) {
      for (const hole of smart.holes) {
        const c = worldToScreen(hole.cx, hole.cy)
        const rPx = hole.r * view.scale
        const isHoverHole = hoveredHoleId === hole.id
        const inHoverBcd =
          hoveredBcdId !== null &&
          smart.bcds.some((b) => b.id === hoveredBcdId && b.holeIds.includes(hole.id))

        ctx.save()
        // 滑鼠停駐右側孔洞清單時，繪製顯眼青色瞄準圈
        if (isHoverHole || inHoverBcd) {
          ctx.beginPath()
          ctx.strokeStyle = '#38bdf8'
          ctx.lineWidth = 2.4
          ctx.arc(c.x, c.y, Math.max(rPx + 3, 8), 0, Math.PI * 2)
          ctx.stroke()
        }

        // 孔心十字線
        const arm = Math.max(4, Math.min(8, rPx * 0.45))
        ctx.beginPath()
        ctx.strokeStyle = isHoverHole
          ? '#38bdf8'
          : hole.alreadySnapped
            ? '#4ade80'
            : hole.suggestion
              ? '#fbbf24'
              : 'rgba(148, 163, 184, 0.7)'
        ctx.lineWidth = isHoverHole ? 1.6 : 1.1
        ctx.moveTo(c.x - arm, c.y)
        ctx.lineTo(c.x + arm, c.y)
        ctx.moveTo(c.x, c.y - arm)
        ctx.lineTo(c.x, c.y + arm)
        ctx.stroke()

        // 孔位代號（H1, H2...）
        if (rPx >= 5 || isHoverHole) {
          ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace'
          ctx.fillStyle = isHoverHole ? '#38bdf8' : pal.holeText
          ctx.textAlign = 'left'
          ctx.textBaseline = 'bottom'
          ctx.fillText(hole.label, c.x + 5, c.y - 3)
        }
        ctx.restore()
      }
    }

    // 6. 繪製開放端點（補線工具開啟時強制顯眼高亮；其餘工具顯示極小提示點）
    const emphasizeEndpoints = tool === 'bridge'
    for (const ep of openEndpoints) {
      const p = worldToScreen(ep.x, ep.y)
      if (p.x < -20 || p.x > w + 20 || p.y < -20 || p.y > h + 20) continue
      const isFirst = bridgeFirst !== null && Math.hypot(bridgeFirst.x - ep.x, bridgeFirst.y - ep.y) < 1e-4
      const isHover = hoveredSnap !== null && hoveredSnap.id === `open:${ep.id}`

      if (emphasizeEndpoints || isFirst) {
        const r = isFirst || isHover ? 7 : 5
        ctx.beginPath()
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
        ctx.fillStyle = isFirst ? 'rgba(16, 185, 129, 0.25)' : pal.openEndpointFill
        ctx.fill()
        ctx.lineWidth = isFirst || isHover ? 2 : 1.5
        ctx.strokeStyle = isFirst ? pal.deviation.green : isHover ? pal.openEndpointHover : pal.openEndpoint
        ctx.stroke()

        ctx.beginPath()
        ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2)
        ctx.fillStyle = isFirst ? pal.deviation.green : pal.openEndpoint
        ctx.fill()
      } else {
        ctx.beginPath()
        ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2)
        ctx.fillStyle = pal.openEndpointDot
        ctx.fill()
      }
    }

    // 7. 端點補線：懸停即時吸附十字準星、鎖定起點標記與虛線橡皮筋預覽
    if (tool === 'bridge') {
      if (bridgeFirst) {
        const p1 = worldToScreen(bridgeFirst.x, bridgeFirst.y)
        const target = hoveredSnap ?? cursorWorld
        if (target) {
          const p2 = worldToScreen(target.x, target.y)
          ctx.save()
          ctx.beginPath()
          ctx.setLineDash([6, 4])
          ctx.strokeStyle = hoveredSnap ? '#22c55e' : 'rgba(34, 197, 94, 0.78)'
          ctx.lineWidth = 2
          ctx.moveTo(p1.x, p1.y)
          ctx.lineTo(p2.x, p2.y)
          ctx.stroke()
          ctx.restore()
        }

        // 繪製已鎖定起點標記
        ctx.save()
        ctx.beginPath()
        ctx.arc(p1.x, p1.y, 6.5, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(34, 197, 94, 0.25)'
        ctx.fill()
        ctx.strokeStyle = '#22c55e'
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.restore()
      }

      if (hoveredSnap) {
        const sp = worldToScreen(hoveredSnap.x, hoveredSnap.y)
        const snapColor = dark ? '#22d3ee' : '#0284c7'
        const arm = 14
        ctx.save()
        ctx.strokeStyle = snapColor
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.arc(sp.x, sp.y, 9, 0, Math.PI * 2)
        ctx.stroke()

        ctx.lineWidth = 1.6
        ctx.beginPath()
        ctx.moveTo(sp.x - arm, sp.y)
        ctx.lineTo(sp.x + arm, sp.y)
        ctx.moveTo(sp.x, sp.y - arm)
        ctx.lineTo(sp.x, sp.y + arm)
        ctx.stroke()

        ctx.beginPath()
        ctx.arc(sp.x, sp.y, 2.5, 0, Math.PI * 2)
        ctx.fillStyle = snapColor
        ctx.fill()
        ctx.restore()
      }
    }

    // 8. 框選矩形
    if (marquee) {
      const rx = Math.min(marquee.x0, marquee.x1)
      const ry = Math.min(marquee.y0, marquee.y1)
      const rw = Math.abs(marquee.x1 - marquee.x0)
      const rh = Math.abs(marquee.y1 - marquee.y0)
      ctx.save()
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)'
      ctx.fillRect(rx, ry, rw, rh)
      ctx.strokeStyle = '#f59e0b'
      ctx.lineWidth = 1.2
      ctx.setLineDash([5, 3])
      ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh)
      ctx.restore()
    }

    // 9. 左下角比例尺
    const barPxTarget = 90
    const barWorld = niceGridStep(barPxTarget / view.scale)
    const barPx = barWorld * view.scale
    const bx = 16
    const by = h - 18
    ctx.strokeStyle = pal.scaleStroke
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(bx, by - 4)
    ctx.lineTo(bx, by)
    ctx.lineTo(bx + barPx, by)
    ctx.lineTo(bx + barPx, by - 4)
    ctx.stroke()
    ctx.fillStyle = pal.scaleText
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace'
    ctx.fillText(len.fmt(barWorld, barWorld < 1 ? 2 : 1), bx + 2, by - 7)

    ctx.restore()
  }, [
    dark,
    canvasSize,
    view,
    entities,
    selectedIds,
    hoveredEntityId,
    openEndpoints,
    tool,
    bridgeFirst,
    hoveredSnap,
    cursorWorld,
    marquee,
    worldToScreen,
    len,
    showDeviation,
    deviation,
    showSmartAnnotations,
    smart,
    hoveredHoleId,
    hoveredPairId,
    hoveredBcdId,
  ])

  const axisInfo = useMemo(() => sectionAxisInfo(section), [section])

  const handleApply = () => {
    onApply({
      entities: cloneEntities(entities),
      edited: true,
      sourceCutKey: section.cutKey ?? '',
      axis: axisInfo.axis,
      offset: axisInfo.offset,
    })
  }

  const canvasCursor = spaceHeld
    ? 'grab'
    : tool === 'bridge'
      ? hoveredSnap
        ? 'pointer'
        : 'crosshair'
      : 'crosshair'

  const devGreenPct =
    deviation && deviation.totalSegments > 0
      ? Math.round((deviation.greenCount / deviation.totalSegments) * 100)
      : 100
  const devYellowPct =
    deviation && deviation.totalSegments > 0
      ? Math.round((deviation.yellowCount / deviation.totalSegments) * 100)
      : 0
  const devRedPct =
    deviation && deviation.totalSegments > 0
      ? Math.max(0, 100 - devGreenPct - devYellowPct)
      : 0

  return (
    <div
      className="sec-ed-back"
      data-test="section-editor-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`2D 剖面細修畫布 — ${section.name}`}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="sec-ed-modal">
        {/* 頂部標題與全域動作列 */}
        <header className="sec-ed-head">
          <div className="sec-ed-title">
            <h2>細修剖面：{section.name} ({axisInfo.planeLabel} 平面)</h2>
            <span className="sec-ed-layer">圖層：{layerName}</span>
          </div>
          <div className="sec-ed-head-actions">
            <label
              className="sec-ed-head-toggle"
              title="以綠、黃、紅三色標示修線後輪廓與原始掃描剖面的誤差範圍"
            >
              <input
                type="checkbox"
                data-test="sec-ed-toggle-deviation"
                checked={showDeviation}
                onChange={(e) => setShowDeviation(e.target.checked)}
              />
              <span>顯示擬合誤差</span>
            </label>
            <label
              className="sec-ed-head-toggle"
              title="於畫布上顯示孔位編號、整數化孔距尺寸線與 BCD 虛線分度圓"
            >
              <input
                type="checkbox"
                data-test="sec-ed-toggle-smart-overlay"
                checked={showSmartAnnotations}
                onChange={(e) => setShowSmartAnnotations(e.target.checked)}
              />
              <span>孔距 / BCD 標註</span>
            </label>
            <span className="sec-ed-vdiv" />
            <button
              type="button"
              data-test="sec-ed-undo"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              title="復原上一步修改（Ctrl+Z）"
            >
              復原 ({undoStack.length})
            </button>
            <button
              type="button"
              data-test="sec-ed-reset"
              onClick={handleResetRaw}
              title="捨棄目前修線結果，重新載入原始掃描剖面"
            >
              重設原始
            </button>
            <button
              type="button"
              data-test="sec-ed-fit"
              onClick={() => fitView()}
              title="縮放至全部輪廓（快捷鍵 F）"
            >
              重設視角
            </button>
            <span className="sec-ed-vdiv" />
            <button type="button" data-test="sec-ed-cancel" onClick={onClose}>
              取消
            </button>
            <button type="button" className="primary" data-test="sec-ed-apply" onClick={handleApply}>
              套用修改
            </button>
          </div>
        </header>

        {/* 主體：左側修線工具 + 中央互動 2D 畫布 + 右側模組 2 智慧歸整面板 */}
        <div className="sec-ed-body">
          <aside className="sec-ed-tools">
            <div className="sec-ed-tooltabs" role="tablist" aria-label="2D 修線工具">
              <button
                type="button"
                role="tab"
                aria-selected={tool === 'delete'}
                className={tool === 'delete' ? 'sec-ed-tab active' : 'sec-ed-tab'}
                data-test="sec-ed-tool-delete"
                onClick={() => {
                  setTool('delete')
                  setBridgeFirst(null)
                }}
              >
                <span className="sec-ed-tab-idx">1</span>
                <span>框選／點選刪除</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tool === 'bridge'}
                className={tool === 'bridge' ? 'sec-ed-tab active' : 'sec-ed-tab'}
                data-test="sec-ed-tool-bridge"
                onClick={() => {
                  setTool('bridge')
                  setSelectedIds(new Set())
                }}
              >
                <span className="sec-ed-tab-idx">2</span>
                <span>端點補線</span>
                {openEndpoints.length > 0 && <span className="sec-ed-pill warn">{openEndpoints.length}</span>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tool === 'simplify'}
                className={tool === 'simplify' ? 'sec-ed-tab active' : 'sec-ed-tab'}
                data-test="sec-ed-tool-simplify"
                onClick={() => {
                  setTool('simplify')
                  setBridgeFirst(null)
                }}
              >
                <span className="sec-ed-tab-idx">3</span>
                <span>簡化與淨化</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tool === 'ortho'}
                className={tool === 'ortho' ? 'sec-ed-tab active' : 'sec-ed-tab'}
                data-test="sec-ed-tool-ortho"
                onClick={() => {
                  setTool('ortho')
                  setBridgeFirst(null)
                }}
              >
                <span className="sec-ed-tab-idx">4</span>
                <span>角度正交吸附</span>
              </button>
            </div>

            <div className="sec-ed-toolpanel">
              {tool === 'delete' && (
                <div className="sec-ed-panel-block">
                  <h3>框選／點選刪除</h3>
                  <p className="sec-ed-desc">
                    在畫布上拖曳框選或點擊線段（雙擊可選取整條連通輪廓、按住 Shift 可加選），完成後按 Delete 或點擊下方按鈕移除掃描雜訊。
                  </p>
                  <button
                    type="button"
                    className={selectedIds.size > 0 ? 'primary block' : 'block'}
                    data-test="sec-ed-delete-selected"
                    disabled={selectedIds.size === 0}
                    onClick={handleDeleteSelected}
                  >
                    刪除已選取（{selectedIds.size}）
                  </button>
                  {selectedIds.size > 0 && (
                    <button type="button" className="block" onClick={() => setSelectedIds(new Set())}>
                      清除選取
                    </button>
                  )}

                  <div className="sec-ed-sep" />
                  <label className="sec-ed-field">
                    <span>碎線長度上限（{len.word()}）</span>
                    <input
                      type="number"
                      min={0.1}
                      max={50}
                      step={0.5}
                      value={Number(len.toDisplay(minFragmentMm).toFixed(2))}
                      onChange={(e) => {
                        const v = Number(e.target.value)
                        if (Number.isFinite(v) && v > 0) setMinFragmentMm(len.fromDisplay(v))
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="block"
                    data-test="sec-ed-remove-fragments"
                    onClick={handleRemoveFragments}
                  >
                    一鍵清除孤立碎線
                  </button>
                </div>
              )}

              {tool === 'bridge' && (
                <div className="sec-ed-panel-block">
                  <h3>端點補線（修補缺口）</h3>
                  <p className="sec-ed-desc">
                    已自動以橘色標示所有未閉合端點。依序點擊兩個開放端點即可連成直線修補缺口。
                  </p>
                  <div className="sec-ed-statrow">
                    <span>目前開放端點</span>
                    <b className={openEndpoints.length === 0 ? 'ok' : 'warn'}>{openEndpoints.length} 個</b>
                  </div>
                  {bridgeFirst && (
                    <div className="sec-ed-callout">
                      已鎖定第一端點，請點擊目標端點連線，或按 Esc 取消。
                    </div>
                  )}

                  <div className="sec-ed-sep" />
                  <label className="sec-ed-field">
                    <span>最大橋接距離（{len.word()}）</span>
                    <input
                      type="number"
                      min={0.1}
                      max={50}
                      step={0.5}
                      data-test="sec-ed-auto-bridge-mm"
                      value={Number(len.toDisplay(autoBridgeMm).toFixed(2))}
                      onChange={(e) => {
                        const v = Number(e.target.value)
                        if (Number.isFinite(v) && v > 0) setAutoBridgeMm(len.fromDisplay(v))
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="primary block"
                    data-test="sec-ed-auto-bridge-btn"
                    disabled={openEndpoints.length < 2}
                    onClick={handleAutoBridge}
                  >
                    自動橋接小缺口（&lt; {len.fmt(autoBridgeMm, 1)}）
                  </button>
                </div>
              )}

              {tool === 'simplify' && (
                <div className="sec-ed-panel-block">
                  <h3>簡化與淨化</h3>
                  <p className="sec-ed-desc">
                    以 Douglas-Peucker 演算法消除多餘節點與鋸齒感，並自動將圓孔與平滑曲線歸整為標準圓與圓弧。
                  </p>
                  <div className="sec-ed-sliderblock">
                    <div className="sec-ed-sliderhead">
                      <span>容許誤差</span>
                      <b>{len.fmt(simplifyTolMm, 2)}</b>
                    </div>
                    <input
                      type="range"
                      min={0.02}
                      max={1.0}
                      step={0.02}
                      data-test="sec-ed-simplify-slider"
                      value={simplifyTolMm}
                      onChange={(e) => setSimplifyTolMm(Number(e.target.value))}
                    />
                    <div className="sec-ed-sliderbounds">
                      <span>精細 {len.fmt(0.02, 2)}</span>
                      <span>平滑 {len.fmt(1.0, 1)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="primary block"
                    data-test="sec-ed-simplify-btn"
                    disabled={entities.length === 0}
                    onClick={handleSimplify}
                  >
                    套用簡化與圓弧歸整
                  </button>
                </div>
              )}

              {tool === 'ortho' && (
                <div className="sec-ed-panel-block">
                  <h3>角度正交吸附</h3>
                  <p className="sec-ed-desc">
                    自動偵測接近水平（0°）或垂直（90°）的線段並拉正為精確正交角度，同時鎖定相鄰轉角確保輪廓密合。
                  </p>
                  <label className="sec-ed-field">
                    <span>吸附夾角上限（°）</span>
                    <input
                      type="number"
                      min={0.5}
                      max={10}
                      step={0.5}
                      data-test="sec-ed-ortho-deg"
                      value={orthoAngleDeg}
                      onChange={(e) => {
                        const v = Number(e.target.value)
                        if (Number.isFinite(v) && v > 0 && v <= 15) setOrthoAngleDeg(v)
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="primary block"
                    data-test="sec-ed-ortho-btn"
                    disabled={entities.length === 0}
                    onClick={handleOrthoSnap}
                  >
                    一鍵拉正（&lt; {orthoAngleDeg.toFixed(1)}°）
                  </button>
                </div>
              )}
            </div>

            {/* 統計摘要卡 */}
            <div className="sec-ed-summary">
              <div className="sec-ed-statrow">
                <span>幾何總數</span>
                <b>{counts.total}</b>
              </div>
              <div className="sec-ed-statrow">
                <span>直線 / 圓弧 / 圓</span>
                <b>
                  {counts.lines} / {counts.arcs} / {counts.circles}
                </b>
              </div>
              <div className="sec-ed-statrow">
                <span>閉合狀態</span>
                <b className={openEndpoints.length === 0 ? 'ok' : 'warn'}>
                  {openEndpoints.length === 0 ? '完全閉合' : `${openEndpoints.length} 處開放`}
                </b>
              </div>
            </div>
          </aside>

          {/* 中央高 DPI 互動 2D 畫布 */}
          <div
            className="sec-ed-canvaswrap"
            ref={wrapRef}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <canvas
              ref={canvasRef}
              className="sec-ed-canvas"
              style={{ width: canvasSize.width, height: canvasSize.height, cursor: canvasCursor }}
              onWheel={handleWheel}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseLeave}
              onDoubleClick={handleDoubleClick}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
              }}
            />

            {/* 擬合誤差紅黃綠圖例（顯示擬合誤差開啟時常駐於畫布右下角） */}
            {showDeviation && (
              <div className="sec-ed-dev-legend" data-test="sec-ed-deviation-legend">
                <div className="sec-ed-dev-legend-head">
                  <span>擬合誤差著色</span>
                  {deviation && (
                    <b>最大 {len.fmt(deviation.maxErrMm, 2)}</b>
                  )}
                </div>
                <div className="sec-ed-dev-row">
                  <i className="swatch green" />
                  <span>&lt; {len.fmt(DEV_GREEN_MAX_MM, 2)} 精準貼合</span>
                  <b>{devGreenPct}%</b>
                </div>
                <div className="sec-ed-dev-row">
                  <i className="swatch yellow" />
                  <span>
                    {len.fmt(DEV_GREEN_MAX_MM, 2, { bare: true })}–{len.fmt(DEV_YELLOW_MAX_MM, 2)} 輕微偏差
                  </span>
                  <b>{devYellowPct}%</b>
                </div>
                <div className="sec-ed-dev-row">
                  <i className="swatch red" />
                  <span>&gt; {len.fmt(DEV_YELLOW_MAX_MM, 2)} 偏差過大（建議檢查）</span>
                  <b>{devRedPct}%</b>
                </div>
              </div>
            )}
          </div>

          {/* 右側「模組 2 智慧歸整」偵測與控制面板 */}
          <aside className="sec-ed-smart" data-test="sec-ed-smart-panel">
            <div className="sec-ed-smart-head">
              <b>智慧歸整</b>
              <span>自動對齊偵測</span>
            </div>

            <div className="sec-ed-smart-body">
              {/* 區塊 A：公制標準孔徑偵測與一鍵歸整 */}
              <section className="sec-ed-smart-sec" data-test="sec-ed-metric-holes">
                <div className="sec-ed-smart-sechead">
                  <h3>公制標準孔徑</h3>
                  <span className="sec-ed-smart-count">
                    {smart.holes.length > 0
                      ? `${smart.suggestedHoles.length} / ${smart.holes.length} 孔`
                      : '0 孔'}
                  </span>
                </div>

                {smart.suggestedHoles.length === 0 ? (
                  <p className="sec-ed-smart-empty">
                    {smart.holes.length === 0
                      ? '尚未偵測到封閉類圓形孔洞（可先執行補線或清除雜訊）。'
                      : `已偵測 ${smart.holes.length} 個圓孔，但孔徑皆超出 M3–M12 標準表 ±0.25 範圍。`}
                  </p>
                ) : (
                  <>
                    <ul className="sec-ed-smart-list">
                      {smart.suggestedHoles.map((hole) => {
                        const checked = !uncheckedHoleIds[hole.id]
                        const sug = hole.suggestion!
                        return (
                          <li
                            key={hole.id}
                            className={`sec-ed-hole-item${hole.alreadySnapped ? ' snapped' : ''}${hoveredHoleId === hole.id ? ' hover' : ''}`}
                            data-test={`sec-ed-hole-${hole.label}`}
                            onMouseEnter={() => setHoveredHoleId(hole.id)}
                            onMouseLeave={() => setHoveredHoleId(null)}
                          >
                            <label className="sec-ed-hole-row">
                              <input
                                type="checkbox"
                                disabled={hole.alreadySnapped}
                                checked={hole.alreadySnapped ? true : checked}
                                onChange={() => toggleHoleChecked(hole.id)}
                              />
                              <span className="sec-ed-hole-code">{hole.label}</span>
                              <div className="sec-ed-hole-info">
                                <span className="sec-ed-hole-main">
                                  實測 Ø{len.fmt(hole.diameterMm, 2)} → 建議 {sug.spec} Ø
                                  {len.fmt(sug.diameterMm, 1)}
                                </span>
                                <span className="sec-ed-hole-sub">
                                  {hole.alreadySnapped
                                    ? '已歸整為標準精準圓'
                                    : `誤差 ${hole.suggestionDeltaMm !== null && hole.suggestionDeltaMm >= 0 ? '+' : ''}${len.fmt(hole.suggestionDeltaMm ?? 0, 2)} · 擬合 RMS ${len.fmt(hole.rmsErrMm, 2)}`}
                                </span>
                              </div>
                            </label>
                          </li>
                        )
                      })}
                    </ul>

                    <div className="sec-ed-smart-actions">
                      <button
                        type="button"
                        className="primary block"
                        data-test="sec-ed-snap-all-holes"
                        disabled={actionableHoles.length === 0}
                        onClick={handleSnapAllMetricHoles}
                      >
                        {actionableHoles.length > 0
                          ? `一鍵歸整所有標準孔（${actionableHoles.length}）`
                          : '所有標準孔皆已歸整'}
                      </button>
                      {actionableHoles.length > 0 && checkedActionableHoles.length < actionableHoles.length && (
                        <button
                          type="button"
                          className="block"
                          data-test="sec-ed-snap-checked-holes"
                          disabled={checkedActionableHoles.length === 0}
                          onClick={handleSnapCheckedMetricHoles}
                        >
                          僅歸整已勾選孔位（{checkedActionableHoles.length}）
                        </button>
                      )}
                    </div>
                  </>
                )}

                {/* 非標準孔表的圓孔摘要（仍參與孔距與 BCD 偵測） */}
                {smart.holes.length > smart.suggestedHoles.length && (
                  <div className="sec-ed-other-holes">
                    <span className="sec-ed-other-title">
                      其他偵測圓孔（{smart.holes.length - smart.suggestedHoles.length}）
                    </span>
                    <div className="sec-ed-other-chips">
                      {smart.holes
                        .filter((h) => h.suggestion === null)
                        .map((h) => (
                          <span
                            key={h.id}
                            className={`sec-ed-other-chip${hoveredHoleId === h.id ? ' hover' : ''}`}
                            onMouseEnter={() => setHoveredHoleId(h.id)}
                            onMouseLeave={() => setHoveredHoleId(null)}
                          >
                            {h.label} Ø{len.fmt(h.diameterMm, 2)}
                          </span>
                        ))}
                    </div>
                  </div>
                )}
              </section>

              {/* 區塊 B：孔距整數化與一鍵微調對齊 */}
              <section className="sec-ed-smart-sec" data-test="sec-ed-hole-pitches">
                <div className="sec-ed-smart-sechead">
                  <h3>孔距整數化對齊</h3>
                  <span className="sec-ed-smart-count">{smart.distancePairs.length} 組</span>
                </div>

                {smart.distancePairs.length === 0 ? (
                  <p className="sec-ed-smart-empty">
                    未偵測到落在 0.5 / 1.0 倍數 ±0.15 範圍內的孔心距。
                  </p>
                ) : (
                  <>
                    <ul className="sec-ed-smart-list compact">
                      {smart.distancePairs.map((pair) => (
                        <li
                          key={pair.id}
                          className={`sec-ed-pitch-item${pair.alreadyAligned ? ' aligned' : ''}${hoveredPairId === pair.id ? ' hover' : ''}`}
                          onMouseEnter={() => setHoveredPairId(pair.id)}
                          onMouseLeave={() => setHoveredPairId(null)}
                        >
                          <div className="sec-ed-pitch-info">
                            <span className="sec-ed-pitch-label">
                              {pair.labelA}–{pair.labelB}
                            </span>
                            <span className="sec-ed-pitch-val">
                              {pair.alreadyAligned
                                ? `已對齊 ${len.fmt(pair.targetMm, 1)}`
                                : `${len.fmt(pair.measuredMm, 2)} → ${len.fmt(pair.targetMm, 1)}`}
                            </span>
                          </div>
                          {!pair.alreadyAligned && (
                            <button
                              type="button"
                              className="sec-ed-mini-btn"
                              onClick={() => handleAlignSinglePitch(pair)}
                            >
                              微調
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      className="block"
                      data-test="sec-ed-align-all-pitches"
                      disabled={unalignedPairs.length === 0}
                      onClick={handleAlignAllPitches}
                    >
                      {unalignedPairs.length > 0
                        ? `一鍵微調對齊所有孔距（${unalignedPairs.length}）`
                        : '偵測孔距皆已對齊'}
                    </button>
                  </>
                )}
              </section>

              {/* 區塊 C：圓周陣列（BCD）偵測 */}
              <section className="sec-ed-smart-sec" data-test="sec-ed-bcd-list">
                <div className="sec-ed-smart-sechead">
                  <h3>圓周陣列（BCD）</h3>
                  <span className="sec-ed-smart-count">{smart.bcds.length} 組</span>
                </div>

                {smart.bcds.length === 0 ? (
                  <p className="sec-ed-smart-empty">
                    未偵測到 3 孔以上同徑共圓之分度圓陣列（半徑誤差 &lt; 0.25）。
                  </p>
                ) : (
                  <ul className="sec-ed-smart-list compact">
                    {smart.bcds.map((bcd) => {
                      const shownDia = bcd.nominalDiameterMm ?? bcd.diameterMm
                      return (
                        <li
                          key={bcd.id}
                          className={`sec-ed-bcd-item${hoveredBcdId === bcd.id ? ' hover' : ''}`}
                          onMouseEnter={() => setHoveredBcdId(bcd.id)}
                          onMouseLeave={() => setHoveredBcdId(null)}
                        >
                          <div className="sec-ed-bcd-main">
                            BCD Ø{len.fmt(shownDia, 1)} × {bcd.count} 孔
                          </div>
                          <div className="sec-ed-bcd-sub">
                            實測 Ø{len.fmt(bcd.diameterMm, 2)} · 徑向最大誤差 {len.fmt(bcd.maxRadialErrMm, 2)}
                          </div>
                          <div className="sec-ed-bcd-sub">
                            孔位：{bcd.holeLabels.join('、')}（均徑 Ø{len.fmt(bcd.avgHoleDiameterMm, 2)}）
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            </div>
          </aside>
        </div>

        {/* 底部狀態列 */}
        <footer className="sec-ed-foot">
          <span className="sec-ed-msg">{feedback}</span>
          <div className="sec-ed-foot-right">
            <span className="sec-ed-coords" data-test="sec-ed-status-debug">
              {tool === 'bridge'
                ? hoveredSnap
                  ? `模式：端點補線 | 已吸附${hoveredSnap.isOpen ? '開放端點' : '頂點'} (${len.fmt(hoveredSnap.x, 2, { bare: true })}, ${len.fmt(hoveredSnap.y, 2, { bare: true })})`
                  : cursorWorld
                    ? `模式：端點補線 | 自由落點 (${len.fmt(cursorWorld.x, 2, { bare: true })}, ${len.fmt(cursorWorld.y, 2, { bare: true })})`
                    : '模式：端點補線 | 自由落點'
                : cursorWorld
                  ? `X ${len.fmt(cursorWorld.x, 2, { bare: true })}   Y ${len.fmt(cursorWorld.y, 2, { bare: true })} ${len.word()}`
                  : 'X —   Y —'}
            </span>
            <span className="sec-ed-navhint">滾輪縮放 · 右鍵／中鍵／空白鍵拖曳平移 · Ctrl+Z 復原</span>
          </div>
        </footer>
      </div>
    </div>
  )
}
