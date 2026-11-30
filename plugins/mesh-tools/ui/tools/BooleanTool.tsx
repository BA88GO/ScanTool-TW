// SPDX-License-Identifier: AGPL-3.0-only
// Boolean: the scan joined with, cut by or intersected with the solids the
// workspace has.

import { useSolids } from '../../../../src/app/solids'
import { useStore } from '../../../../src/state/store'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { booleanSolids, elementSolidsKey } from '../../app/booleanSolids'
import type { BooleanOp } from '../../core/boolean'
import { useMeshTools } from '../../state/meshStore'
import { count } from '../meshFormat'

const BOOLEAN_OPS: { id: BooleanOp; label: string; title: string }[] = [
  { id: 'subtract', label: '差集', title: '從掃描網格中減去所選實體（例如挖除盲孔）' },
  { id: 'add', label: '聯集', title: '將所選實體合併至掃描網格（例如補齊凸台）' },
  { id: 'intersect', label: '交集', title: '僅保留掃描網格與所選實體的重疊部分' },
]

export function BooleanTool({ ready, busy, onBoolean }: { ready: boolean; busy: boolean; onBoolean: () => void }) {
  const op = useMeshTools((s) => s.boolOp)
  const setOp = useMeshTools((s) => s.setBoolOp)
  const chosen = useMeshTools((s) => s.boolSolids)
  const toggleSolid = useMeshTools((s) => s.toggleBoolSolid)
  const setSolids = useMeshTools((s) => s.setBoolSolids)
  const closed = useMeshTools((s) => s.boolClosed)
  const editing = useMeshTools((s) => s.editing)
  const bySource = useSolids((s) => s.bySource)
  // Followed so the list is redrawn when a measured solid comes, goes or
  // changes; read whole below.
  useStore((s) => elementSolidsKey(s.elements))
  const solids = booleanSolids(bySource)
  const inHand = solids.filter((x) => chosen.includes(x.key)).length
  const open = closed !== null && (closed.open > 0 || closed.bad > 0)

  return (
    <div className="group" data-test="boolean-tool">
      <div className="sec-head">
        布林運算
        <InfoDot title="與實體進行布林運算">
          <p>
            將掃描網格與 3D 測量建立的圓柱／圓錐／球體，或逆向工程建立的實體進行<b>差集</b>、<b>聯集</b>或<b>交集</b>運算。執行前網格須為封閉水密（可先使用<b>自動補洞</b>）；按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>

      <div className="moderow boolean-ops" role="radiogroup" aria-label="布林運算類型">
        {BOOLEAN_OPS.map((o) => (
          <button
            key={o.id}
            role="radio"
            aria-checked={op === o.id}
            className={op === o.id ? 'on' : undefined}
            data-test={`boolean-${o.id}`}
            disabled={busy}
            title={o.title}
            onClick={() => setOp(o.id)}
          >
            {o.label}
          </button>
        ))}
      </div>

      {solids.length > 1 && (
        <div className="toolrow boolean-pick">
          <button
            data-test="boolean-select-all"
            disabled={busy || inHand === solids.length}
            title="全選所有可用實體"
            onClick={() => setSolids(solids.map((x) => x.key))}
          >
            全選
          </button>
          <button
            data-test="boolean-select-none"
            disabled={busy || inHand === 0}
            title="取消選取所有實體"
            onClick={() => setSolids([])}
          >
            全部取消
          </button>
        </div>
      )}
      {solids.length > 0 && (
        <div className="boolean-solids" role="group" aria-label="可用實體" data-test="boolean-solids">
          {solids.map((x) => (
            <label key={x.key} className="checkrow" data-test="boolean-solid" data-key={x.key}>
              <input type="checkbox" checked={chosen.includes(x.key)} disabled={busy} onChange={() => toggleSolid(x.key)} />
              <span>
                {x.name} <i>· {x.source}</i>
              </span>
            </label>
          ))}
        </div>
      )}
      {solids.length > 0 && (
        <p className="hint" data-test="boolean-pick-hint">
          {inHand === 0
            ? solids.length === 1
              ? '實體已顯示於模型上 — 請點擊選取以套用運算。'
              : `共 ${solids.length} 個實體顯示於模型上 — 請點擊或勾選要參與運算的實體。`
            : solids.length === 1
              ? '已選取該實體 — 再次點擊可取消選取。'
              : `已選取 ${inHand} / ${solids.length} 個實體 — 點擊模型上的實體可增減選取。`}
        </p>
      )}
      {solids.length === 0 && (
        <p className="hint" data-test="boolean-no-solid">
          請先在「3D 測量」擬合圓柱／圓錐／球體，或在「逆向工程」建立實體後，再進行布林運算。
        </p>
      )}

      {ready && (
        <p className={'hint' + (open ? ' warn' : '')} data-test="boolean-closed">
          {closed === null
            ? '正在檢查網格是否封閉...'
            : open
              ? `網格尚未封閉（${[closed.open > 0 ? `${count(closed.open)} 條開放邊` : '', closed.bad > 0 ? `${count(closed.bad)} 條非流形邊` : ''].filter(Boolean).join('、')}）。布林運算需要封閉網格，請先使用「自動補洞」。`
              : '網格已封閉水密。'}
        </p>
      )}

      <button className="primary block" data-test="boolean-run" data-confirm={1} disabled={!ready || busy || inHand === 0 || open} onClick={onBoolean}>
        {editing ? (
          <>
            <span className="spinner" />
            運算中...
          </>
        ) : (
          '執行布林運算'
        )}
      </button>
    </div>
  )
}
