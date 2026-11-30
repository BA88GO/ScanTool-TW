// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 2「點面放平底面（貼平 Z=0）」獨立前端狀態 Store（不更動 src/core/ 與 Worker）。

import { create } from 'zustand'

export interface FlattenBottomFeedback {
  id: number
  kind: 'ok' | 'err'
  text: string
}

interface FlattenBottomState {
  active: boolean
  committing: boolean
  feedback: FlattenBottomFeedback | null
  enter: () => void
  exit: () => void
  setCommitting: (committing: boolean) => void
  setFeedback: (kind: 'ok' | 'err', text: string) => void
  clearFeedback: () => void
}

let feedbackSeq = 0

export const useWizardFlattenBottom = create<FlattenBottomState>((set) => ({
  active: false,
  committing: false,
  feedback: null,
  enter: () => set({ active: true, committing: false }),
  exit: () => set({ active: false, committing: false }),
  setCommitting: (committing) => set({ committing }),
  setFeedback: (kind, text) => set({ feedback: { id: ++feedbackSeq, kind, text } }),
  clearFeedback: () => set({ feedback: null }),
}))
