// SPDX-License-Identifier: AGPL-3.0-only
// Top-center floating high-contrast shortcut hint pill for Reverse Engineering.
// Dynamically adapts to Extrude, other feature previews, Sketch mode, and Idle.

import { useT } from '../../../src/i18n'
import { useReverse } from '../state/reStore'

export function ReverseHintPill() {
  const { t } = useT()
  const extrudeOpen = useReverse((s) => s.extrudeDraft !== null)
  const otherFeatureOpen = useReverse((s) => s.revolveDraft !== null || s.featureDraft !== null)
  const sketchOpen = useReverse((s) => s.sketchDraft !== null)
  const playback = useReverse((s) => s.playback !== null)

  if (playback) return null

  return (
    <div
      className="rev-hint-pill"
      data-test="reverse-hint-pill"
      role="status"
      aria-live="polite"
    >
      {extrudeOpen ? (
        <>
          <span>{t('rev.hint.dragHeight')}</span>
          <span className="rev-hint-dot" aria-hidden="true">·</span>
          <span>
            <kbd>B</kbd> {t('rev.hint.cycleBool')}
          </span>
          <span className="rev-hint-dot" aria-hidden="true">·</span>
          <span>
            <kbd>Enter</kbd> / <kbd>{t('rev.hint.middleClick')}</kbd> {t('rev.hint.confirm')}
          </span>
          <span className="rev-hint-dot" aria-hidden="true">·</span>
          <span>
            <kbd>Esc</kbd> {t('rev.hint.cancel')}
          </span>
        </>
      ) : otherFeatureOpen ? (
        <>
          <span>{t('rev.hint.dragValue')}</span>
          <span className="rev-hint-dot" aria-hidden="true">·</span>
          <span>
            <kbd>Enter</kbd> / <kbd>{t('rev.hint.middleClick')}</kbd> {t('rev.hint.confirm')}
          </span>
          <span className="rev-hint-dot" aria-hidden="true">·</span>
          <span>
            <kbd>Esc</kbd> {t('rev.hint.cancel')}
          </span>
        </>
      ) : sketchOpen ? (
        <>
          <span>{t('rev.hint.sketchClick')}</span>
          <span className="rev-hint-dot" aria-hidden="true">·</span>
          <span>
            <kbd>Esc</kbd> {t('rev.hint.cancelTool')}
          </span>
        </>
      ) : (
        <>
          <span>{t('rev.hint.idleClick')}</span>
          <span className="rev-hint-dot" aria-hidden="true">·</span>
          <span>
            <kbd>Ctrl+Z</kbd> {t('rev.hint.undo')}
          </span>
        </>
      )}
    </div>
  )
}
