// SPDX-License-Identifier: AGPL-3.0-only
// The box an element is created or edited in, plus the Fitting group that
// rides along while a surface fit is open. Renders nothing without a draft.

import { hasDiameter } from '../core/elements/assumed'
import { creationMethod, methodsForKind, takesSurface } from '../core/elements/construct'
import { isExtendable } from '../core/elements/extend'
import { isOrientable } from '../core/elements/orient'
import { elementKindInfo } from '../core/elements/kinds'
import { formatDetail, formatPrimary } from '../core/summary'
import { BASE_PLANE_SEEDS } from '../core/symmetry'
import type { SigmaPreset } from '../core/types'
import { useMark } from '../state/markStore'
import { blockedRefs, draftColorOf, orientedDraft, useStore, type SelectMode } from '../state/store'
import { unlinkedSource } from '../state/elementModel'
import { dimensionRefsOf } from '../state/sectionModel'
import { usePulse } from '../app/useHints'
import { AssumedField } from './AssumedField'
import { KnownDiameterField } from './KnownDiameterField'
import { DroValue } from './DroValue'
import { ExtendFields } from './ExtendFields'
import { InfoDot } from './InfoDot'
import { MarkTools } from './MarkTools'
import { OrientFields } from './OrientFields'
import { NameField, providersFor, RefSelect } from './RefSelect'
import { tintStyle } from './tint'
import { useLength } from '../app/useUnits'
import {
  SIGMA_LABELS_ZH,
  zhElementLabel,
  zhElementNoun,
  zhFitDetail,
  zhMethodHint,
  zhMethodLabel,
  zhParamLabel,
  zhSlotLabel,
} from './zhLabels'

