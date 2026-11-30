// SPDX-License-Identifier: AGPL-3.0-only
// The edited copy of the scan: the edits it carries, the copy put to use or
// discarded, and its deviation from the scan it was made from.

import { useStore } from '../../../src/state/store'
import { useUnits } from '../../../src/app/useUnits'
import { InfoDot } from '../../../src/ui/InfoDot'
import { ExportMeshButton } from '../../../src/ui/ExportMeshButton'
import type { MeshFormat } from '../../../src/core/exportMesh'
import { scanEditFigure, scanEditText, useMeshTools } from '../state/meshStore'
import { count } from './meshFormat'

/** The copy of the scan the tools have edited, and what to do with it: the
 *  edits made on it, how large it is, and the buttons that take it into use
 *  or throw it away. */
export function EditedCopy({ busy, onUse, onDiscard, onExport }: { busy: boolean; onUse: () => void; onDiscard: () => void; onExport: (format: MeshFormat) => void }) {
  const pending = useMeshTools((s) => s.pending)
  const triangles = useMeshTools((s) => s.copyTriangles)
  const scanTriangles = useStore((s) => s.triangleCount)
  const units = useUnits()
  if (triangles === null) return null

  return (
    <div className="group" data-test="edited-copy">
      <div className="sec-head">
        編輯複本
        <InfoDot title="編輯複本">
          <p>
            所有網格工具皆先在「編輯複本」上作業，其他工作區仍維持原本掃描件。點擊<b>套用至全工作區分析</b>後，新網格將成為全工作區的主掃描件；按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>
      <div className="kv" data-test="edited-triangles">
        <span className="name">三角面數</span>
        <b>
          {count(triangles)}
          <span className="dim"> · 原掃描件 {count(scanTriangles)}</span>
        </b>
      </div>
      {pending.map((e, i) => (
        <div key={i} className="kv" data-test="pending-edit">
          <span className="name">{scanEditText(e, units)}</span>
          <b>{scanEditFigure(e, units)}</b>
        </div>
      ))}
      <p className="hint">
        尚未套用至其他工作區。可透過下方視角列的<b>偏差色圖</b>檢視與原掃描件的差異。
      </p>
      <div className="toolrow">
        <button data-test="discard-edited" disabled={busy} onClick={onDiscard} title="放棄此編輯複本（按 Ctrl+Z 可復原）">
          放棄
        </button>
        <ExportMeshButton
          testId="export-edited"
          disabled={busy}
          onExport={onExport}
          title="將此編輯複本匯出為 STL 或 3MF（保留目前對齊姿態）"
        />
        <button
          className="primary"
          data-test="use-edited"
          disabled={busy}
          onClick={onUse}
          title="以此編輯複本取代主掃描件，套用至所有工作區"
        >
          套用至全工作區分析
        </button>
      </div>
    </div>
  )
}
