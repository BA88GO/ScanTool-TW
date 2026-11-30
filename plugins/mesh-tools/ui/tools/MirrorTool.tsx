// SPDX-License-Identifier: AGPL-3.0-only
// Mirror: the scan reflected across a plane — the whole part, or one side of
// it reflected onto the other to make it symmetric.

import { useShallow } from 'zustand/react/shallow'
import { isWorldAxis, SECTION_REF_KINDS, type SectionRef } from '../../../../src/core/section/frame'
import { useStore } from '../../../../src/state/store'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { providersFor } from '../../../../src/ui/RefSelect'
import { PlaneRefOptions } from '../../../../src/ui/SectionEditor'
import { cutPlaneOf } from '../../core/cutPlane'
import { useMeshTools, type MirrorMode } from '../../state/meshStore'

const MODES: { id: MirrorMode; label: string; title: string }[] = [
  { id: 'whole', label: '整個零件', title: '沿平面鏡像整個零件（例如左右件互換）' },
  { id: 'symmetric', label: '對稱合成', title: '保留單側並鏡像至另一側，產生完全對稱零件' },
]

export function MirrorTool({ ready, busy, onMirror }: { ready: boolean; busy: boolean; onMirror: () => void }) {
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the mirror preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      editing: s.editing,
      mirrorKeep: s.mirrorKeep,
      mirrorMode: s.mirrorMode,
      mirrorOffset: s.mirrorOffset,
      mirrorOffsetAuto: s.mirrorOffsetAuto,
      mirrorRef: s.mirrorRef,
      setMirrorKeep: s.setMirrorKeep,
      setMirrorMode: s.setMirrorMode,
      setMirrorOffset: s.setMirrorOffset,
      setMirrorRef: s.setMirrorRef,
    })),
  )
  const elements = useStore((s) => s.elements)
  const modelCenter = useStore((s) => s.modelCenter)
  const modelSize = useStore((s) => s.modelSize)
  const options = providersFor(['plane', 'axis'], elements, undefined, SECTION_REF_KINDS)
  const plane = cutPlaneOf(m.mirrorRef, m.mirrorOffset, m.mirrorOffsetAuto, m.mirrorKeep, elements, modelCenter, undefined, 2 * modelSize)
  const axisName = isWorldAxis(m.mirrorRef) ? m.mirrorRef.toUpperCase() : null
  const parseRef = (v: string): SectionRef => (isWorldAxis(v) ? v : Number(v))
  const symmetric = m.mirrorMode === 'symmetric'

  return (
    <div className="group" data-test="mirror-tool">
      <div className="sec-head">
        鏡像翻轉
        <InfoDot title="鏡像翻轉掃描件">
          <p>
            <b>整個零件</b>將整個掃描件沿平面鏡像；<b>對稱合成</b>保留單側並鏡像覆蓋另一側，適合修復單側破損或掃描不完整的對稱件。按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>

      <div className="field">
        <span>模式</span>
        <div className="moderow" role="radiogroup" aria-label="鏡像模式">
          {MODES.map((mode) => (
            <button
              key={mode.id}
              role="radio"
              aria-checked={m.mirrorMode === mode.id}
              className={m.mirrorMode === mode.id ? 'on' : undefined}
              data-test={`mirror-mode-${mode.id}`}
              disabled={busy}
              onClick={() => m.setMirrorMode(mode.id)}
              title={mode.title}
            >
              {mode.label}
            </button>
          ))}
        </div>
      </div>

      <label className="field">
        <span>鏡像基準面</span>
        <select
          data-test="mirror-ref"
          value={String(m.mirrorRef)}
          disabled={busy}
          onChange={(e) => m.setMirrorRef(parseRef(e.target.value))}
        >
          <PlaneRefOptions options={options} />
          {!axisName && !options.some((el) => el.id === m.mirrorRef) && (
            <option value={String(m.mirrorRef)}>（原元素已刪除）</option>
          )}
        </select>
      </label>

      <NumberField
        label={axisName ?? '偏移距離'}
        testId="mirror-offset"
        value={plane?.offset ?? m.mirrorOffset}
        step={0.1}
        min={-1e6}
        kind="length"
        disabled={busy || !plane}
        onCommit={m.setMirrorOffset}
        hint={
          axisName
            ? `鏡像平面所在的 ${axisName} 軸座標位置，預設位於零件中央。`
            : '鏡像平面沿參照元素方向自其中心移動的距離，預設位於零件中央。'
        }
      />

      {symmetric && (
        <div className="field">
          <span>保留側</span>
          <div className="moderow" role="radiogroup" aria-label="保留側">
            {(['plus', 'minus'] as const).map((k) => (
              <button
                key={k}
                role="radio"
                aria-checked={m.mirrorKeep === k}
                className={m.mirrorKeep === k ? 'on' : undefined}
                data-test={`mirror-keep-${k}`}
                disabled={busy}
                onClick={() => m.setMirrorKeep(k)}
                title={
                  k === 'plus'
                    ? '保留正方向側並鏡像至另一側'
                    : '保留負方向側並鏡像至另一側'
                }
              >
                {`${k === 'plus' ? '+' : '−'}${axisName ?? ''} 側`}
              </button>
            ))}
          </div>
        </div>
      )}

      <button
        className="primary block"
        data-test="mirror-scan"
        data-confirm={1}
        disabled={!ready || busy || !plane}
        onClick={onMirror}
      >
        {m.editing ? (
          <>
            <span className="spinner" />
            鏡像運算中...
          </>
        ) : symmetric ? (
          '執行對稱合成'
        ) : (
          '執行鏡像翻轉'
        )}
      </button>
      {!plane && <p className="hint">請先選擇鏡像基準面。</p>}
      {plane && ready && (
        <p className="hint" data-test="mirror-hint">
          {symmetric
            ? '被取代側已切除，並於原處預覽對稱合成結果。'
            : '半透明預覽顯示鏡像後的位置與姿態。'}
        </p>
      )}
    </div>
  )
}
