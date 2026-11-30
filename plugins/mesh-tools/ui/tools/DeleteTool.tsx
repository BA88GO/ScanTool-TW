// SPDX-License-Identifier: AGPL-3.0-only
// Delete marked: the surface marked by hand taken off the scan.

import { useMark } from '../../../../src/state/markStore'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { MarkTools } from '../../../../src/ui/MarkTools'
import { useMeshTools } from '../../state/meshStore'
import { count } from '../meshFormat'

export function DeleteTool({
  ready,
  busy,
  onDelete,
  onClear,
}: {
  ready: boolean
  busy: boolean
  onDelete: () => void
  onClear: () => void
}) {
  const marked = useMark((s) => s.count)
  const editing = useMeshTools((s) => s.editing)
  const confirming = useMeshTools((s) => s.confirming)
  const setConfirming = useMeshTools((s) => s.setConfirming)

  return (
    <div className="group" data-test="delete-tool">
      <div className="sec-head">
        刪除標記
        <InfoDot title="刪除標記表面">
          <p>
            使用<b>框選</b>、<b>筆刷</b>或<b>套索</b>將不屬於零件的表面（夾具、治具、桌面）標記為橘色後刪除。刪除後留下的破洞可使用<b>自動補洞</b>封閉；按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>

      <MarkTools escapeNote="標記將保留至執行刪除或清除為止。" onClear={onClear} />

      {confirming && marked > 0 ? (
        <div className="confirmbox" data-test="delete-confirm" role="alertdialog" aria-label="刪除標記表面">
          <p>
            確定要從編輯複本中刪除已標記的表面（共 <b>{count(marked)} 點</b>）嗎？
          </p>
          <p className="hint">按 Ctrl+Z 可復原。</p>
          <div className="toolrow">
            <button data-test="delete-keep" onClick={() => setConfirming(false)} title="保留原狀 (Esc)">
              保留
            </button>
            <button
              className="primary"
              data-test="delete-marked-confirm"
              data-confirm={1}
              disabled={busy}
              onClick={onDelete}
              title="刪除標記表面 (Enter)"
            >
              刪除
            </button>
          </div>
        </div>
      ) : (
        <button
          className="primary block"
          data-test="delete-marked"
          disabled={!ready || busy || marked === 0}
          onClick={() => setConfirming(true)}
        >
          {editing ? (
            <>
              <span className="spinner" />
              刪除中...
            </>
          ) : (
            '刪除標記表面...'
          )}
        </button>
      )}
      {ready && marked === 0 && !editing && <p className="hint">請選用框選、筆刷或套索標記要刪除的區域。</p>}
    </div>
  )
}
