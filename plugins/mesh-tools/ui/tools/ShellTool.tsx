// SPDX-License-Identifier: AGPL-3.0-only
// Shell: a closed part hollowed to a wall, or an open surface thickened to
// one, on the side chosen.

import { useShallow } from 'zustand/react/shallow'
import { useLength } from '../../../../src/app/useUnits'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import type { ThickenSide } from '../../core/offset'
import { shellModeOf, useMeshTools } from '../../state/meshStore'
import { count, typedLen } from '../meshFormat'
import { SurveyWait } from '../SurveyWait'

const SIDES: { id: ThickenSide; label: string; title: string }[] = [
  { id: 'in', label: '向內加厚', title: '壁厚向表面內側長出，掃描面維持為外表面' },
  { id: 'out', label: '向外加厚', title: '壁厚向表面外側長出，掃描面成為內表面' },
  { id: 'both', label: '雙向加厚', title: '向內外兩側各延伸一半厚度' },
]

export function ShellTool({ ready, busy, onShell }: { ready: boolean; busy: boolean; onShell: (mode: 'hollow' | 'thicken') => void }) {
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the cut preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      editing: s.editing,
      setShellSide: s.setShellSide,
      setShellThickness: s.setShellThickness,
      setTool: s.setTool,
      shellSide: s.shellSide,
      shellSurvey: s.shellSurvey,
      shellThickness: s.shellThickness,
    })),
  )
  const survey = m.shellSurvey
  const mode = survey ? shellModeOf(survey) : null
  const len = useLength()
  const t = typedLen(m.shellThickness, len.units)
  const twice = typedLen(2 * m.shellThickness, len.units)
  const way = m.shellSide === 'out' ? '向外' : m.shellSide === 'both' ? '雙向' : '向內'

  return (
    <div className="group" data-test="shell-tool">
      <div className="sec-head">
        抽殼／加厚
        <InfoDot title="抽殼掏空或曲面加厚">
          <p>
            <b>封閉實體</b>會執行抽殼掏空：保留原始外表面，向內建立指定壁厚的封閉內腔（適合光固化 3D 列印省料）。<b>開放曲面</b>則會依指定方向加厚成為封閉實體；按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>

      <NumberField
        label={mode === 'hollow' ? '保留壁厚' : '加厚厚度'}
        testId="shell-thickness"
        value={m.shellThickness}
        step={0.5}
        min={0.001}
        kind="length"
        disabled={busy}
        onCommit={m.setShellThickness}
        hint={`掏空後保留的壁厚，或開放曲面加厚的厚度（預設約為零件尺寸的 1/125）。`}
      />

      {mode !== null && mode !== 'hollow' && (
        <div className="moderow shell-sides" role="radiogroup" aria-label="加厚方向">
          {SIDES.map((x) => (
            <button
              key={x.id}
              role="radio"
              aria-checked={m.shellSide === x.id}
              className={m.shellSide === x.id ? 'on' : undefined}
              data-test={`shell-side-${x.id}`}
              disabled={busy}
              onClick={() => m.setShellSide(x.id)}
              title={x.title}
            >
              {x.label}
            </button>
          ))}
        </div>
      )}

      {ready && survey === null && <SurveyWait looking="正在檢查網格結構..." />}
      {survey && mode === 'hollow' && (
        <p className="hint" data-test="shell-closed">
          此網格為封閉實體，將執行抽殼掏空：保留外表面並向內建立 {t} 壁厚之內腔；薄於 {twice} 的區域維持實心。
          {survey.bad > 0 ? ` 偵測到 ${count(survey.bad)} 條非流形邊，內腔判定可能受影響。` : ''}
        </p>
      )}
      {survey && mode === 'thicken' && (
        <p className="hint" data-test="shell-open">
          此網格為開放曲面（含 {count(survey.rims)} 條開放邊界），將{way}加厚 {t} 並封閉邊緣側壁成實體。
        </p>
      )}
      {survey && mode === 'holes' && (
        <p className="warnnote" data-test="shell-holes">
          此網格尚有 {count(survey.holes)} 個小於 {typedLen(survey.holeSize, len.units)} 的破洞。抽殼前請先執行「自動補洞」，或直接以開放曲面方式加厚。
        </p>
      )}

      {mode === 'holes' ? (
        <div className="toolrow">
          <button data-test="shell-thicken-anyway" disabled={!ready || busy} onClick={() => onShell('thicken')} title="直接依開放曲面加厚">
            直接加厚
          </button>
          <button className="primary" data-test="shell-fill-first" data-confirm={1} disabled={busy} onClick={() => m.setTool('holes')} title="前往自動補洞工具封閉破洞">
            先前往補洞
          </button>
        </div>
      ) : (
        <button
          className="primary block"
          data-test="shell-run"
          data-confirm={1}
          disabled={!ready || busy || mode === null}
          onClick={() => mode && onShell(mode === 'hollow' ? 'hollow' : 'thicken')}
        >
          {m.editing ? (
            <>
              <span className="spinner" />
              {mode === 'hollow' ? '抽殼中...' : '加厚中...'}
            </>
          ) : mode === 'hollow' ? (
            `抽殼掏空（壁厚 ${t}）`
          ) : mode === 'thicken' ? (
            `${way}加厚 ${t}`
          ) : (
            '執行抽殼／加厚'
          )}
        </button>
      )}
    </div>
  )
}
