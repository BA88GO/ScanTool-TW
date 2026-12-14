// SPDX-License-Identifier: AGPL-3.0-only
// Frontend bilingual display helpers for 3D/2D measurement cards,
// GD&T tolerance descriptions, calculation details, and 3D floating pin labels.
// Purely display-layer: never mutates internal IDs, store values, or core code.

import type { DimensionUnit, Limit, Verdict } from '../core/dimensions'
import type { DisplayUnits } from '../core/units'
import {
  formatCompactToleranceI18n,
  formatDimensionNoteI18n,
  localizeFlatMethodHintI18n,
  localizeMeasureNameI18n,
  localizeToleranceHintI18n,
} from '../i18n'

export function localizeToleranceHint(typeId: string, fallbackHint: string): string {
  return localizeToleranceHintI18n(typeId, fallbackHint)
}

/** Unified bilingual translator for dimension & tolerance notes,
 *  subtitles, calculation details, warnings, and 3D floating pin notes. */
export function formatDimensionNoteZh(text: string): string {
  return formatDimensionNoteI18n(text)
}

export function localizeToleranceDetail(text: string): string {
  return formatDimensionNoteI18n(text)
}

/** Localize default English element/tolerance/dimension names while keeping
 *  numbers, separators, and custom user names intact. */
export function localizeMeasureName(name: string): string {
  return localizeMeasureNameI18n(name)
}

export function localizeFlatMethodHint(fallbackHint: string): string {
  return localizeFlatMethodHintI18n(fallbackHint)
}

export interface CompactToleranceDisplay {
  badge: { text: string; pass: boolean }
  /** Single-line subtitle for the 3D floating pin label. */
  pinSub: string
  /** Single-line summary for the left dimension card. */
  cardLine: string
}

/** Build compact, high-contrast tolerance display strings for both the 3D pin
 *  label and the left-panel dimension card. */
export function formatCompactTolerance(
  verdict: Verdict,
  limit: Limit | undefined,
  dimUnit: DimensionUnit = 'mm',
  displayUnits: DisplayUnits = 'mm',
): CompactToleranceDisplay {
  return formatCompactToleranceI18n(verdict, limit, dimUnit, displayUnits)
}
