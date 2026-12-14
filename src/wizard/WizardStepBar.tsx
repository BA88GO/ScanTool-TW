// SPDX-License-Identifier: AGPL-3.0-only
// 畫布中上方「四步驟膠囊列」與防遮擋垂直堆疊提示條容器（WizardStepBar）
// 僅於「前處理精靈」模式下隨 NoviceWizard 掛載顯示；切換至「進階後處理」時自動卸載隱藏。

import { t, useT, type Lang } from '../i18n'
import type { HoleBrushTool, HoleRepairMode } from './holeRepairStore'
import type { PatchBrushTool, Step3Mode } from './patchStore'

export type WizardStep = 1 | 2 | 3 | 4

export interface WizardStepItem {
  num: WizardStep
  label: string
  done: boolean
  warn?: boolean
}

export interface WizardTopBannerInfo {
  text: string
  tone: 'blue' | 'purple' | 'amber'
  actionLabel?: string
  onAction?: () => void
  testId?: string
}

export interface WizardStepBarProps {
  steps: readonly WizardStepItem[]
  activeStep: WizardStep
  onSelectStep: (step: WizardStep) => void
  banner: WizardTopBannerInfo | null
}

/** 依據目前作用中的 3D 互動模式產生統一的操作提示條資訊（零 Emoji） */
export function resolveWizardTopBanner(params: {
  lang?: Lang
  flattenActive: boolean
  flattenCommitting: boolean
  onCancelFlatten: () => void
  pickingBaseFace: boolean
  onCancelPickBaseFace: () => void
  holePanelOpen: boolean
  holeMode: HoleRepairMode
  holeBrushTool: HoleBrushTool
  onExitPolygonCrop: () => void
  onCancelSmooth: () => void
  onExitTakeoff: () => void
  onStopHoleBrush: () => void
  step3Mode: Step3Mode
  patchBrushTool: PatchBrushTool
  onStopPatchBrush: () => void
}): WizardTopBannerInfo | null {
  const tr = (key: string) => t(key, undefined, params.lang)

  if (params.flattenActive) {
    return {
      text: params.flattenCommitting
        ? tr('wiz.stepbar.flattenCommitting')
        : tr('wiz.stepbar.flattenPrompt'),
      tone: 'blue',
      actionLabel: params.flattenCommitting ? undefined : tr('wiz.stepbar.cancel'),
      onAction: params.flattenCommitting ? undefined : params.onCancelFlatten,
      testId: 'flatten-bottom-banner',
    }
  }

  if (params.pickingBaseFace) {
    return {
      text: tr('wiz.stepbar.pickBasePrompt'),
      tone: 'blue',
      actionLabel: tr('wiz.stepbar.cancel'),
      onAction: params.onCancelPickBaseFace,
      testId: 'pick-base-banner',
    }
  }

  if (params.holePanelOpen && params.holeMode === 'crop') {
    return {
      text: tr('wiz.stepbar.polygonCropPrompt'),
      tone: 'amber',
      actionLabel: tr('wiz.stepbar.done'),
      onAction: params.onExitPolygonCrop,
      testId: 'polygon-crop-banner',
    }
  }

  if (params.holePanelOpen && params.holeMode === 'smooth') {
    return {
      text: tr('wiz.stepbar.smoothBrushPrompt'),
      tone: 'blue',
      actionLabel: tr('wiz.stepbar.done'),
      onAction: params.onCancelSmooth,
      testId: 'smooth-brush-banner',
    }
  }

  if (params.holePanelOpen && params.holeMode === 'takeoff') {
    return {
      text: tr('wiz.stepbar.takeoffBrushPrompt'),
      tone: 'blue',
      actionLabel: tr('wiz.stepbar.done'),
      onAction: params.onExitTakeoff,
      testId: 'takeoff-brush-banner',
    }
  }

  if (params.holePanelOpen && params.holeMode === 'brush' && params.holeBrushTool !== 'off') {
    const toolText =
      params.holeBrushTool === 'wand'
        ? tr('wiz.stepbar.holeWandPrompt')
        : params.holeBrushTool === 'paint'
          ? tr('wiz.stepbar.holePaintPrompt')
          : tr('wiz.stepbar.holeErasePrompt')
    return {
      text: toolText,
      tone: params.holeBrushTool === 'wand' ? 'purple' : 'amber',
      actionLabel: tr('wiz.stepbar.done'),
      onAction: params.onStopHoleBrush,
      testId: 'hole-brush-banner',
    }
  }

  if (params.step3Mode === 'patch' && params.patchBrushTool !== 'off') {
    const toolText =
      params.patchBrushTool === 'wand'
        ? tr('wiz.stepbar.patchWandPrompt')
        : params.patchBrushTool === 'paint'
          ? tr('wiz.stepbar.patchPaintPrompt')
          : tr('wiz.stepbar.patchErasePrompt')
    return {
      text: toolText,
      tone: params.patchBrushTool === 'wand' ? 'purple' : 'blue',
      actionLabel: tr('wiz.stepbar.done'),
      onAction: params.onStopPatchBrush,
      testId: 'patch-brush-banner',
    }
  }

  return null
}

/** 將提示文字中的按鍵名渲染為高對比鍵帽標籤 */
function renderBannerText(text: string) {
  const parts = text.split(/\b(Shift|Esc|Enter|Backspace)\b/g)
  return parts.map((part, idx) =>
    part === 'Shift' || part === 'Esc' || part === 'Enter' || part === 'Backspace' ? (
      <kbd key={idx} className="wizard-kbd">
        {part}
      </kbd>
    ) : (
      part
    ),
  )
}

export function WizardStepBar({ steps, activeStep, onSelectStep, banner }: WizardStepBarProps) {
  const { t } = useT()
  return (
    <div className="wizard-top-stack" data-test="wizard-top-stack">
      <nav
        className="wizard-stepbar"
        role="tablist"
        aria-label={t('wiz.stepbar.navAria')}
        data-test="wizard-stepbar"
      >
        {steps.map((st) => {
          const isActive = st.num === activeStep
          const cls = [
            'wizard-stepbar-btn',
            isActive ? 'active' : '',
            st.done ? 'done' : '',
            !st.done && st.warn ? 'warn' : '',
          ]
            .filter(Boolean)
            .join(' ')
          return (
            <button
              key={st.num}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={cls}
              data-test={`wizard-stepbar-${st.num}`}
              onClick={() => onSelectStep(st.num)}
              title={t('wiz.stepbar.stepTitle', { num: st.num, label: st.label })}
            >
              <span className="wizard-stepbar-num" aria-hidden="true">
                {st.num}
              </span>
              <span className="wizard-stepbar-label">{st.label}</span>
            </button>
          )
        })}
      </nav>

      {banner && (
        <div
          className={`wizard-top-banner tone-${banner.tone}`}
          data-test={banner.testId ?? 'wizard-top-banner'}
          role="status"
        >
          <span className="wizard-top-banner-dot" aria-hidden="true" />
          <span className="wizard-top-banner-text">{renderBannerText(banner.text)}</span>
          {banner.actionLabel && banner.onAction && (
            <button
              type="button"
              className="wizard-top-banner-btn"
              data-test={banner.testId === 'flatten-bottom-banner' ? 'flatten-bottom-cancel' : 'wizard-top-banner-action'}
              onClick={banner.onAction}
            >
              {banner.actionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
