// SPDX-License-Identifier: AGPL-3.0-only
// UI-layer bilingual translation helpers for labels and dynamic strings
// originating from src/core/.

import type { SigmaPreset } from '../core/types'
import {
  SIGMA_LABELS_ZH_I18N,
  zhElementNounI18n,
  zhFitDetailI18n,
  zhMethodHintI18n,
  zhMethodLabelI18n,
  zhParamLabelI18n,
  zhShadowTextI18n,
  zhSlotLabelI18n,
  zhWorldPlaneNameI18n,
} from '../i18n'

export function zhElementNoun(noun: string): string {
  return zhElementNounI18n(noun)
}

export function zhElementLabel(label: string): string {
  return zhElementNounI18n(label)
}

export function zhMethodLabel(label: string): string {
  return zhMethodLabelI18n(label)
}

export function zhMethodHint(hint: string): string {
  return zhMethodHintI18n(hint)
}

export function zhSlotLabel(label: string): string {
  return zhSlotLabelI18n(label)
}

export function zhParamLabel(label: string): string {
  return zhParamLabelI18n(label)
}

export const SIGMA_LABELS_ZH: Record<SigmaPreset, string> = SIGMA_LABELS_ZH_I18N

export function zhWorldPlaneName(name: string): string {
  return zhWorldPlaneNameI18n(name)
}

/** Translate dynamic fit detail strings from core/summary.ts when in zh-TW mode. */
export function zhFitDetail(detail: string): string {
  return zhFitDetailI18n(detail)
}

/** Translate dynamic shadow readout strings from core/section/shadow.ts when in zh-TW mode. */
export function zhShadowText(text: string): string {
  return zhShadowTextI18n(text)
}
