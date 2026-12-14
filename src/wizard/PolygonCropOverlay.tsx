// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 1「多邊形裁切」2D SVG 繪製覆蓋層（疊加於 3D Canvas 上方）
// 零衝突滑鼠設計：SVG 本身設為 pointer-events: none，僅攔截純左鍵點擊放點；
// Shift+左鍵拖曳旋轉、右鍵平移、滾輪縮放全數透傳底層 3D 相機控制器。

import { useEffect, useRef, useState, type RefObject } from 'react'
import type { SceneManager } from '../viewer/SceneManager'
import { getHoleRepairController, useWizardHoleRepair } from './holeRepairStore'
import type { ScreenPoint2D } from './meshPolygonCrop'

const CLOSE_SNAP_PX = 12
const MIN_POINT_DIST_PX = 2

export function PolygonCropOverlay({
  sceneRef,
  active,
}: {
  sceneRef: RefObject<SceneManager | null>
  active: boolean
}) {
  const [points, setPoints] = useState<ScreenPoint2D[]>([])
  const [cursor, setCursor] = useState<ScreenPoint2D | null>(null)
  const [closed, setClosed] = useState(false)
  const [showClosedSvg, setShowClosedSvg] = useState(true)

  const pointsRef = useRef<ScreenPoint2D[]>([])
  const closedRef = useRef(false)
  pointsRef.current = points
  closedRef.current = closed

  const cropResetNonce = useWizardHoleRepair((s) => s.cropResetNonce)
  const cropDirection = useWizardHoleRepair((s) => s.cropDirection)
  const cropSelectThrough = useWizardHoleRepair((s) => s.cropSelectThrough)

  // 外部點擊「重畫選區」或停用時清空草稿與預覽
  useEffect(() => {
    setPoints([])
    setCursor(null)
    setClosed(false)
    setShowClosedSvg(true)
    if (active) {
      getHoleRepairController()?.clearPolygonCrop()
    }
  }, [cropResetNonce, active])

  // 已閉合選區時，切換裁切方向或穿透選取立即重算 3D 紅色高亮預覽
  useEffect(() => {
    if (!active || !closedRef.current) return
    getHoleRepairController()?.refreshPolygonCropPreview()
  }, [active, cropDirection, cropSelectThrough])

  // 綁定 Canvas 指標事件與鍵盤快速鍵（Enter / Backspace / Esc）
  useEffect(() => {
    if (!active) return
    const scene = sceneRef.current
    if (!scene) return
    const host = scene.layerHost()
    const canvas = host.canvas

    const prevCursor = canvas.style.cursor
    canvas.style.cursor = 'crosshair'

    const closePolygon = () => {
      const pts = pointsRef.current
      if (closedRef.current || pts.length < 3) return
      const rect = canvas.getBoundingClientRect()
      setClosed(true)
      setShowClosedSvg(true)
      getHoleRepairController()?.previewPolygonCrop(pts, rect.width, rect.height)
    }

    const clearAll = () => {
      setPoints([])
      setClosed(false)
      setShowClosedSvg(true)
      getHoleRepairController()?.clearPolygonCrop()
    }

    const handleCameraNav = () => {
      if (!closedRef.current && pointsRef.current.length > 0) {
        // 繪圖中途旋轉／平移／縮放視角時自動清空未完成草稿線避免錯位
        setPoints([])
      } else if (closedRef.current) {
        // 已閉合時允許自由旋轉檢視 3D 紅色高亮，隱藏已錯位的 2D 外框線
        setShowClosedSvg(false)
      }
    }

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      // Shift+左鍵旋轉、右鍵平移、中鍵等一律透傳給底層 3D 相機控制器
      if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) {
        handleCameraNav()
        return
      }

      const rect = canvas.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      if (x < 0 || y < 0 || x > rect.width || y > rect.height) return

      e.preventDefault()

      // 若已有閉合選區，再次左鍵點擊即開始重新繪製新多邊形
      if (closedRef.current) {
        getHoleRepairController()?.clearPolygonCrop()
        setClosed(false)
        setShowClosedSvg(true)
        setPoints([{ x, y }])
        setCursor({ x, y })
        return
      }

      const pts = pointsRef.current
      // 游標靠近起點 (< 12px) 且已有至少 3 點：點擊即閉合多邊形
      if (pts.length >= 3) {
        const dx = x - pts[0].x
        const dy = y - pts[0].y
        if (dx * dx + dy * dy <= CLOSE_SNAP_PX * CLOSE_SNAP_PX) {
          closePolygon()
          return
        }
      }

      // 避免雙擊時重複加入幾乎重合的頂點
      if (pts.length > 0) {
        const last = pts[pts.length - 1]
        if (Math.hypot(x - last.x, y - last.y) < MIN_POINT_DIST_PX) {
          return
        }
      }

      setPoints([...pts, { x, y }])
      setCursor({ x, y })
    }

    const onPointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      setCursor({ x, y })
    }

    const onPointerLeave = () => {
      setCursor(null)
    }

    const onDblClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
      if (!closedRef.current && pointsRef.current.length >= 3) {
        e.preventDefault()
        closePolygon()
      }
    }

    const onWheel = () => {
      handleCameraNav()
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return
      }
      if (e.key === 'Enter') {
        if (!closedRef.current && pointsRef.current.length >= 3) {
          e.preventDefault()
          closePolygon()
        }
      } else if (e.key === 'Backspace') {
        if (closedRef.current) {
          e.preventDefault()
          clearAll()
        } else if (pointsRef.current.length > 0) {
          e.preventDefault()
          setPoints((prev) => prev.slice(0, -1))
        }
      } else if (e.key === 'Escape') {
        e.preventDefault()
        const hasPreview =
          closedRef.current || useWizardHoleRepair.getState().cropSelectedCount > 0
        if (pointsRef.current.length > 0 || hasPreview) {
          // 第一段：有草稿或紅色切除預覽時，僅清除草稿與預覽，留在裁切模式方便立刻重畫
          clearAll()
        } else {
          // 第二段：畫布乾淨時，再按一次 Esc 立即結束多邊形裁切模式並切回自動補洞
          getHoleRepairController()?.clearPolygonCrop()
          useWizardHoleRepair.getState().setMode('auto')
        }
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerleave', onPointerLeave)
    canvas.addEventListener('dblclick', onDblClick)
    canvas.addEventListener('wheel', onWheel, { passive: true })
    window.addEventListener('keydown', onKeyDown)

    return () => {
      canvas.style.cursor = prevCursor
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('dblclick', onDblClick)
      canvas.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [active, sceneRef])

  if (!active) return null
  if (points.length === 0) return null
  if (closed && !showClosedSvg) return null

  const nearStart =
    !closed &&
    points.length >= 3 &&
    cursor !== null &&
    Math.hypot(cursor.x - points[0].x, cursor.y - points[0].y) <= CLOSE_SNAP_PX

  const polylineStr = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const lastPt = points[points.length - 1]

  return (
    <svg
      className="polygon-crop-svg"
      data-test="polygon-crop-svg"
      aria-hidden="true"
    >
      {closed ? (
        <polygon
          points={polylineStr}
          className="polygon-crop-shape-closed"
        />
      ) : (
        <>
          {points.length >= 2 && (
            <polyline
              points={polylineStr}
              className="polygon-crop-line"
            />
          )}
          {cursor && (
            <line
              x1={lastPt.x}
              y1={lastPt.y}
              x2={nearStart ? points[0].x : cursor.x}
              y2={nearStart ? points[0].y : cursor.y}
              className="polygon-crop-dashed"
            />
          )}
        </>
      )}

      {points.map((pt, idx) => {
        const isStart = idx === 0
        const highlightStart = isStart && nearStart
        return (
          <circle
            key={idx}
            cx={pt.x}
            cy={pt.y}
            r={highlightStart ? 7 : isStart ? 4.5 : 3.5}
            className={
              highlightStart
                ? 'polygon-crop-dot-snap'
                : isStart
                  ? 'polygon-crop-dot-start'
                  : 'polygon-crop-dot'
            }
          />
        )
      })}
    </svg>
  )
}
