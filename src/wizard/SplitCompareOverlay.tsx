// SPDX-License-Identifier: AGPL-3.0-only
// 前處理精靈「左右拖曳分割線對比（Split-View Comparison）」3D 視口互動覆蓋層
// 僅於前端 3D 渲染層運作：同步 Three.js Scissor Split 比例、鎖定拖曳期間之相機操作、
// 繪製垂直細分隔線、中央圓形左右雙箭頭拖曳握把，以及左上「原始掃描」／右上「處理結果」標籤。

import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import { useT } from '../i18n'
import { usePrefs } from '../state/prefsStore'
import { useShell } from '../state/shellStore'
import { useStore } from '../state/store'
import type { SceneManager } from '../viewer/SceneManager'
import { useWizardPatch } from './patchStore'
import {
  SPLIT_RATIO_DEFAULT,
  clampSplitRatio,
  useWizardSplitCompare,
} from './splitCompareStore'

export function SplitCompareOverlay({
  sceneRef,
}: {
  sceneRef: RefObject<SceneManager | null>
}) {
  const { t } = useT()
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const activePointerIdRef = useRef<number | null>(null)

  const noviceMode = usePrefs((s) => s.noviceMode)
  const workspace = useShell((s) => s.workspace)
  const fileName = useStore((s) => s.fileName)
  const triangleCount = useStore((s) => s.triangleCount)
  const step3Mode = useWizardPatch((s) => s.step3Mode)

  const active = useWizardSplitCompare((s) => s.active)
  const ratio = useWizardSplitCompare((s) => s.ratio)
  const dragging = useWizardSplitCompare((s) => s.dragging)
  const wizardStep = useWizardSplitCompare((s) => s.wizardStep)
  const setActive = useWizardSplitCompare((s) => s.setActive)
  const setRatio = useWizardSplitCompare((s) => s.setRatio)
  const setDragging = useWizardSplitCompare((s) => s.setDragging)

  const hasScan = Boolean(fileName) && triangleCount > 0
  const allowedStep = wizardStep === 1 || (wizardStep === 3 && step3Mode === 'patch')
  const available = noviceMode && workspace === 'elements' && hasScan && allowedStep
  const splitActive = available && active

  // 離開精靈、切換至非步驟 1 / 步驟 3 局部貼合塊，或無模型載入時，自動關閉分割對比
  useEffect(() => {
    if (!available && active) {
      setActive(false)
    }
  }, [available, active, setActive])

  // 同步 Three.js Scissor Split 開關與比例至 SceneManager
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    scene.setSplitCompare(splitActive, ratio)
  }, [sceneRef, splitActive, ratio, fileName, triangleCount])

  // 元件卸載（例如切至進階後處理或點拾取）時徹底關閉分割渲染並解除導覽鎖定
  useEffect(() => {
    return () => {
      activePointerIdRef.current = null
      document.body.style.cursor = ''
      sceneRef.current?.setSplitCompareDragging(false)
      sceneRef.current?.setSplitCompare(false)
      const st = useWizardSplitCompare.getState()
      if (st.active || st.dragging) st.reset()
    }
  }, [sceneRef])

  // 若分割模式在拖曳中途被外部關閉，確保釋放導覽鎖定與游標樣式
  useEffect(() => {
    if (!splitActive && dragging) {
      activePointerIdRef.current = null
      document.body.style.cursor = ''
      setDragging(false)
      sceneRef.current?.setSplitCompareDragging(false)
    }
  }, [splitActive, dragging, setDragging, sceneRef])

  const updateRatioFromClientX = (clientX: number) => {
    const el = overlayRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 1) return
    const next = clampSplitRatio((clientX - rect.left) / rect.width)
    setRatio(next)
    sceneRef.current?.setSplitCompare(true, next)
  }

  const endDrag = (target?: EventTarget | null, pointerId?: number) => {
    if (activePointerIdRef.current === null) return
    const capturedId = pointerId ?? activePointerIdRef.current
    activePointerIdRef.current = null
    if (target instanceof HTMLElement) {
      try {
        if (target.hasPointerCapture(capturedId)) {
          target.releasePointerCapture(capturedId)
        }
      } catch {
        // 忽略已失效之指標擷取
      }
    }
    document.body.style.cursor = ''
    setDragging(false)
    sceneRef.current?.setSplitCompareDragging(false)
  }

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType !== 'touch') return
    e.preventDefault()
    e.stopPropagation()
    e.nativeEvent.stopImmediatePropagation?.()
    activePointerIdRef.current = e.pointerId
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // 忽略部分環境不支援指標擷取
    }
    setDragging(true)
    sceneRef.current?.setSplitCompareDragging(true)
    document.body.style.cursor = 'ew-resize'
    updateRatioFromClientX(e.clientX)
  }

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return
    e.preventDefault()
    e.stopPropagation()
    updateRatioFromClientX(e.clientX)
  }

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return
    e.preventDefault()
    e.stopPropagation()
    endDrag(e.currentTarget, e.pointerId)
  }

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setRatio(SPLIT_RATIO_DEFAULT)
    sceneRef.current?.setSplitCompare(true, SPLIT_RATIO_DEFAULT)
  }

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.02
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      const next = clampSplitRatio(ratio - step)
      setRatio(next)
      sceneRef.current?.setSplitCompare(true, next)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      const next = clampSplitRatio(ratio + step)
      setRatio(next)
      sceneRef.current?.setSplitCompare(true, next)
    } else if (e.key === 'Home') {
      e.preventDefault()
      setRatio(SPLIT_RATIO_DEFAULT)
      sceneRef.current?.setSplitCompare(true, SPLIT_RATIO_DEFAULT)
    }
  }

  if (!splitActive) return null

  const pct = ratio * 100
  const leftPctStr = `${pct.toFixed(4)}%`
  const rightClipStr = `${(100 - pct).toFixed(4)}%`

  return (
    <div
      ref={overlayRef}
      className={dragging ? 'split-compare-overlay dragging' : 'split-compare-overlay'}
      data-test="split-compare-overlay"
    >
      {/* 左側標籤裁切層：僅顯示於分隔線左側 */}
      <div
        className="split-compare-side-layer"
        style={{ clipPath: `inset(0 ${rightClipStr} 0 0)` }}
        aria-hidden="true"
      >
        <div className="split-compare-badge split-compare-badge-left" data-test="split-compare-label-left">
          <span className="split-compare-badge-dot left" />
          <span>{t('wiz.split.original')}</span>
        </div>
      </div>

      {/* 右側標籤裁切層：僅顯示於分隔線右側，且自動避開右上角 ViewCube */}
      <div
        className="split-compare-side-layer"
        style={{ clipPath: `inset(0 0 0 ${leftPctStr})` }}
        aria-hidden="true"
      >
        <div className="split-compare-badge split-compare-badge-right" data-test="split-compare-label-right">
          <span className="split-compare-badge-dot right" />
          <span>{t('wiz.split.processed')}</span>
        </div>
      </div>

      {/* 垂直細分隔線與中央圓形左右雙箭頭拖曳握把 */}
      <div
        className={dragging ? 'split-compare-divider active' : 'split-compare-divider'}
        style={{ left: leftPctStr }}
        role="slider"
        tabIndex={0}
        aria-label={t('wiz.split.sliderAria')}
        aria-orientation="horizontal"
        aria-valuemin={5}
        aria-valuemax={95}
        aria-valuenow={Math.round(pct)}
        data-test="split-compare-divider"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onLostPointerCapture={(e) => endDrag(e.currentTarget, e.pointerId)}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        title={t('wiz.split.sliderTitle')}
      >
        <div className="split-compare-line" aria-hidden="true" />
        <div className="split-compare-handle" data-test="split-compare-handle" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 7l-5 5 5 5" />
            <path d="M15 7l5 5-5 5" />
          </svg>
        </div>
      </div>
    </div>
  )
}
