// SPDX-License-Identifier: AGPL-3.0-only
// The box a section is made or edited in: whether it is a cut or a shadow,
// what to cut across — an element, or one of the scan's coordinate planes —
// the offset along its direction, typed here or dragged on the part, the
// tilt the gizmo's rings have given it, a shadow's play and tolerance, and
// what the cut produces. Renders nothing without a section draft.

import { describeShadow } from '../core/section/shadow'
import { useLength } from '../app/useUnits'
import { typedFigure, useFieldUnits } from './NumberField'
import { cutSummary } from '../core/section/slice'
import {
  isRadialRef,
  isWorldAxis,
  SECTION_REF_KINDS,
  sectionRefName,
  tiltOf,
  WORLD_AXES,
  worldPlaneName,
  type SectionRef,
} from '../core/section/frame'
import { isShadow, shadowParams, type SectionKind } from '../state/sectionModel'
import { sectionDraftColorOf, sectionDraftReady, useStore } from '../state/store'
import { InfoDot } from './InfoDot'
import { NameField, providersFor } from './RefSelect'
import { tintStyle } from './tint'
import { zhShadowText, zhWorldPlaneName } from './zhLabels'

/** What a section or a cut can go along, as a select's options: the
 *  coordinate planes, then the elements on offer. */
export function PlaneRefOptions({ options }: { options: readonly { id: number; name: string }[] }) {
  return (
    <>
      <optgroup label="基準座標平面">
        {WORLD_AXES.map((a) => (
          <option key={a} value={a}>
            {zhWorldPlaneName(worldPlaneName(a))}
          </option>
        ))}
      </optgroup>
      {options.length > 0 && (
        <optgroup label="量測元素">
          {options.map((el) => (
            <option key={el.id} value={el.id}>
              {el.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  )
}

export function SectionEditor({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void
  onConfirm: () => void
}) {
  const draft = useStore((s) => s.sectionDraft)
  const elements = useStore((s) => s.elements)
  const sections = useStore((s) => s.sections)
  const color = useStore(sectionDraftColorOf)
  const setRef = useStore((s) => s.setSectionDraftRef)
  const setOffset = useStore((s) => s.setSectionDraftOffset)
  const setName = useStore((s) => s.setSectionDraftName)
  const setKind = useStore((s) => s.setSectionDraftKind)
  const setShadow = useStore((s) => s.setSectionDraftShadow)
  // The lengths typed here are held in millimetres and typed in the units
  // shown.
  const len = useLength()
  const u = useFieldUnits('length', undefined)

  if (draft === null) return null

  const edited = draft.editId !== undefined ? sections.find((x) => x.id === draft.editId) : undefined
  const options = providersFor(['plane', 'axis'], elements, undefined, SECTION_REF_KINDS)
  const summary = draft.cut ? cutSummary(draft.cut) : null
  const ready = sectionDraftReady(draft)
  const orphan = draft.axis !== null && draft.ref === null
  const tilt = draft.frame ? tiltOf(draft.refDir, draft.frame.normal) : 0
  const refName = sectionRefName(draft.ref, elements)
  const radial = isRadialRef(draft.ref) ? draft.ref : null
  const shadow = isShadow(draft)
  const kind: SectionKind = shadow ? 'shadow' : 'cut'
  const params = shadowParams(draft)
  const shape = shadow && draft.cut?.shadow ? draft.cut.shadow : null
  const words = shape ? describeShadow(shape, len.units) : null
  const shownOffset = u.text(round(draft.offset))
  const shownLen = (mm: number): string => u.text(mm)

  const hint = !draft.axis
    ? shadow
      ? '選擇投影目標平面 — 在 3D 視窗中點擊元素或 XY、YZ、XZ 基準面，或從上方選單挑選。系統將沿該平面法線方向投影掃描件。'
      : '選擇剖切基準 — 在 3D 視窗中點擊元素或 XY、YZ、XZ 基準面，或從上方選單挑選。切面將垂直於所選元素的方向（平面法線、圓柱／圓錐／直線軸線，或圓的法線）。'
    : orphan
      ? '原本參照的剖切基準元素已被刪除，切面將保留在原位。您可使用控制環平移或傾斜，或重新挑選其他元素。'
      : shadow
        ? '沿平面法線方向投影掃描件所得之最大外輪廓（自動填滿內部凹陷），繪製於零件中央。拖曳圓環可從不同角度投影。'
        : '沿基準方向移動切面 — 拖曳箭頭、輸入偏移距離或直接點擊掃描件指定切面位置；拖曳圓環可傾斜切面，確認後點擊建立。'

  return (
    <div className="draftbox" style={{ borderLeftColor: color }} data-test="section-editor">
      <div className="sec-head">
        <span className="dot" style={{ background: color }} />
        {edited ? `編輯 ${edited.name}` : '新建剖面'}
        <InfoDot title="剖面與投影輪廓">
          <p>
            剖面是以平面切過掃描件所得的 2D 輪廓，建立後會出現在 <b>2D 測量工作區</b>中，以 1:1 真實尺寸供吸附、擬合與標註。
          </p>
          <p>
            切面垂直於所選元素的方向（平面法線、圓柱／圓錐／直線軸線或圓法線），或垂直於 XY、YZ、XZ 基準座標平面。輸入偏移距離可沿法向移動切面，直接點擊掃描件則可將切面移至點擊位置。
          </p>
          <p>
            <b>投影輪廓</b>是將整個掃描件沿平面法線投影所得的最大外輪廓，適合製作定位治具、海綿挖槽或收納盒，並可匯出為 DXF。
            <b>外擴裕度</b>正值為間隙配合、負值為緊配合；轉角小於<b>小於此角度轉圓弧</b>時將自動以相切圓弧平滑化。
          </p>
        </InfoDot>
      </div>

      {draft.editId !== undefined && (
        <NameField value={draft.name ?? ''} testId="section-name" onChange={setName} />
      )}

      <div className="field">
        <span id="section-kind-label">類型</span>
        <div className="keys" role="radiogroup" aria-labelledby="section-kind-label">
          {(['cut', 'shadow'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              className={kind === k ? 'on' : undefined}
              data-test={`section-kind-${k}`}
              title={
                k === 'cut'
                  ? '以平面直接剖切掃描件取得截面'
                  : '將整個掃描件沿平面法線投影取得最大外輪廓'
              }
              onClick={() => setKind(k)}
            >
              {k === 'cut' ? '剖面切除' : '投影輪廓'}
            </button>
          ))}
        </div>
      </div>

      <label className="field">
        <span>{shadow ? '投影目標平面' : '剖切基準'}</span>
        <select
          data-test="section-ref"
          value={isRadialRef(draft.ref) ? 'radial' : (draft.ref ?? '')}
          onChange={(e) => setRef(parseRef(e.target.value))}
        >
          <option value="">{orphan ? '（原元素已刪除）' : '請選擇...'}</option>
          {/* A plane through an axis is made by command; here it is kept,
              or swapped for one of the others. */}
          {radial && <option value="radial">{refName ?? '通過軸線'}</option>}
          <PlaneRefOptions options={options} />
        </select>
      </label>

      {radial && (
        <label className="field">
          <span>角度 (°)</span>
          <input
            type="number"
            step="any"
            data-test="section-angle"
            key={round(radial.angleDeg)}
            defaultValue={round(radial.angleDeg)}
            onBlur={(e) => {
              // Text left as shown commits nothing: the field rounds the
              // angle, and tabbing through it would re-cut the plane there.
              // Nor does an emptied field or a typo.
              const v = typedFigure(e.target)
              if (v !== null && e.target.value !== String(round(radial.angleDeg))) setRef({ ...radial, angleDeg: v })
              e.target.value = String(round(radial.angleDeg))
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
        </label>
      )}

      {/* A shadow has no offset to give: it is the same outline anywhere
          along the normal, and is drawn in the middle of the part. */}
      {!shadow && (
        <label className="field">
          {/* A plane still square to a coordinate axis has a coordinate, not an
              offset: its Z is what the field holds. */}
          <span>{isWorldAxis(draft.ref) && tilt === 0 ? `${draft.ref.toUpperCase()} (${u.word})` : `偏移距離 (${u.word})`}</span>
          <input
            type="number"
            step="any"
            data-test="section-offset"
            disabled={!draft.axis}
            title="切面沿法線方向的位置"
            // Re-keyed on the value, so a grip dragged in the viewport types
            // itself into the field.
            key={shownOffset}
            defaultValue={shownOffset}
            onBlur={(e) => {
              // Text left as it was shown commits nothing: in inches it is
              // rounded, and committing it back would move the plane.
              const typed = typedFigure(e.target)
              if (e.target.value !== shownOffset && typed !== null) setOffset(u.read(typed))
              e.target.value = shownOffset
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
        </label>
      )}

      {shadow && (
        <>
          <label className="field">
            <span>外擴裕度 ({u.word})</span>
            <input
              type="number"
              step="any"
              data-test="section-play"
              title="輪廓向外擴張的距離：正值為間隙配合，負值為緊配合"
              key={`play-${shownLen(params.play)}`}
              defaultValue={shownLen(params.play)}
              onBlur={(e) => {
                const typed = typedFigure(e.target)
                if (typed !== null && e.target.value !== shownLen(params.play)) setShadow({ play: u.read(typed) })
                e.target.value = shownLen(shadowParams(useStore.getState().sectionDraft ?? {}).play)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
            />
          </label>
          <label className="field">
            <span>擬合公差 ({u.word})</span>
            <input
              type="number"
              step="any"
              min="0"
              data-test="section-tolerance"
              title="直線與圓弧貼合投影輪廓的精細公差"
              key={`tol-${shownLen(params.tolerance)}`}
              defaultValue={shownLen(params.tolerance)}
              onBlur={(e) => {
                const typed = typedFigure(e.target)
                if (typed !== null && e.target.value !== shownLen(params.tolerance) && typed > 0) setShadow({ tolerance: u.read(typed) })
                e.target.value = shownLen(shadowParams(useStore.getState().sectionDraft ?? {}).tolerance)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
            />
          </label>
          <label className="field">
            <span>小於此角度轉圓弧 (°)</span>
            <input
              type="number"
              step="any"
              min="0"
              max="180"
              data-test="section-smooth"
              title="轉折角度小於此值的轉角會自動轉為相切圓弧；設為 0 則保留所有銳角"
              key={`smooth-${params.smoothDeg}`}
              defaultValue={params.smoothDeg}
              onBlur={(e) => {
                const v = typedFigure(e.target)
                if (v !== null && v >= 0) setShadow({ smoothDeg: v })
                e.target.value = String(shadowParams(useStore.getState().sectionDraft ?? {}).smoothDeg)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
            />
          </label>
          <label className="checkrow">
            <input
              type="checkbox"
              data-test="section-extrude"
              checked={params.extrude}
              onChange={(e) => setShadow({ extrude: e.target.checked })}
            />
            <span title="沿平面法向拉伸為與零件同高的實體方塊，並可於匯出 STEP 時作為實體輸出">
              自動拉伸至零件厚度
            </span>
          </label>
        </>
      )}

      {tilt > 0 && (
        <div className="field">
          <span>傾斜角</span>
          <span className="tilt" data-test="section-tilt">
            {tilt.toFixed(1)}°{refName ? ` 偏離 ${refName}` : ''}
            {draft.ref !== null && (
              <button
                type="button"
                data-test="section-square"
                title="將切面歸正回與原基準垂直"
                onClick={() => setRef(draft.ref)}
              >
                歸正
              </button>
            )}
          </span>
        </div>
      )}

      <p className="hint" data-test="section-hint">
        {hint}
      </p>

      <div className="dro">
        <div className="dro-label">
          <span>{shadow ? '投影輪廓' : '剖面切除'}</span>
          {shadow
            ? words && <span data-test="section-band">{zhShadowText(words.band)}</span>
            : summary && <span data-test="section-points">{summary.points.toLocaleString('en-US')} 點</span>}
        </div>
        <div
          className={
            'dro-window ' +
            draft.status +
            (draft.status === 'slicing' ? ' working' : draft.status === 'failed' ? ' alarm' : '')
          }
          data-test="section-status"
        >
          {draft.status === 'empty' && (
            <b style={{ fontSize: 12, fontWeight: 400, color: 'var(--dim)' }}>尚未選取元素</b>
          )}
          {draft.status === 'slicing' && (
            <b>
              <span className="spinner" />
              {shadow ? '投影運算中...' : '剖切運算中...'}
            </b>
          )}
          {draft.status === 'failed' && <b>{draft.message ?? '運算失敗'}</b>}
          {draft.status === 'ready' &&
            (shadow && words && summary && summary.chains > 0 ? (
              <b className="tinted" style={tintStyle(color, { fontSize: 13 })} data-test="section-shadow-readout">
                {zhShadowText(words.loops)} · {zhShadowText(words.area)}
              </b>
            ) : summary && summary.chains > 0 ? (
              <b className="tinted" style={tintStyle(color, { fontSize: 13 })}>
                {summary.chains} 條連續輪廓線
              </b>
            ) : (
              <b style={{ fontSize: 12, fontWeight: 400, color: 'var(--dim)' }}>
                {shadow ? '掃描件在此平面上無投影輪廓' : '切面未與掃描件相交'}
              </b>
            ))}
        </div>
        {shape?.widened && draft.status === 'ready' && (
          <p className="hint" data-test="section-shadow-cell">
            零件尺寸較大，改以 {len.fmt(shape.cell, 2)} 網格追蹤（原為 {len.fmt(shape.tolerance / 2, 2)}）：窄於此寬度的特徵可能會閉合。
          </p>
        )}
        {shape && params.extrude && draft.status === 'ready' && shape.loops.length > 0 && (
          <p className="hint" data-test="section-extrude-height">
            已建立高度 {len.fmt(shape.extent.max - shape.extent.min, 2)} 的拉伸實體（涵蓋零件最低至最高點），匯出 STEP（實體與曲面）時將一併輸出。
          </p>
        )}
      </div>

      <button
        className="primary block"
        data-test="create-section"
        disabled={!ready}
        onClick={onConfirm}
      >
        {edited ? '儲存變更' : '建立剖面'}
      </button>
      <div className="toolrow">
        <button data-test="cancel-section" onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  )
}

/** The select's value back into a reference: an axis letter, an element id,
 *  or nothing. The plane through an axis is never chosen afresh here — it
 *  is only the one the draft already has. */
function parseRef(value: string): SectionRef | null {
  if (value === '' || value === 'radial') return null
  if (isWorldAxis(value)) return value
  return Number(value)
}

/** Three decimals is a micrometre — past what a grip dragged across the
 *  screen means, and enough for anything typed. */
function round(v: number): number {
  return Math.round(v * 1000) / 1000
}