export function DraftEditor({
  onSelectMode,
  onDraftSigma,
  onDraftKnownDiameter,
  onClearPaint,
  onUndoPick,
  onCancelDraft,
  onConfirmDraft,
  onFindSymmetry,
}: {
  /** Switch between clicking a point and marking the surface by hand. */
  onSelectMode: (mode: SelectMode) => void
  /** The draft's outlier cut-off changed: it re-fits on what it has. */
  onDraftSigma: (k: SigmaPreset) => void
  /** The sphere's known diameter changed: it re-fits holding it, or free. */
  onDraftKnownDiameter: (mm: number | undefined) => void
  /** Rub out the whole hand-marked surface. */
  onClearPaint: () => void
  onUndoPick: () => void
  onCancelDraft: () => void
  onConfirmDraft: () => void
  /** Search the scan for its mirror plane, for the open symmetry-plane
   *  draft — from its seed plane, or from the scan's principal planes. */
  onFindSymmetry: () => void
}) {
  const busy = useStore((s) => s.busy)
  const elements = useStore((s) => s.elements)
  const sections = useStore((s) => s.sections)
  const draft = useStore((s) => s.draft)
  const draftColor = useStore(draftColorOf)
  const setDraftMethod = useStore((s) => s.setDraftMethod)
  const setDraftName = useStore((s) => s.setDraftName)
  const setDraftRef = useStore((s) => s.setDraftRef)
  const beginDraftPick = useStore((s) => s.beginDraftPick)
  const setDraftParam = useStore((s) => s.setDraftParam)
  // Readings and typed lengths in the units shown; the draft holds
  // millimetres.
  const len = useLength()
  const setDraftSeed = useStore((s) => s.setDraftSeed)
  const selectMode = useStore((s) => s.selectMode)
  // The marking itself is the shared tool set (markStore / MarkTools); the
  // panel only needs to know how much surface it has taken.
  const markGesture = useMark((s) => s.gesture)
  const paintCount = useMark((s) => s.count)
  // Named as the step from the moment the draft opens; the ring itself waits
  // for the fit, because a disabled control never wears one.
  const pulse = usePulse('create-element')

  const draftKind = draft && elementKindInfo(draft.kind)
  const method = draft && creationMethod(draft.kind, draft.method)
  const kindMethods = draft ? methodsForKind(draft.kind) : []
  // The element the open draft writes back to, if it is an edit rather than a
  // new element, and what such a draft must not be built on.
  const edited = draft?.editId !== undefined ? elements.find((e) => e.id === draft.editId) : undefined
  const unlinkElement = useStore((st) => st.unlinkElement)
  const blocked = blockedRefs(draft?.editId, elements)
  // What a slot can be filled from: the elements, and the sections as the
  // planes they were cut on, which only a plane's slot takes.
  const refPool = dimensionRefsOf(elements, sections)
  // What the draft will be created as: the measured fit, turned onto its
  // reference plane if it is aligned to one. The preview shows this one.
  const shownFit = orientedDraft(draft, refPool).fit

  // Marking the surface by hand replaces the click-and-grow flow, so it only
  // exists for the kinds that are fitted to the scan at all.
  const paintingSurface =
    draft !== null && method !== null && takesSurface(method) && selectMode === 'paint'
  // What the brush is being dragged over: the feature itself for a fit, the
  // part of the scan a search may use for a construction.
  const nounZh = draftKind ? zhElementNoun(draftKind.noun) : '表面'
  const marked = method?.mode === 'fit' ? nounZh : '搜尋範圍表面'
  const pickHint =
    !draft || !draftKind || !method
      ? ''
      : paintingSurface
        ? markGesture === null
          ? `請從上方選取標記工具，再拖曳塗抹${marked}。`
          : paintCount === 0
            ? `拖曳塗抹${marked}以標記區域。`
            : '繼續塗抹可增加區域；右鍵拖曳可擦除。'
        : draft.picks.length === 0 && draft.status !== 'ready'
          ? zhMethodHint(method.hint)
          : method.mode === 'pick'
            ? draft.kind === 'point'
              ? `再次點擊可移動點位，或直接${edited ? '儲存變更' : '建立'}。`
              : draft.picks.length < (method.minPicks ?? 1)
                ? `還需選取 ${(method.minPicks ?? 1) - draft.picks.length} 點 — 請均勻分佈於${nounZh}上。`
                : `可繼續取點提升擬合精度，或直接${edited ? '儲存變更' : '建立'}。`
            : `若${nounZh}分成多個不相連區域，可再多點幾處合併擬合。`

  if (draft === null) return null

  return (
    <>
      {draftKind !== null && method !== null && (
        <div className="draftbox" style={{ borderLeftColor: draftColor }}>
          <div className="sec-head">
            <span className="dot" style={{ background: draftColor }} />
            {edited ? `編輯 ${edited.name}` : `新建${nounZh}`}
          </div>

          {draft.editId !== undefined && (
            <NameField
              value={draft.name ?? ''}
              testId="draft-name"
              onChange={(name) => setDraftName(name)}
            />
          )}

          {edited && unlinkedSource(edited) && (
            <>
              <p className="hint" data-test="linked-note">
                已關聯：由下方來源元素建構而成，來源變動時會自動重新計算。
              </p>
              <button
                type="button"
                className="block"
                data-test="unlink-element"
                title="解除與來源元素的關聯，將目前座標固定為獨立元素，來源變動或刪除時不再受影響"
                onClick={() => unlinkElement(edited.id)}
              >
                解除與來源元素的關聯
              </button>
            </>
          )}

          {kindMethods.length > 1 && (
            <label className="field">
              <span>建立方式</span>
              <select
                data-test="draft-method"
                value={draft.method}
                onChange={(e) => setDraftMethod(e.target.value)}
              >
                {kindMethods.map((m) => (
                  <option key={m.id} value={m.id}>
                    {zhMethodLabel(m.label)}
                  </option>
                ))}
              </select>
            </label>
          )}

          {method.mode === 'fit' && (
            <label className="field">
              <span>
                選取表面
                <InfoDot title="擬合表面選取方式">
                  <p>
                    <b>點擊自動擴展：</b>點擊特徵表面一次，系統會自動向外擴展選取平順區域，速度快且適用大多數情境。
                  </p>
                  <p>
                    <b>手動標記表面：</b>使用框選、圓形筆刷或套索精準框出目標三角形，適合處理圓角相連、雜訊較多或只需局部擬合的區域。
                  </p>
                  <p>
                    啟用工具後，左鍵拖曳標記、右鍵拖曳擦除；按 <b>導覽</b> 或 Esc 可切回視角操作，按住 Shift 拖曳可隨時旋轉視角。
                  </p>
                </InfoDot>
              </span>
              <select
                data-test="draft-select-mode"
                value={selectMode}
                onChange={(e) => onSelectMode(e.target.value as SelectMode)}
              >
                <option value="auto">點擊自動擴展</option>
                <option value="paint">手動標記表面</option>
              </select>
            </label>
          )}

          {method.mode === 'construct' && method.surface && (
            <label className="field">
              <span>
                搜尋範圍
                <InfoDot title="搜尋範圍設定">
                  <p>
                    <b>整個掃描件：</b>使用零件全部三角形進行搜尋，適合乾淨無夾具的掃描件。
                  </p>
                  <p>
                    <b>手動標記區域：</b>僅針對標記的區域進行搜尋，可排除夾具、刻印字樣或掃描破洞干擾。
                  </p>
                </InfoDot>
              </span>
              <select
                data-test="draft-select-mode"
                value={selectMode}
                onChange={(e) => onSelectMode(e.target.value as SelectMode)}
              >
                <option value="auto">整個掃描件</option>
                <option value="paint">手動標記區域</option>
              </select>
            </label>
          )}

          {paintingSurface && (
            <MarkTools
              showCount={false}
              escapeNote="再按一次 Esc 將放棄目前草稿（標記區域仍會暫存於還原按鈕中，直到下次新建元素）。"
              onClear={onClearPaint}
            />
          )}

          {method.mode === 'construct' ? (
            <>
              <p className="hint">{zhMethodHint(method.hint)}</p>
              {method.id === 'plane-symmetry' && (
                <>
                  <RefSelect
                    label="種子平面（選填）"
                    options={[...BASE_PLANE_SEEDS, ...providersFor(['plane'], refPool, blocked)]}
                    value={draft.seed ?? null}
                    testId="draft-seed"
                    picking={false}
                    onChange={(id) => setDraftSeed(id)}
                  />
                  <button
                    data-test="find-symmetry"
                    disabled={busy || draft.status === 'fitting'}
                    onClick={onFindSymmetry}
                    title="以種子平面或主軸平面鏡像掃描件並擬合重合，找出零件的對稱平面"
                  >
                    {draft.status === 'ready' ? '重新搜尋' : '搜尋對稱平面'}
                  </button>
                </>
              )}
              {draft.note && (
                <p className="hint" data-test="draft-note">
                  {draft.note}
                </p>
              )}
              {method.slots.map((slot, i) => (
                <RefSelect
                  key={i}
                  label={zhSlotLabel(slot.label)}
                  options={providersFor([slot.role], refPool, blocked, slot.kinds)}
                  value={draft.refs[i]}
                  testId={`draft-ref-${i}`}
                  picking={draft.pickSlot === i}
                  onChange={(id) => setDraftRef(i, id)}
                  onPickNew={
                    slot.role === 'point' && !slot.kinds ? () => beginDraftPick(i) : undefined
                  }
                />
              ))}
              {method.params.map((p, i) => {
                if (p.hidden) return null
                // A length is typed in the units shown, rounded far below
                // anything shown so the text reads back as typed.
                const length = p.unit === 'mm'
                const held = draft.params[i]
                return (
                  <label className="field" key={p.key}>
                    <span>
                      {zhParamLabel(p.label)}
                      {length ? ` (${len.word()})` : ''}
                    </span>
                    <input
                      type="number"
                      step="any"
                      data-test={`draft-param-${p.key}`}
                      value={Number.isFinite(held) ? (length ? Number(len.toDisplay(held).toFixed(6)) : held) : ''}
                      onChange={(e) => {
                        const v = e.target.value === '' ? NaN : Number(e.target.value)
                        setDraftParam(i, length ? len.fromDisplay(v) : v)
                      }}
                    />
                  </label>
                )
              })}
            </>
          ) : (
            <p className="hint">{pickHint}</p>
          )}

          <div className="dro">
            <div className="dro-label">
              <span>預覽</span>
              {paintingSurface ? (
                <span data-test="paint-count">
                  已標記 {paintCount.toLocaleString('en-US')} 點
                </span>
              ) : (
                method.mode !== 'construct' && (
                  <span>
                    {draft.picks.length === 0 ? '尚未選取點' : `已選取 ${draft.picks.length} 點`}
                  </span>
                )
              )}
            </div>
            <div
              className={
                'dro-window ' +
                draft.status +
                (draft.status === 'fitting'
                  ? ' working'
                  : draft.status === 'failed'
                    ? ' alarm'
                    : '')
              }
              data-test="draft-status"
            >
              {draft.status === 'empty' && (
                <b style={{ fontSize: 12, fontWeight: 400, color: 'var(--dim)' }}>
                  {method.mode === 'construct'
                    ? '尚未完成設定'
                    : paintingSurface
                      ? '尚未標記區域'
                      : draft.picks.length > 0
                        ? `已選取 ${draft.picks.length} / ${method.minPicks ?? 1} 點`
                        : '尚未選取點'}
                </b>
              )}
              {draft.status === 'fitting' && (
                <b>
                  <span className="spinner" />
                  擬合運算中...
                </b>
              )}
              {draft.status === 'failed' && <b>{draft.message ?? '擬合失敗'}</b>}
              {draft.status === 'ready' &&
                (() => {
                  const primary = formatPrimary(shownFit!, len.units)
                  if (shownFit!.kind === 'point' || shownFit!.kind === 'line' || primary === '') {
                    return (
                      <b className="tinted" style={tintStyle(draftColor)}>
                        ✓ {zhElementLabel(draftKind.label)}
                      </b>
                    )
                  }
                  return <DroValue value={primary} color={draftColor} />
                })()}
            </div>
            {draft.status === 'ready' && <div className="dro-note">{zhFitDetail(formatDetail(shownFit!, len.units))}</div>}
          </div>

          {/* The design value behind the measurement, for the kinds defined by
              a diameter — what the element is drawn and exported at. */}
          {draft.status === 'ready' && hasDiameter(draft.fit) && <AssumedField fit={draft.fit} />}

          {/* The designed relation to a reference plane, for the kinds with a
              direction to turn — applied to the measurement on the way in. */}
          {draft.status === 'ready' && isOrientable(draft.fit) && <OrientFields fit={draft.fit} />}

          {/* How much of the measured surface to draw, once there is one. A
              cylinder and a plane are the two elements whose size on screen is
              a drawing decision rather than the measurement itself. */}
          {/* A fit confined to its span can fail — too little surface left
              inside it — and does so keeping the fit it had, so the fields
              stay to pull the ends back out or switch the option off. */}
          {(draft.status === 'ready' || (draft.status === 'failed' && draft.fit !== undefined)) &&
            isExtendable(shownFit) && <ExtendFields fit={shownFit} />}

          <button
            className={pulse ? 'primary block pulse' : 'primary block'}
            data-test="create-element"
            disabled={draft.status !== 'ready'}
            onClick={onConfirmDraft}
          >
            {edited ? '儲存變更' : `建立${nounZh}`}
          </button>
          <div className="toolrow">
            {method.mode !== 'construct' && !paintingSurface && (
              <button disabled={draft.picks.length === 0} onClick={onUndoPick}>
                復原上一點
              </button>
            )}
            <button data-test="cancel-draft" onClick={onCancelDraft}>
              取消
            </button>
          </div>
        </div>
      )}

      {/* How this one element is fitted. The settings are the draft's own and
          go into the element with it: a clean bore and a noisy cast face on
          the same part want different cut-offs, so no choice here reaches
          any other element. */}
      {draft && method?.mode === 'fit' && (
        <div className="group">
          <div className="g-label">
            <span>擬合設定 — {edited ? edited.name : nounZh}</span>
          </div>
          <label className="field">
            <span>演算法</span>
            <select value={draft.settings.method} disabled>
              <option value="gaussian">高斯最佳擬合</option>
            </select>
          </label>
          <label className="field">
            <span>
              採用點範圍
              <InfoDot title="採用點範圍（離群值濾除）">
                <p>
                  每個元素皆以高斯最小平方最佳擬合計算。
                </p>
                <p>
                  此設定決定離群值截斷標準：距離初次擬合結果超過指定標準差倍數（σ）的噪點將被剔除並重新擬合，可避免掃描雜訊或邊緣毛刺影響精度。選擇<i>全部點</i>則不剔除任何點。
                </p>
                <p>
                  此設定僅套用於目前元素，不會影響其他已建立的元素。
                </p>
              </InfoDot>
            </span>
            <select
              data-test="used-points"
              value={draft.settings.sigma}
              disabled={busy}
              onChange={(e) => onDraftSigma(Number(e.target.value) as SigmaPreset)}
            >
              {([3, 2, 1, 0] as SigmaPreset[]).map((k) => (
                <option key={k} value={k}>
                  {SIGMA_LABELS_ZH[k]}
                </option>
              ))}
            </select>
          </label>
          {draft.kind === 'sphere' && <KnownDiameterField busy={busy} onChange={onDraftKnownDiameter} />}
        </div>
      )}
    </>
  )
}
