// SPDX-License-Identifier: AGPL-3.0-only
// Frontend-only bilingual formatting for CAD kernel error messages,
// feature creation button labels, and sketch plane labels.

import {
  formatBodyNameI18n,
  formatCadErrorI18n,
  formatCreateFeatureButtonI18n,
  formatFeatureNameI18n,
  formatPlaneLabelI18n,
} from '../../../src/i18n'

/** Translate common OCCT / CAD kernel error messages according to active UI language. */
export function formatCadErrorZh(msg: string | null | undefined): string {
  return formatCadErrorI18n(msg)
}

/** Format body names such as "Solid 1" according to active UI language. */
export function formatBodyNameZh(name: string | null | undefined): string | null {
  return formatBodyNameI18n(name)
}

/** Display-only localization for feature tree & button names. */
export function formatFeatureNameZh(name: string): string {
  return formatFeatureNameI18n(name)
}

/** Format "Create {kind} on {body}" button labels according to active UI language. */
export function formatCreateFeatureButtonZh(
  kind: string,
  fallbackTitle: string,
  bodyNamed: string | null | undefined,
): string {
  return formatCreateFeatureButtonI18n(kind, fallbackTitle, bodyNamed)
}

/** Format sketch plane labels such as "XZ plane at Y = 0 mm" according to active UI language. */
export function formatPlaneLabelZh(label: string): string {
  return formatPlaneLabelI18n(label)
}
