// SPDX-License-Identifier: AGPL-3.0-only
// Fill holes: the gaps in the scan under a size closed, flat or following
// the surface round them.

import { useLength } from '../../../../src/app/useUnits'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { useMeshTools } from '../../state/meshStore'
import { SurveyWait } from '../SurveyWait'
import { count, typedLen } from '../meshFormat'

export function HolesTool({ ready, busy, onFill }: { ready: boolean; busy: boolean; onFill: () => void }) {
  const holeSize = useMeshTools((s) => s.holeSize)
  const setHoleSize = useMeshTools((s) => s.setHoleSize)
  const fillMode = useMeshTools((s) => s.fillMode)
  const setFillMode = useMeshTools((s) => s.setFillMode)
  const survey = useMeshTools((s) => s.holeSurvey)
  const editing = useMeshTools((s) => s.editing)
  const len = useLength()
  // A count for another size than the one in the field is on its way out.
  const s = survey && survey.maxSize === holeSize ? survey : null
  const holes = (n: number) => `${count(n)} 個孔洞`

  return (
    <div className="group" data-test="holes-tool">
      <div className="sec-head">
        自動補洞
        <InfoDot title="自動補洞">
          <p>
            掃描時常因死角、盲孔底部或反光而產生破洞。最大跨距小於下方門檻的開放邊界會以橘色圓環標示為待補孔洞；較大的開放邊界則維持開啟。
          </p>
          <p>
            <b>曲面順接</b>會沿周圍曲率平滑過渡；<b>平面封口</b>則以最緊繃的平面直接封閉邊界。按 <b>Ctrl+Z</b> 可復原補洞。
          </p>
        </InfoDot>
      </div>

      <NumberField
        label="最大補洞跨距"
        testId="holes-size"
        value={holeSize}
        step={0.5}
        min={0.001}
        kind="length"
        disabled={busy}
        onCommit={setHoleSize}
        hint="最大跨距小於此值的開放邊界將視為待補孔洞，預設為零件尺寸的二十分之一。"
      />

      <div className="field">
        <span>補面模式</span>
        <div className="moderow" role="radiogroup" aria-label="補面模式">
          {(['curved', 'flat'] as const).map((mode) => (
            <button
              key={mode}
              role="radio"
              aria-checked={fillMode === mode}
              className={fillMode === mode ? 'on' : undefined}
              data-test={`fill-${mode}`}
              disabled={busy}
              onClick={() => setFillMode(mode)}
              title={
                mode === 'curved'
                  ? '沿周圍曲面曲率平滑過渡填補孔洞'
                  : '以最緊繃的平面直接封閉邊界'
              }
            >
              {mode === 'curved' ? '曲面順接' : '平面封口'}
            </button>
          ))}
        </div>
      </div>

      {ready && !s && <SurveyWait looking="正在偵測孔洞..." />}
      {s && (
        <>
          <div className="kv" data-test="holes-rims">
            <span className="name">掃描件開放邊界總數</span>
            <b>{count(s.rims)}</b>
          </div>
          <div className="kv" data-test="holes-count">
            <span className="name">小於 {typedLen(s.maxSize, len.units)} 的孔洞</span>
            <b>{count(s.holes)}</b>
          </div>
          {s.holes > 0 && (
            <p className="hint" data-test="holes-gap">
              已於模型上以橘色圓環標示 — 點擊單一圓環可僅填補該孔洞。最大待補孔洞為{' '}
              {len.fmt(s.largestHole!, 2)}
              {s.smallestOpen !== null ? `，保留開啟之最小邊界為 ${len.fmt(s.smallestOpen, 2)}` : ''}。
            </p>
          )}
          {s.rims === 0 && (
            <p className="hint" data-test="holes-closed">
              此掃描件已完全封閉，沒有任何開放邊界。
            </p>
          )}
          {s.rims > 0 && s.holes === 0 && (
            <p className="hint" data-test="holes-none">
              沒有小於此門檻的孔洞 — 目前最小開放邊界跨距為 {len.fmt(s.smallestOpen!, 2)}。
            </p>
          )}
        </>
      )}

      <button
        className="primary block"
        data-test="fill-holes"
        data-confirm={1}
        disabled={!ready || busy || !s || s.holes === 0}
        onClick={onFill}
      >
        {editing ? (
          <>
            <span className="spinner" />
            補洞中...
          </>
        ) : s && s.holes > 0 ? (
          `填補 ${holes(s.holes)}`
        ) : (
          '填補孔洞'
        )}
      </button>
    </div>
  )
}
