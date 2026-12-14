// SPDX-License-Identifier: AGPL-3.0-only
// 輕量「?」懸浮提示元件（Portal 固定定位，避免被左側捲動容器裁切，支援淺／深雙主題）

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../i18n'

export interface InfoTooltipProps {
  /** 1～2 句白話說明文字 */
  text: string
  /** 無障礙標籤（預設為「功能說明」） */
  label?: string
}

const TOOLTIP_MAX_WIDTH = 228
const GAP_PX = 8
const VIEWPORT_PAD = 10

export function InfoTooltip({ text, label }: InfoTooltipProps) {
  const { t } = useT()
  const ariaLabel = label ?? t('wiz.tooltip.helpAria')
  const btnRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  const updatePos = useCallback(() => {
    const el = btnRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight

    // 優先顯示於圖示右側（左側欄不遮擋且不被裁切），若右側空間不足則改顯示於上方
    let left = r.right + GAP_PX
    let top = r.top + r.height / 2

    if (left + TOOLTIP_MAX_WIDTH + VIEWPORT_PAD > vw) {
      left = Math.max(VIEWPORT_PAD, Math.min(r.left - TOOLTIP_MAX_WIDTH / 2, vw - TOOLTIP_MAX_WIDTH - VIEWPORT_PAD))
      top = Math.max(VIEWPORT_PAD + 24, r.top - GAP_PX)
    } else {
      top = Math.max(VIEWPORT_PAD + 24, Math.min(top, vh - VIEWPORT_PAD - 24))
    }

    setPos({ top, left })
  }, [])

  const show = () => {
    updatePos()
    setOpen(true)
  }

  const hide = () => {
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const onScrollOrResize = () => updatePos()
    window.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [open, updatePos])

  return (
    <span className="wizard-info-wrap">
      <button
        ref={btnRef}
        type="button"
        className="wizard-info-btn"
        aria-label={ariaLabel}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={(e) => {
          e.stopPropagation()
          if (open) hide()
          else show()
        }}
      >
        ?
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            className="wizard-info-popover"
            role="tooltip"
            style={{ top: pos.top, left: pos.left, maxWidth: TOOLTIP_MAX_WIDTH }}
          >
            {text}
          </div>,
          document.body,
        )}
    </span>
  )
}
