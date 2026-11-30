// SPDX-License-Identifier: AGPL-3.0-only
// The Scale part box of the Alignment group: lengths measured on the scan
// held against the same lengths on the real part, or a factor typed outright.
// The scan is scaled when Scale part is pressed — see app/partScale.

import { useMemo } from 'react'
import { factorProblem, sizeLooksOff, type ScaleReference } from '../core/scanScale'
import { useLength } from '../app/useUnits'
import { useStore } from '../state/store'
import {
  diameterElements,
  freshScaleRef,
  lengthDimensions,
  measuredOf,
  scaleFromDraft,
  type ScaleRefDraft,
} from '../state/scaleModel'
import { InfoDot } from './InfoDot'

/** A row's choice as the select holds it. */
const valueOf = (r: ScaleRefDraft): string =>
  r.kind === 'points' ? 'points' : r.id === null ? '' : `${r.kind === 'dimension' ? 'd' : 'e'}:${r.id}`

const factorText = (f: number): string => `×${+f.toPrecision(6)}`
const pctText = (share: number): string => `${share >= 0 ? '+' : '−'}${Math.abs(share * 100).toFixed(2)} %`

export function ScaleBox({
  refusal,
  onApply,
}: {
  /** Why the scan cannot be scaled now, or null. */
  refusal: string | null
  onApply: (factor: number, references: ScaleReference[]) => void
}) {
  const draft = useStore((s) => s.scaleDraft)!
  const elements = useStore((s) => s.elements)
  const dimensions = useStore((s) => s.dimensions)
  const sections = useStore((s) => s.sections)
  const modelSize = useStore((s) => s.modelSize)
  const busy = useStore((s) => s.busy)
  const setDraft = useStore((s) => s.setScaleDraft)
  const cancel = useStore((s) => s.cancelScale)
  const len = useLength()

  const dims = lengthDimensions(dimensions)
  const diameters = diameterElements(elements)
  const state = { elements, sections, dimensions }
  const read = useMemo(
    () => {
      try {
        return scaleFromDraft(draft, { elements, sections, dimensions }, len.fromDisplay)
      } catch (e) {
        return { combined: null, references: [], problem: e instanceof Error ? e.message : String(e) }
      }
    },
    [draft, elements, sections, dimensions, len],
  )
  const factor = draft.mode === 'factor' ? draft.factor : (read.combined?.factor ?? NaN)
  const ready = Number.isFinite(factor) && factorProblem(factor) === null
  const across = 2 * modelSize
  const off = sizeLooksOff(across)

  const setRow = (i: number, row: ScaleRefDraft) => setDraft({ refs: draft.refs.map((r, j) => (j === i ? row : r)) })
  const choose = (i: number, value: string) => {
    const keep = draft.refs[i].true
    if (value === 'points') setDraft({ refs: draft.refs.map((r, j) => (j === i ? { ...freshScaleRef('points'), true: keep } : r)), pickRow: i })
    else if (value === '') setRow(i, { kind: 'dimension', id: null, true: keep })
    else setRow(i, { kind: value[0] === 'd' ? 'dimension' : 'element', id: Number(value.slice(2)), true: keep })
    if (value !== 'points' && draft.pickRow === i) setDraft({ pickRow: null })
  }

  return (
    <div className="draftbox" data-test="scale-box">
      <div className="sec-head">
        縮放零件比例
        <InfoDot title="縮放零件比例">
          <p>
            將掃描件還原為真實尺寸。攝影測量（如 Meshroom）產出的模型形狀正確但沒有實際單位，可透過此功能校正。
          </p>
          <p>
            先在掃描件上量測一段長度（例如兩平面間距、孔徑或兩球心距），在此選取後輸入游標卡尺實測的真實長度。若輸入多組長度，系統會依長度加權平均並顯示各組偏差。
          </p>
          <p>
            建議選用較長且為中心對中心（如孔心距、球心距）的尺寸，擬合特徵比單純點擊兩點更能抑制表面雜訊。
          </p>
          <p>
            零件會以原點為中心縮放，所有量測元素、尺寸與剖面也會同步縮放。建議在建模前先完成縮放校正。
          </p>
        </InfoDot>
      </div>
      <label className="field">
        <span>依據來源</span>
        <select
          data-test="scale-mode"
          value={draft.mode}
          onChange={(e) => setDraft({ mode: e.target.value as 'reference' | 'factor', pickRow: null })}
        >
          <option value="reference">依實測長度</option>
          <option value="factor">輸入縮放倍率</option>
        </select>
      </label>

      {draft.mode === 'reference' ? (
        <>
          {dims.length === 0 && diameters.length === 0 && (
            <p className="hint" data-test="scale-nothing">
              尚未量測任何長度。請先量測一段距離（兩平面距離或圓柱直徑），或直接在掃描件上點擊兩點。
            </p>
          )}
          {draft.refs.map((ref, i) => {
            const m = measuredOf(ref, state)
            const weighed = read.combined?.references.find((r) => r.label === m.label && Math.abs(r.measured - m.measured) < 1e-12)
            const picking = draft.pickRow === i
            return (
              <div className="dro" key={i} data-test={`scale-ref-${i}`}>
                <label className="field">
                  <span>長度{draft.refs.length > 1 ? ` ${i + 1}` : ''}</span>
                  <select data-test={`scale-ref-${i}-what`} value={valueOf(ref)} onChange={(e) => choose(i, e.target.value)}>
                    <option value="">請選擇...</option>
                    {dims.length > 0 && (
                      <optgroup label="已量測尺寸">
                        {dims.map((d) => (
                          <option key={d.id} value={`d:${d.id}`}>
                            {d.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {diameters.length > 0 && (
                      <optgroup label="特徵直徑">
                        {diameters.map((e) => (
                          <option key={e.id} value={`e:${e.id}`}>
                            {e.name} Ø
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <option value="points">在掃描件上點擊兩點</option>
                  </select>
                </label>
                {ref.kind === 'points' && (
                  <div className="toolrow">
                    <button
                      data-test={`scale-ref-${i}-pick`}
                      className={picking ? 'on' : ''}
                      onClick={() => setDraft({ pickRow: picking ? null : i, refs: draft.refs.map((r, j) => (j === i && r.kind === 'points' && !picking ? { ...r, points: [] } : r)) })}
                    >
                      {picking ? `選取中 — 已選取 ${ref.points.length} / 2 點...` : ref.points.length === 2 ? '重新選取兩點' : '選取 2 點'}
                    </button>
                  </div>
                )}
                <label className="field">
                  <span>實際真實長度 ({len.word()})</span>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    data-test={`scale-ref-${i}-true`}
                    value={Number.isFinite(ref.true) ? ref.true : ''}
                    onChange={(e) => setRow(i, { ...ref, true: e.target.value === '' ? NaN : Number(e.target.value) })}
                  />
                </label>
                {Number.isFinite(m.measured) && (
                  <div className="dro-note" data-test={`scale-ref-${i}-reading`}>
                    掃描件量測值 {len.fmt(m.measured, 4)}
                    {weighed && ` — 需縮放 ${factorText(weighed.factor)}`}
                    {weighed && read.combined!.references.length > 1 && `，偏離平均值 ${pctText(weighed.off)}`}
                  </div>
                )}
                {draft.refs.length > 1 && (
                  <div className="toolrow">
                    <button
                      data-test={`scale-ref-${i}-remove`}
                      onClick={() => setDraft({ refs: draft.refs.filter((_, j) => j !== i), pickRow: null })}
                    >
                      移除
                    </button>
                  </div>
                )}
              </div>
            )
          })}
          <div className="toolrow">
            <button data-test="scale-add-ref" onClick={() => setDraft({ refs: [...draft.refs, freshScaleRef('dimension')] })}>
              + 新增另一組長度
            </button>
          </div>
          {read.problem && <p className="hint">{read.problem}</p>}
          {read.combined && read.combined.references.length > 1 && read.combined.spread > 0.01 && (
            <p className="alarmtext" data-test="scale-spread">
              各組長度推算倍率差異高達 {(read.combined.spread * 100).toFixed(1)} % — 請檢查偏差最大的一組，確認是否輸入錯誤或擬合到倒角區域。
            </p>
          )}
        </>
      ) : (
        <>
          <label className="field">
            <span>縮放倍率</span>
            <input
              type="number"
              step="any"
              min="0"
              data-test="scale-factor"
              value={Number.isFinite(draft.factor) ? draft.factor : ''}
              onChange={(e) => setDraft({ factor: e.target.value === '' ? NaN : Number(e.target.value) })}
            />
          </label>
          {off && off.guesses.length > 0 && (
            <div className="toolrow">
              {off.guesses.map((g) => (
                <button key={g.factor} data-test={`scale-guess-${g.factor}`} title={`檔案原單位為 ${g.word}`} onClick={() => setDraft({ factor: g.factor })}>
                  {factorText(g.factor)} ({g.word})
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {ready && (
        <p className="hint" data-test="scale-result">
          {factorText(factor)} — 零件目前跨距 {len.fmt(across, 3)}，縮放後為 {len.fmt(across * factor, 3)}。
        </p>
      )}
      {refusal && (
        <p className="alarmtext" data-test="scale-refusal">
          {refusal}
        </p>
      )}
      <button
        className="primary block"
        data-test="apply-scale"
        data-confirm={1}
        disabled={!ready || busy || refusal !== null}
        onClick={() => onApply(factor, draft.mode === 'factor' ? [] : read.references)}
      >
        縮放零件比例
      </button>
      <div className="toolrow">
        <button data-test="cancel-scale" onClick={cancel}>
          取消
        </button>
      </div>
    </div>
  )
}
