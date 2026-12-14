// SPDX-License-Identifier: AGPL-3.0-only
// The curvature comb's switch and its two settings — the same row in the 2D
// Measure panel, under the sheet's edges, and in the 3D Measure panel, under
// the sections: one comb, drawn on both. Off when the app opens.

import { COMB_WINDOW_MAX, COMB_WINDOW_MIN } from '../core/flat/curvature'
import { COMB_SCALE_MAX, COMB_SCALE_MIN, useComb } from '../state/combStore'
import { useLength } from '../app/useUnits'
import { InfoDot } from './InfoDot'
import { NumberField } from './NumberField'
import { useT } from '../i18n'

export function CombControls({ where: _where }: { where: 'sheet' | 'part' }) {
  const { t } = useT()
  const on = useComb((s) => s.on)
  const smoothing = useComb((s) => s.window)
  const scale = useComb((s) => s.scale)
  const { setOn, setWindow, setScale } = useComb.getState()
  const len = useLength()
  return (
    <>
      <label className="checkrow">
        <input type="checkbox" data-test="comb-show" checked={on} onChange={(e) => setOn(e.target.checked)} />
        <span>{t('coord.comb.label')}</span>
        <InfoDot title={t('coord.comb.label')}>
          <p>{t('coord.comb.infoP1')}</p>
          <p>{t('coord.comb.infoP2')}</p>
          <p>{t('coord.comb.infoP3')}</p>
        </InfoDot>
      </label>
      {on && (
        <>
          <input
            className="slider"
            type="range"
            data-test="comb-window-slider"
            aria-label={t('coord.comb.smoothing')}
            min={Math.log10(COMB_WINDOW_MIN)}
            max={Math.log10(COMB_WINDOW_MAX)}
            step={0.01}
            // Logarithmic: a fine scan's 0.3 mm and a rough one's 10 mm both
            // want room on it.
            value={Math.log10(smoothing)}
            onChange={(e) => setWindow(len.fromDisplay(Number(len.toDisplay(10 ** Number(e.target.value)).toPrecision(2))))}
          />
          <NumberField
            label={t('coord.comb.smoothing')}
            testId="comb-window"
            value={smoothing}
            step={0.1}
            min={COMB_WINDOW_MIN}
            kind="length"
            onCommit={setWindow}
            hint={t('coord.comb.smoothingHint')}
          />
          <label className="field">
            <span>{t('coord.comb.scale')}</span>
            <input
              type="range"
              data-test="comb-scale"
              min={Math.log2(COMB_SCALE_MIN)}
              max={Math.log2(COMB_SCALE_MAX)}
              step={0.05}
              value={Math.log2(scale)}
              onChange={(e) => setScale(Number((2 ** Number(e.target.value)).toPrecision(2)))}
              title={t('coord.comb.scaleTitle', { scale: scale.toPrecision(2) })}
            />
          </label>
        </>
      )}
    </>
  )
}
