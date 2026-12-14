// SPDX-License-Identifier: AGPL-3.0-only
// 前處理精靈「左右拖曳分割線對比（Split-View Comparison）」前端狀態 Store

import { create } from 'zustand'
import type { WizardStep } from './WizardStepBar'

export const SPLIT_RATIO_MIN = 0.05
export const SPLIT_RATIO_MAX = 0.95
export const SPLIT_RATIO_DEFAULT = 0.5

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return SPLIT_RATIO_DEFAULT
  return Math.max(SPLIT_RATIO_MIN, Math.min(SPLIT_RATIO_MAX, ratio))
}

interface WizardSplitCompareState {
  /** 是否開啟左右分割對比（離開精靈或切離步驟 1 / 步驟 3 局部貼合塊時自動關閉） */
  active: boolean
  /** 垂直分隔線位置比例（0.05 ～ 0.95，預設 0.5 正中央） */
  ratio: number
  /** 使用者是否正在按住拖曳分隔線握把 */
  dragging: boolean
  /** 精靈目前停留之步驟（由 NoviceWizard 同步，供視口工具列與覆蓋層判斷可用性） */
  wizardStep: WizardStep

  setActive: (active: boolean) => void
  toggle: () => void
  setRatio: (ratio: number) => void
  setDragging: (dragging: boolean) => void
  setWizardStep: (step: WizardStep) => void
  reset: () => void
}

export const useWizardSplitCompare = create<WizardSplitCompareState>((set) => ({
  active: false,
  ratio: SPLIT_RATIO_DEFAULT,
  dragging: false,
  wizardStep: 1,

  setActive: (active) =>
    set((s) => ({
      active,
      ratio: active && !s.active ? SPLIT_RATIO_DEFAULT : s.ratio,
      dragging: active ? s.dragging : false,
    })),

  toggle: () =>
    set((s) => {
      const next = !s.active
      return {
        active: next,
        ratio: next ? SPLIT_RATIO_DEFAULT : s.ratio,
        dragging: false,
      }
    }),

  setRatio: (ratio) => set({ ratio: clampSplitRatio(ratio) }),

  setDragging: (dragging) => set({ dragging }),

  setWizardStep: (wizardStep) => set({ wizardStep }),

  reset: () =>
    set({
      active: false,
      ratio: SPLIT_RATIO_DEFAULT,
      dragging: false,
    }),
}))
