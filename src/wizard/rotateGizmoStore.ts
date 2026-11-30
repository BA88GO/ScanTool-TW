// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 2 互動式 3D 旋轉控制器（仿 Shapr3D）獨立狀態 Store。
// 僅管理前端 UI 與 3D 預覽圖層狀態，不修改 src/core/ 或任何 Worker。

import { create } from 'zustand'
import type { Rigid } from '../core/deviation/rigid'

export type RotateAxis = 'X' | 'Y' | 'Z'

/** 吸附角度步進（0 代表「自由」模式，精準至 0.01°） */
export type SnapStep = 90 | 15 | 5 | 1 | 0

export interface FloatingLabelPos {
  x: number
  y: number
  visible: boolean
}

export interface RotateGizmoController {
  /** 還原預覽偏移並回傳累積的最終 Rigid（若無實質旋轉則回傳 null） */
  takeFinalRigid(): Rigid | null
  /** 還原 3D 預覽並重置所有累積旋轉 */
  cancelPreview(): void
  /** 由懸浮角度標籤手動輸入精確角度（度） */
  setActiveAngleDeg(deg: number): void
  /** 直接選中某個軸向（顯示其量角器與標籤） */
  selectAxis(axis: RotateAxis): void
}

let activeController: RotateGizmoController | null = null

export function registerRotateController(ctrl: RotateGizmoController | null): void {
  activeController = ctrl
}

export function getRotateController(): RotateGizmoController | null {
  return activeController
}

interface RotateGizmoState {
  /** 是否正處於 3D 互動旋轉模式 */
  active: boolean
  /** 目前選擇的吸附步進（預設 15°） */
  snapStep: SnapStep
  /** 游標目前懸停的軸向圓環 */
  hoveredAxis: RotateAxis | null
  /** 目前選中／正在拖曳的軸向 */
  activeAxis: RotateAxis | null
  /** 目前選中軸向的旋轉角度（度） */
  activeDeg: number
  /** 是否正在左鍵拖曳旋轉環 */
  dragging: boolean
  /** 拖曳時是否按住 Shift 暫時切換為自由微調 */
  shiftFree: boolean
  /** 本次進入模式後是否有尚未寫入的旋轉變動 */
  hasChanges: boolean
  /** 正在寫入底層 Worker 中 */
  committing: boolean
  /** 懸浮角度標籤在視口容器內的 2D 座標 */
  labelPos: FloatingLabelPos

  enter(): void
  exit(): void
  setSnapStep(step: SnapStep): void
  setHoveredAxis(axis: RotateAxis | null): void
  setInteraction(patch: {
    activeAxis?: RotateAxis | null
    activeDeg?: number
    dragging?: boolean
    shiftFree?: boolean
    hasChanges?: boolean
  }): void
  setLabelPos(pos: FloatingLabelPos): void
  setCommitting(on: boolean): void
}

const INITIAL_LABEL: FloatingLabelPos = { x: 0, y: 0, visible: false }

export const useWizardRotate = create<RotateGizmoState>((set) => ({
  active: false,
  snapStep: 15,
  hoveredAxis: null,
  activeAxis: null,
  activeDeg: 0,
  dragging: false,
  shiftFree: false,
  hasChanges: false,
  committing: false,
  labelPos: INITIAL_LABEL,

  enter: () =>
    set({
      active: true,
      hoveredAxis: null,
      activeAxis: null,
      activeDeg: 0,
      dragging: false,
      shiftFree: false,
      hasChanges: false,
      committing: false,
      labelPos: INITIAL_LABEL,
    }),

  exit: () =>
    set({
      active: false,
      hoveredAxis: null,
      activeAxis: null,
      activeDeg: 0,
      dragging: false,
      shiftFree: false,
      hasChanges: false,
      committing: false,
      labelPos: INITIAL_LABEL,
    }),

  setSnapStep: (snapStep) => set({ snapStep }),

  setHoveredAxis: (hoveredAxis) => set({ hoveredAxis }),

  setInteraction: (patch) => set((s) => ({ ...s, ...patch })),

  setLabelPos: (labelPos) =>
    set((s) => {
      if (
        s.labelPos.visible === labelPos.visible &&
        Math.abs(s.labelPos.x - labelPos.x) < 0.5 &&
        Math.abs(s.labelPos.y - labelPos.y) < 0.5
      ) {
        return s
      }
      return { labelPos }
    }),

  setCommitting: (committing) => set({ committing }),
}))
