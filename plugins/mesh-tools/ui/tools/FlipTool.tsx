// SPDX-License-Identifier: AGPL-3.0-only
// Flip normals: the triangles turned over, so they face the other way — the
// whole part, or the surface marked on it.

import { useState } from 'react'
import { useMark } from '../../../../src/state/markStore'
import { useStore } from '../../../../src/state/store'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { MarkTools } from '../../../../src/ui/MarkTools'
import { useMeshTools } from '../../state/meshStore'

export type FlipScope = 'all' | 'marked'

export function FlipTool({
  ready,
  busy,
  onFlip,
  onClear,
}: {
  ready: boolean
  busy: boolean
  onFlip: (scope: FlipScope) => void
  onClear: () => void
}) {
  const marked = useMark((s) => s.count)
  const editing = useMeshTools((s) => s.editing)
  const backfaces = useStore((s) => s.showBackfaces)
  // Which key the flip in flight came from, to turn that one to a spinner.
  const [asked, setAsked] = useState<FlipScope>('all')
  const flip = (scope: FlipScope) => {
    setAsked(scope)
    onFlip(scope)
  }
  const label = (scope: FlipScope, text: string) =>
    editing && asked === scope ? (
      <>
        <span className="spinner" />
        反轉中...
      </>
    ) : (
      text
    )

  return (
    <div className="group" data-test="flip-tool">
      <div className="sec-head">
        反轉法線
        <InfoDot title="反轉法線方向">
          <p>
            三角形頂點繞序決定表面朝外或朝內；壁厚分析、法向偏移、抽殼與布林運算皆仰賴正確法線方向。開啟視角列的<b>背面著色</b>可立即辨識朝向錯誤的面片。
          </p>
          <p>
            <b>反轉全部</b>會翻轉整個零件；<b>反轉標記</b>則僅翻轉標記區域。按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>

      <MarkTools escapeNote="標記將保留至執行反轉或清除為止。" onClear={onClear} />

      <div className="toolrow">
        <button
          className={marked > 0 ? 'primary' : undefined}
          data-test="flip-marked"
          // Enter, or a middle click, flips what was just marked — never the
          // whole part, which a stray click would turn over.
          data-confirm={1}
          disabled={!ready || busy || marked === 0}
          onClick={() => flip('marked')}
          title="翻轉已標記區域的三角面法線"
        >
          {label('marked', '反轉標記')}
        </button>
        <button
          className={marked > 0 ? undefined : 'primary'}
          data-test="flip-all"
          disabled={!ready || busy}
          onClick={() => flip('all')}
          title="翻轉整個零件的所有三角面法線"
        >
          {label('all', '反轉全部')}
        </button>
      </div>
      {ready && marked === 0 && !editing && (
        <p className="hint">請以框選、筆刷或套索標記朝向錯誤的區域，或直接反轉全部。</p>
      )}
      {ready && !backfaces && (
        <p className="hint" data-test="flip-backfaces-hint">
          建議在下方視角列的掃描選單中開啟<b>背面著色</b>，以檢視表面法線朝向。
        </p>
      )}
    </div>
  )
}
