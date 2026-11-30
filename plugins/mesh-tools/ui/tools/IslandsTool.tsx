// SPDX-License-Identifier: AGPL-3.0-only
// Remove islands: the specks floating off the scan, under a size, found,
// marked on the part and deleted once asked.

import { useLength } from '../../../../src/app/useUnits'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { useMeshTools } from '../../state/meshStore'
import { SurveyWait } from '../SurveyWait'
import { count, typedLen } from '../meshFormat'

export function IslandsTool({ ready, busy, onRemove }: { ready: boolean; busy: boolean; onRemove: () => void }) {
  const pieceSize = useMeshTools((s) => s.pieceSize)
  const setPieceSize = useMeshTools((s) => s.setPieceSize)
  const survey = useMeshTools((s) => s.survey)
  const editing = useMeshTools((s) => s.editing)
  const confirming = useMeshTools((s) => s.confirming)
  const setConfirming = useMeshTools((s) => s.setConfirming)
  const len = useLength()
  // A count for another size than the one in the field is on its way out.
  const s = survey && survey.minSize === pieceSize ? survey : null
  const removable = s !== null && s.islands > 0 && s.islands < s.pieces
  const islands = (n: number) => `${count(n)} 個孤島`

  return (
    <div className="group" data-test="islands-tool">
      <div className="sec-head">
        移除孤島
        <InfoDot title="移除漂浮孤島">
          <p>
            掃描常夾雜未與主體相連的漂浮雜訊（轉盤殘片、灰塵或顯像劑斑點），會干擾自動對齊與擬合。包圍盒尺寸小於下方門檻的獨立區塊將以橘色圓環標示，確認後才會刪除；按 <b>Ctrl+Z</b> 可復原。
          </p>
        </InfoDot>
      </div>

      <NumberField
        label="小於此尺寸"
        testId="islands-size"
        value={pieceSize}
        step={0.5}
        min={0.001}
        kind="length"
        disabled={busy}
        onCommit={setPieceSize}
        hint="包圍盒最大跨距小於此值的獨立區塊將視為孤島，預設為零件尺寸的百分之一。"
      />

      {ready && !s && <SurveyWait looking="正在偵測孤島..." />}
      {s && (
        <>
          <div className="kv" data-test="islands-pieces">
            <span className="name">掃描件獨立區塊總數</span>
            <b>{count(s.pieces)}</b>
          </div>
          <div className="kv" data-test="islands-count">
            <span className="name">小於 {typedLen(s.minSize, len.units)} 的孤島</span>
            <b>
              {count(s.islands)} · {count(s.islandTriangles)} △
            </b>
          </div>
          {removable && (
            <p className="hint" data-test="islands-gap">
              已以橘色圓環標示於模型上。最大孤島跨距為 {len.fmt(s.largestIsland!, 2)}，保留之最小主體跨距為{' '}
              {len.fmt(s.smallestKept!, 2)}。
            </p>
          )}
          {s.islands === 0 && (
            <p className="hint" data-test="islands-none">
              沒有小於此門檻的獨立區塊
              {s.smallestKept !== null && s.pieces > 1 ? `（最小區塊跨距為 ${len.fmt(s.smallestKept, 2)}）` : ''}。
            </p>
          )}
          {s.islands > 0 && s.islands === s.pieces && (
            <p className="warnnote" data-test="islands-all">
              所有區塊皆小於此門檻 — 執行後將不剩任何模型。
            </p>
          )}
        </>
      )}

      {confirming && removable ? (
        <div className="confirmbox" data-test="islands-confirm" role="alertdialog" aria-label="刪除孤島">
          <p>
            確定要從編輯複本中刪除已標示的 <b>{islands(s.islands)}</b>（共 {count(s.islandTriangles)} 三角面）嗎？
          </p>
          <p className="hint">按 Ctrl+Z 可復原。</p>
          <div className="toolrow">
            <button data-test="islands-keep" onClick={() => setConfirming(false)} title="保留原狀 (Esc)">
              保留
            </button>
            <button
              className="primary"
              data-test="islands-delete"
              data-confirm={1}
              disabled={busy}
              onClick={onRemove}
              title="刪除已標示的孤島 (Enter)"
            >
              刪除 {islands(s.islands)}
            </button>
          </div>
        </div>
      ) : (
        <button
          className="primary block"
          data-test="remove-islands"
          disabled={!ready || busy || !removable}
          onClick={() => setConfirming(true)}
        >
          {editing ? (
            <>
              <span className="spinner" />
              移除中...
            </>
          ) : removable ? (
            `移除 ${islands(s.islands)}...`
          ) : (
            '移除孤島'
          )}
        </button>
      )}
    </div>
  )
}
