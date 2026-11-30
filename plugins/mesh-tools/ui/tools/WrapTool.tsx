// SPDX-License-Identifier: AGPL-3.0-only
// Wrap: one closed skin round the part, everything inside it dropped and
// every opening narrower than the gap bridged — a preview until it is
// applied.

import { useShallow } from 'zustand/react/shallow'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { useLength } from '../../../../src/app/useUnits'
import type { WrapEdges } from '../../core/wrap'
import { useMeshTools, wrapStale } from '../../state/meshStore'
import { count, typedLen } from '../meshFormat'

const EDGES: { id: WrapEdges; label: string; title: string }[] = [
  { id: 'sharp', label: '銳利邊緣', title: '重建零件原本的銳利邊與角點（適合機械加工件或模具件）' },
  { id: 'smooth', label: '平滑過渡', title: '保留包覆網格的自然圓滑邊緣（適合有機曲面或掃描件）' },
]

export function WrapTool({
  ready,
  busy,
  onWrap,
  onCancel,
  onApply,
  onDiscard,
}: {
  ready: boolean
  busy: boolean
  onWrap: () => void
  onCancel: () => void
  onApply: () => void
  onDiscard: () => void
}) {
  // Only what the panel reads: the whole store would render it again on
  // every write to it.
  const m = useMeshTools(
    useShallow((s) => ({
      setWrapEdges: s.setWrapEdges,
      setWrapGap: s.setWrapGap,
      setWrapGrow: s.setWrapGrow,
      wrapEdges: s.wrapEdges,
      wrapGap: s.wrapGap,
      wrapGrow: s.wrapGrow,
      wrapMade: s.wrapMade,
      wrapMessage: s.wrapMessage,
      wrapOpen: s.wrapOpen,
      wrapStage: s.wrapStage,
      wrapStatus: s.wrapStatus,
    })),
  )
  const stale = useMeshTools(wrapStale)
  const len = useLength()
  const made = m.wrapMade
  const r = made?.report
  const running = m.wrapStatus === 'running'
  const seconds = r ? r.stages.reduce((t, s) => t + s.ms, 0) / 1000 : 0

  return (
    <>
      <div className="group" data-test="wrap-tool">
        <div className="sec-head">
          水密包覆
          <InfoDot title="建立水密封閉外殼">
            <p>
              在零件外部建立單一封閉水密外殼，自動捨棄內部雜亂結構與重疊殼層，並橋接小於設定門檻的裂縫與孔洞，方便直接 3D 列印或切片。結果為預覽，點擊<b>套用</b>後設為編輯複本。
            </p>
          </InfoDot>
        </div>

        <NumberField
          label="橋接間隙上限"
          testId="wrap-gap"
          value={m.wrapGap}
          step={0.1}
          min={0.001}
          kind="length"
          disabled={busy}
          onCommit={m.setWrapGap}
          hint="寬度小於此值的縫隙與孔洞會自動橋接封閉；大於此值則保留凹陷特徵。"
        />

        <NumberField
          label="外擴偏移"
          testId="wrap-grow"
          value={m.wrapGrow}
          step={0.1}
          min={0}
          kind="length"
          disabled={busy}
          onCommit={m.setWrapGrow}
          hint="封閉外殼向外包覆的偏移距離。設為 0 則緊貼零件；若為開放曲面片，需設為目標厚度的一半。"
        />
        {m.wrapOpen !== null && m.wrapOpen > 0 && m.wrapGrow === 0 && (
          <p className="hint" data-test="wrap-open">
            此網格含 {count(m.wrapOpen)} 條開放邊。若為單層開放曲面片，須設定外擴偏移量才能產生實體。
          </p>
        )}

        <div className="moderow" role="radiogroup" aria-label="邊緣處理">
          {EDGES.map((x) => (
            <button
              key={x.id}
              role="radio"
              aria-checked={m.wrapEdges === x.id}
              className={m.wrapEdges === x.id ? 'on' : undefined}
              data-test={`wrap-edges-${x.id}`}
              disabled={busy}
              onClick={() => m.setWrapEdges(x.id)}
              title={x.title}
            >
              {x.label}
            </button>
          ))}
        </div>

        {running ? (
          <div className="toolrow">
            <button className="primary" disabled data-test="wrap-run">
              <span className="spinner" />
              包覆運算中...
            </button>
            <button data-test="wrap-cancel" onClick={onCancel} title="停止包覆運算">
              取消
            </button>
          </div>
        ) : (
          <button className="primary block" data-test="wrap-run" data-confirm={made && !stale ? undefined : 1} disabled={!ready || busy} onClick={onWrap}>
            {made ? '重新包覆' : '執行水密包覆'}
          </button>
        )}
        {running && m.wrapStage && (
          <p className="hint" data-test="wrap-stage">
            {m.wrapStage}
          </p>
        )}
        {m.wrapMessage && <p className="alarmtext">{m.wrapMessage}</p>}
      </div>

      {r && made && (
        <div className="group" data-test="wrap-result">
          <div className="dro hero">
            <div className="dro-label">
              <span>水密包覆</span>
              <span>{count(r.shells)} 個封閉殼層</span>
            </div>
            <div className="dro-window" data-test="wrap-triangles">
              <b>{count(r.triangles)}</b>
              <span>三角面</span>
            </div>
            <div className="dro-note">
              原 {count(r.inputTriangles)} 面 · 已封閉小於 {typedLen(r.settings.gap, len.units)} 間隙
              {r.settings.grow > 0 ? ` · 外擴 ${typedLen(r.settings.grow, len.units)}` : ''}
            </div>
          </div>

          <div className="kv" data-test="wrap-dropped">
            <span className="name">已捨棄內部三角面</span>
            <b>{count(r.dropped)}</b>
          </div>
          {r.settings.edges === 'sharp' && r.settings.grow === 0 && (
            <div className="kv" data-test="wrap-sharp">
              <span className="name">重建銳利邊緣</span>
              <b>
                {count(r.sharpEdges)} 點{r.sharpCorners > 0 ? ` · ${count(r.sharpCorners)} 角點` : ''}
              </b>
            </div>
          )}
          <div className="kv" data-test="wrap-bridged">
            <span className="name">橋接開口面積</span>
            <b>{len.area(r.bridgedArea, 1)}</b>
          </div>
          <div className="kv">
            <span className="name">體積</span>
            <b>
              {made.volumeBefore !== null ? `${len.vol(made.volumeBefore, 1)} → ` : ''}
              {len.vol(r.volume, 1)}
            </b>
          </div>
          <div className="kv">
            <span className="name">
              網格精度
              <InfoDot title="運算方式說明">
                <p>
                  系統以間隙上限六分之一大小的網格建立外殼，再將接觸零件的頂點貼回原三角面以確保尺寸精確。
                </p>
                <p>
                  {r.stages.map((s) => `${s.name} ${(s.ms / 1000).toFixed(2)} s`).join(' · ')}
                </p>
              </InfoDot>
            </span>
            <b>
              {len.fmt(r.cell, 3)} · {seconds.toFixed(1)} s
            </b>
          </div>
          {r.warning && (
            <p className="warnnote" data-test="wrap-warning">
              {r.warning}
            </p>
          )}
          {r.coarsened && r.fullGap !== null && (
            <p className="warnnote" data-test="wrap-coarsened">
              零件尺寸較大，已改用較粗網格運算；接近 {typedLen(r.settings.gap, len.units)} 的細小縫隙判定精度會略降（目前尺寸建議最小間隙為 {typedLen(r.fullGap, len.units)}）。
            </p>
          )}
          {stale && (
            <p className="hint" data-test="wrap-stale">
              參數已變更，請點擊「重新包覆」以套用新設定；直接套用將使用目前預覽結果。
            </p>
          )}

          <div className="divider" />
          <p className="hint" data-test="wrap-preview">
            目前為預覽狀態，尚未變更模型。琥珀色區域表示橋接封閉的開口。
          </p>
          <div className="toolrow">
            <button data-test="wrap-discard" disabled={busy} onClick={onDiscard} title="放棄包覆預覽，保留原網格">
              放棄
            </button>
            <button
              className="primary"
              data-test="wrap-apply"
              disabled={busy}
              onClick={onApply}
              title="將水密包覆結果設為編輯複本（按 Ctrl+Z 可復原）"
            >
              套用
            </button>
          </div>
        </div>
      )}
    </>
  )
}
