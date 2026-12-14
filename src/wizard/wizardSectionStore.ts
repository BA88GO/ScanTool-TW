// SPDX-License-Identifier: AGPL-3.0-only
// 精靈面板多剖面管理與 2D 細修結果的前端狀態儲存庫。
// 保存：各剖面經 SectionEditorModal 細修後的 2D 幾何資料，以及步驟 4 多圖層 DXF 的勾選狀態。

import { create } from 'zustand'
import type { Section } from '../state/sectionModel'
import { extractSection2D, type Section2DData } from './sectionGeometry'
import type { ExportCurveMode } from './splineFitter'

interface WizardSectionState {
  /** 已細修過的剖面 2D 幾何資料，以 section.id 為鍵 */
  editedById: Record<number, Section2DData>
  /** 已細修剖面在 3D 主畫面中被使用者手動隱藏的 section.id 集合 */
  hiddenEditedIds: Record<number, true>
  /** 使用者明確取消勾選（不納入多圖層 DXF 匯出）的 section.id 集合；預設全數勾選 */
  uncheckedIds: Record<number, true>
  /** 正在 SectionEditorModal 開啟細修的剖面 ID（null 表示關閉） */
  editingSectionId: number | null
  /** 剖面匯出零件外型模式：'sharp'（方正機械件／保角精簡，預設）、'spline'（有機弧面件／平滑曲線）或 'polyline'（原始折線） */
  exportCurveMode: ExportCurveMode
  /** 平滑曲線模式之平滑強度／簡化公差（單位 mm，範圍 0.1～1.5，預設 0.4） */
  splineToleranceMm: number
  /** 保角精簡折線模式之 RDP 簡化公差（單位 mm，範圍 0.00～0.50，預設 0.08；0 時跳過簡化） */
  sharpToleranceMm: number

  openEditor: (id: number) => void
  closeEditor: () => void
  saveEdited: (id: number, data: Section2DData) => void
  clearEdited: (id: number) => void
  toggleEditedVisible: (id: number) => void
  toggleChecked: (id: number) => void
  setAllChecked: (ids: readonly number[], checked: boolean) => void
  setExportCurveMode: (mode: ExportCurveMode) => void
  setSplineToleranceMm: (tol: number) => void
  setSharpToleranceMm: (tol: number) => void
  pruneMissing: (validIds: readonly number[]) => void
  resetAll: () => void
}

export const useWizardSections = create<WizardSectionState>()((set) => ({
  editedById: {},
  hiddenEditedIds: {},
  uncheckedIds: {},
  editingSectionId: null,
  exportCurveMode: 'sharp',
  splineToleranceMm: 0.4,
  sharpToleranceMm: 0.08,

  openEditor: (id) => set({ editingSectionId: id }),
  closeEditor: () => set({ editingSectionId: null }),

  saveEdited: (id, data) =>
    set((s) => {
      const nextHidden = { ...s.hiddenEditedIds }
      delete nextHidden[id]
      return {
        editedById: { ...s.editedById, [id]: data },
        hiddenEditedIds: nextHidden,
      }
    }),

  clearEdited: (id) =>
    set((s) => {
      if (!(id in s.editedById) && !(id in s.hiddenEditedIds)) return {}
      const next = { ...s.editedById }
      delete next[id]
      const nextHidden = { ...s.hiddenEditedIds }
      delete nextHidden[id]
      return { editedById: next, hiddenEditedIds: nextHidden }
    }),

  toggleEditedVisible: (id) =>
    set((s) => {
      const next = { ...s.hiddenEditedIds }
      if (next[id]) delete next[id]
      else next[id] = true
      return { hiddenEditedIds: next }
    }),

  toggleChecked: (id) =>
    set((s) => {
      const next = { ...s.uncheckedIds }
      if (next[id]) delete next[id]
      else next[id] = true
      return { uncheckedIds: next }
    }),

  setAllChecked: (ids, checked) =>
    set(() => {
      if (checked) return { uncheckedIds: {} }
      const next: Record<number, true> = {}
      for (const id of ids) next[id] = true
      return { uncheckedIds: next }
    }),

  setExportCurveMode: (mode) => set({ exportCurveMode: mode }),

  setSplineToleranceMm: (tol) =>
    set({
      splineToleranceMm: Math.max(0.1, Math.min(1.5, Math.round(tol * 100) / 100)),
    }),

  setSharpToleranceMm: (tol) =>
    set({
      sharpToleranceMm: Math.max(0, Math.min(0.5, Math.round(tol * 100) / 100)),
    }),

  pruneMissing: (validIds) =>
    set((s) => {
      const keep = new Set(validIds)
      let changed = false
      const nextEdited: Record<number, Section2DData> = {}
      for (const [k, v] of Object.entries(s.editedById)) {
        const id = Number(k)
        if (keep.has(id)) nextEdited[id] = v
        else changed = true
      }
      const nextHidden: Record<number, true> = {}
      for (const k of Object.keys(s.hiddenEditedIds)) {
        const id = Number(k)
        if (keep.has(id)) nextHidden[id] = true
        else changed = true
      }
      const nextUnchecked: Record<number, true> = {}
      for (const k of Object.keys(s.uncheckedIds)) {
        const id = Number(k)
        if (keep.has(id)) nextUnchecked[id] = true
        else changed = true
      }
      const nextEditing = s.editingSectionId !== null && !keep.has(s.editingSectionId) ? null : s.editingSectionId
      if (!changed && nextEditing === s.editingSectionId) return {}
      return {
        editedById: nextEdited,
        hiddenEditedIds: nextHidden,
        uncheckedIds: nextUnchecked,
        editingSectionId: nextEditing,
      }
    }),

  resetAll: () => set({ editedById: {}, hiddenEditedIds: {}, uncheckedIds: {}, editingSectionId: null }),
}))

/**
 * 取得剖面最新可用的 2D 幾何資料：
 * 若已有細修紀錄且底層 cutKey 仍一致（未被重新擺正或移動平面），沿用細修結果；
 * 否則即時從 Section 萃取最新世界對齊 2D 線段。
 */
export function resolveSection2D(sec: Section, editedById: Record<number, Section2DData>): Section2DData {
  const saved = editedById[sec.id]
  const currentKey = sec.cutKey ?? ''
  if (saved && saved.sourceCutKey === currentKey) {
    return saved
  }
  return extractSection2D(sec)
}
