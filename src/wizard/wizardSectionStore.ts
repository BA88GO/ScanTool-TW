// SPDX-License-Identifier: AGPL-3.0-only
// 精靈面板多剖面管理與 2D 細修結果的前端狀態儲存庫。
// 保存：各剖面經 SectionEditorModal 細修後的 2D 幾何資料，以及步驟 4 多圖層 DXF 的勾選狀態。

import { create } from 'zustand'
import type { Section } from '../state/sectionModel'
import { extractSection2D, type Section2DData } from './sectionGeometry'

interface WizardSectionState {
  /** 已細修過的剖面 2D 幾何資料，以 section.id 為鍵 */
  editedById: Record<number, Section2DData>
  /** 使用者明確取消勾選（不納入多圖層 DXF 匯出）的 section.id 集合；預設全數勾選 */
  uncheckedIds: Record<number, true>
  /** 正在 SectionEditorModal 開啟細修的剖面 ID（null 表示關閉） */
  editingSectionId: number | null

  openEditor: (id: number) => void
  closeEditor: () => void
  saveEdited: (id: number, data: Section2DData) => void
  clearEdited: (id: number) => void
  toggleChecked: (id: number) => void
  setAllChecked: (ids: readonly number[], checked: boolean) => void
  pruneMissing: (validIds: readonly number[]) => void
  resetAll: () => void
}

export const useWizardSections = create<WizardSectionState>()((set) => ({
  editedById: {},
  uncheckedIds: {},
  editingSectionId: null,

  openEditor: (id) => set({ editingSectionId: id }),
  closeEditor: () => set({ editingSectionId: null }),

  saveEdited: (id, data) =>
    set((s) => ({
      editedById: { ...s.editedById, [id]: data },
    })),

  clearEdited: (id) =>
    set((s) => {
      if (!(id in s.editedById)) return {}
      const next = { ...s.editedById }
      delete next[id]
      return { editedById: next }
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
      const nextUnchecked: Record<number, true> = {}
      for (const k of Object.keys(s.uncheckedIds)) {
        const id = Number(k)
        if (keep.has(id)) nextUnchecked[id] = true
        else changed = true
      }
      const nextEditing = s.editingSectionId !== null && !keep.has(s.editingSectionId) ? null : s.editingSectionId
      if (!changed && nextEditing === s.editingSectionId) return {}
      return { editedById: nextEdited, uncheckedIds: nextUnchecked, editingSectionId: nextEditing }
    }),

  resetAll: () => set({ editedById: {}, uncheckedIds: {}, editingSectionId: null }),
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
