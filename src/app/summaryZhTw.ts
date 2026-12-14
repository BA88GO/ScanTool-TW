// SPDX-License-Identifier: AGPL-3.0-only
// Frontend bilingual formatter for clipboard summaries (3D and 2D).
// Translates the plain-text reports produced by core summary builders without
// modifying src/core/ or any worker files.

import { formatFlatReportI18n, formatSummaryI18n } from '../i18n'

/** Format 3D measurement summary for clipboard in the active UI language. */
export function formatSummaryZhTw(rawSummary: string): string {
  return formatSummaryI18n(rawSummary)
}

/** Format 2D measurement report for clipboard in the active UI language. */
export function formatFlatReportZhTw(rawReport: string): string {
  return formatFlatReportI18n(rawReport)
}
