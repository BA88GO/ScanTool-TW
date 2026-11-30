// SPDX-License-Identifier: AGPL-3.0-only
// Densify: the triangles cut until none has an edge longer than a length
// set, the surface where it was — for an STL exported from CAD (issue 42).

import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { useMeshTools } from '../../state/meshStore'

export function DensifyTool({ ready, busy, onDensify }: { ready: boolean; busy: boolean; onDensify: () => void }) {
  const edge = useMeshTools((s) => s.densifyEdge)
  const setEdge = useMeshTools((s) => s.setDensifyEdge)
  const editing = useMeshTools((s) => s.editing)

  return (
    <div className="group" data-test="densify-tool">
      <div className="sec-head">
        網格細分
        <InfoDot title="網格細分">
          <p>
            CAD 匯出的 STL 平面常由極少數長條三角形組成，缺乏內部頂點供曲面擬合。此工具會反覆對長邊中點進行細分，直到所有邊長不超過設定值，且完全不改變原始表面位置；按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>

      <NumberField
        label="最大邊長"
        testId="densify-edge"
        value={edge}
        step={0.1}
        min={0.001}
        kind="length"
        disabled={busy}
        onCommit={setEdge}
        hint="細分後所有三角邊長皆不超過此值（數值減半約使三角面數增為四倍）。"
      />

      <div className="toolrow">
        <button className="primary" data-test="densify-run" data-confirm={1} disabled={!ready || busy} onClick={onDensify} title="細分三角形直到所有邊長不超過設定值">
          {editing ? (
            <>
              <span className="spinner" />
              細分中...
            </>
          ) : (
            '執行網格細分'
          )}
        </button>
      </div>
    </div>
  )
}
