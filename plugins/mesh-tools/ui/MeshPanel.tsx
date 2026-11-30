// SPDX-License-Identifier: AGPL-3.0-only
// The Mesh Tools faceplate: the scan, the tools, the tool in hand — or with
// none, the parts in the viewport — and the edited copy. The tools are of the two kinds the workspace has — the edits,
// which change a copy of the scan until it is taken into use for every
// workspace (Remove islands, Delete marked, Flip normals, Cut, Mirror, Stretch, Fill holes,
// Smooth, Shrink / expand, Boolean, Shell, and Wrap once applied), and those that leave the instrument as
// geometry for somebody else's: Reduce mesh, the scan reduced to a light mesh
// to model over in CAD, held within a tolerance and measured to prove it, and
// Trim to scan, a body cut to fit the scan's break, to print and glue in. Each tool is laid out like the
// thickness panel — what shapes the job, then what came of it — because each
// is the same kind of instrument: set it, run it, read it.

import { type ReactNode } from 'react'
import {
  scanEditFigure,
  scanEditText,
  useMeshTools,
  type MeshTool,
} from '../state/meshStore'
import { useStore } from '../../../src/state/store'
import { useUnits } from '../../../src/app/useUnits'
import { Icon } from '../../../src/ui/icons'
import { MeshIcon } from './meshIcons'
import { InfoDot } from '../../../src/ui/InfoDot'
import { ModelSlot } from '../../../src/ui/ModelSlot'
import { count } from './meshFormat'
import { PartsList } from './PartsList'
import { EditedCopy } from './EditedCopy'
import { ReduceTool } from './tools/ReduceTool'
import { IslandsTool } from './tools/IslandsTool'
import { DeleteTool } from './tools/DeleteTool'
import { FlipTool, type FlipScope } from './tools/FlipTool'
import { CutTool } from './tools/CutTool'
import { MirrorTool } from './tools/MirrorTool'
import { StretchTool } from './tools/StretchTool'
import { BooleanTool } from './tools/BooleanTool'
import { TrimTool } from './tools/TrimTool'
import { HolesTool } from './tools/HolesTool'
import { SmoothTool } from './tools/SmoothTool'
import { DensifyTool } from './tools/DensifyTool'
import { OffsetTool } from './tools/OffsetTool'
import { ShellTool } from './tools/ShellTool'
import { WrapTool } from './tools/WrapTool'
import type { MeshFormat } from '../../../src/core/exportMesh'

const TOOLS: { id: MeshTool; icon: ReactNode; label: string; title: string }[] = [
  {
    id: 'reduce',
    icon: <Icon name="reduceMesh" />,
    label: '簡化網格',
    title: '依公差建立輕量化掃描複本以利匯入 CAD 建模，確認套用前不影響原掃描件',
  },
  {
    id: 'islands',
    icon: <Icon name="islands" />,
    label: '移除孤島',
    title: '偵測並標記掃描件周圍獨立漂浮的小碎塊，確認後一併刪除',
  },
  {
    id: 'delete',
    icon: <Icon name="deleteSurface" />,
    label: '刪除標記',
    title: '以框選、筆刷或套索手動標記表面並刪除（如夾具、底座或桌面殘留）',
  },
  {
    id: 'flip',
    icon: <MeshIcon name="flipNormals" />,
    label: '反轉法線',
    title: '翻轉整個零件或標記區域的三角面法線方向',
  },
  {
    id: 'cut',
    icon: <Icon name="cutPlane" />,
    label: '平面切割',
    title: '以平面切斷掃描件並移除一側（如切除轉盤底座或切半），切口可自動補平封口',
  },
  {
    id: 'mirror',
    icon: <Icon name="mirror" />,
    label: '鏡像翻轉',
    title: '沿平面鏡像整個零件（左右件互換），或保留單側鏡像合成對稱零件',
  },
  {
    id: 'stretch',
    icon: <MeshIcon name="stretch" />,
    label: '局部拉伸',
    title: '沿指定方向拉長或縮短零件局部區段，其餘特徵尺寸維持不變',
  },
  {
    id: 'holes',
    icon: <Icon name="fillHoles" />,
    label: '自動補洞',
    title: '自動填補小於指定尺寸的掃描破洞，並依周圍曲率平順過渡',
  },
  {
    id: 'smooth',
    icon: <Icon name="smoothMesh" />,
    label: '表面平滑',
    title: '消除掃描噪點與顆粒感，同時限制最大偏移量並保留銳利邊緣',
  },
  {
    id: 'densify',
    icon: <MeshIcon name="densify" />,
    label: '網格細分',
    title: '細分過長三角形使所有邊長不超過設定值，提升後續曲面擬合精度',
  },
  {
    id: 'offset',
    icon: <MeshIcon name="offsetSurface" />,
    label: '法向偏移',
    title: '沿表面法線向外擴張或向內收縮指定距離（非等比縮放，可用於調整配合間隙）',
  },
  {
    id: 'boolean',
    icon: <Icon name="combine" />,
    label: '布林運算',
    title: '將實體與掃描件進行聯集、差集或交集運算',
  },
  {
    id: 'trim',
    icon: <MeshIcon name="trimToScan" />,
    label: '依掃描修剪',
    title: '以掃描斷裂面修剪修補實體，產生精準貼合斷口的修補件',
  },
  {
    id: 'shell',
    icon: <MeshIcon name="shellSolid" />,
    label: '抽殼／加厚',
    title: '將封閉實體抽殼掏空保留指定壁厚，或將開放曲面加厚成封閉實體',
  },
  {
    id: 'wrap',
    icon: <MeshIcon name="wrapSkin" />,
    label: '水密包覆',
    title: '在零件外圍建立單一封閉水密外殼，自動橋接縫隙並忽略內部空腔',
  },
]

export function MeshPanel({
  onOpenScan,
  onReduce,
  onApplyReduction,
  onDiscardReduction,
  onExport,
  onRemoveIslands,
  onDeleteMarked,
  onFlip,
  onClearMarking,
  onCut,
  onMirror,
  onStretch,
  onFillHoles,
  onSmooth,
  onDensify,
  onOffset,
  onShell,
  onWrap,
  onCancelWrap,
  onApplyWrap,
  onDiscardWrap,
  onBoolean,
  onTrim,
  onExportTrimmed,
  onExportEdited,
  onUseEdited,
  onDiscardEdited,
}: {
  onOpenScan: (file: File) => void
  onReduce: () => void
  /** Make the reduced mesh the edited copy, or put it away. */
  onApplyReduction: () => void
  onDiscardReduction: () => void
  onExport: (format: MeshFormat) => void
  onRemoveIslands: () => void
  onDeleteMarked: () => void
  /** Turn the whole part over, or the surface marked on it. */
  onFlip: (scope: FlipScope) => void
  onClearMarking: () => void
  onCut: () => void
  onMirror: () => void
  onStretch: () => void
  onFillHoles: () => void
  onSmooth: () => void
  onDensify: () => void
  onOffset: () => void
  onShell: (mode: 'hollow' | 'thicken') => void
  /** Wrap the mesh, stop the wrap running, make it the edited copy, or put
   *  it away. */
  onWrap: () => void
  onCancelWrap: () => void
  onApplyWrap: () => void
  onDiscardWrap: () => void
  onBoolean: () => void
  /** Cut the body in hand to the break marked on the part, and save the
   *  piece as an STL. */
  onTrim: () => void
  onExportTrimmed: (format: MeshFormat) => void
  /** Save the edited copy as an STL. */
  onExportEdited: (format: MeshFormat) => void
  /** Take the edited copy into use for every workspace, or throw it away. */
  onUseEdited: () => void
  onDiscardEdited: () => void
}) {
  const scanName = useStore((s) => s.fileName)
  const scanTriangles = useStore((s) => s.triangleCount)
  const scanBusy = useStore((s) => s.busy)
  const tool = useMeshTools((s) => s.tool)
  const setTool = useMeshTools((s) => s.setTool)
  const running = useMeshTools((s) => s.status === 'running' || s.trimStatus === 'running' || s.wrapStatus === 'running' || s.editing)
  const edits = useMeshTools((s) => s.edits)
  const units = useUnits()

  const busy = scanBusy || running

  return (
    <aside className="panel">
      <div className="group">
        <div className="sec-head">
          掃描模型
          <InfoDot title="掃描模型">
            <p>
              目前載入的掃描網格（支援 <b>STL</b>、<b>PLY</b>、<b>OBJ</b>）。若需在 CAD 中對齊基準，建議先於 3D 測量完成座標對齊。
            </p>
            <p>
              編輯工具會先在「編輯複本」上執行，不影響其他工作區；確認後點擊<b>套用至全工作區分析</b>即可取代主掃描件。
            </p>
          </InfoDot>
        </div>
        <ModelSlot
          role="掃描件"
          name={scanName}
          detail={`${count(scanTriangles)} 三角面${edits.length > 0 ? ' · 已編輯' : ''}`}
          dotColor="#8b9099"
          busy={busy}
          onOpen={onOpenScan}
        />
        {!scanName && <p className="hint">將模型檔案拖曳至視窗任意處即可開啟。</p>}
      </div>

      <div className="group">
        <div className="sec-head">
          網格工具
          <InfoDot title="Mesh tools">
            <p>
              Tools that work on the mesh itself rather than measure it. The edits are made on a copy
              of the scan — each one step of the undo history, kept in a saved project — and reach the
              other workspaces only when the copy is taken into use.
            </p>
          </InfoDot>
        </div>
        <div className="kindrow featurekeys three" role="radiogroup" aria-label="Mesh tool">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              role="radio"
              aria-checked={tool === t.id}
              className={tool === t.id ? 'on' : undefined}
              data-test={`mesh-tool-${t.id}`}
              disabled={busy}
              title={t.title}
              onClick={() => setTool(tool === t.id ? null : t.id)}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        {tool === null && (
          <p className="hint" data-test="mesh-no-tool">
            Pick a tool. <b>Escape</b>, or its key again, puts the one in hand away.
          </p>
        )}
      </div>

      {tool === null ? (
        <PartsList busy={busy} onExportReduced={onExport} onExportTrimmed={onExportTrimmed} />
      ) : tool === 'reduce' ? (
        <ReduceTool ready={Boolean(scanName)} busy={busy} onReduce={onReduce} onApply={onApplyReduction} onDiscard={onDiscardReduction} onExport={onExport} />
      ) : tool === 'islands' ? (
        <IslandsTool ready={Boolean(scanName)} busy={busy} onRemove={onRemoveIslands} />
      ) : tool === 'delete' ? (
        <DeleteTool ready={Boolean(scanName)} busy={busy} onDelete={onDeleteMarked} onClear={onClearMarking} />
      ) : tool === 'flip' ? (
        <FlipTool ready={Boolean(scanName)} busy={busy} onFlip={onFlip} onClear={onClearMarking} />
      ) : tool === 'cut' ? (
        <CutTool ready={Boolean(scanName)} busy={busy} onCut={onCut} />
      ) : tool === 'mirror' ? (
        <MirrorTool ready={Boolean(scanName)} busy={busy} onMirror={onMirror} />
      ) : tool === 'stretch' ? (
        <StretchTool ready={Boolean(scanName)} busy={busy} onStretch={onStretch} />
      ) : tool === 'holes' ? (
        <HolesTool ready={Boolean(scanName)} busy={busy} onFill={onFillHoles} />
      ) : tool === 'boolean' ? (
        <BooleanTool ready={Boolean(scanName)} busy={busy} onBoolean={onBoolean} />
      ) : tool === 'trim' ? (
        <TrimTool ready={Boolean(scanName)} busy={busy} onTrim={onTrim} onExport={onExportTrimmed} onClear={onClearMarking} />
      ) : tool === 'densify' ? (
        <DensifyTool ready={Boolean(scanName)} busy={busy} onDensify={onDensify} />
      ) : tool === 'offset' ? (
        <OffsetTool ready={Boolean(scanName)} busy={busy} onOffset={onOffset} onClear={onClearMarking} />
      ) : tool === 'shell' ? (
        <ShellTool ready={Boolean(scanName)} busy={busy} onShell={onShell} />
      ) : tool === 'wrap' ? (
        <WrapTool ready={Boolean(scanName)} busy={busy} onWrap={onWrap} onCancel={onCancelWrap} onApply={onApplyWrap} onDiscard={onDiscardWrap} />
      ) : (
        <SmoothTool ready={Boolean(scanName)} busy={busy} onSmooth={onSmooth} onClear={onClearMarking} />
      )}

      <EditedCopy busy={busy} onUse={onUseEdited} onDiscard={onDiscardEdited} onExport={onExportEdited} />

      {edits.length > 0 && (
        <div className="group" data-test="scan-edits">
          <div className="g-label">
            <span>In use for analysis</span>
            <span>{edits.length}</span>
          </div>
          {edits.map((e, i) => (
            <div key={i} className="kv" data-test="scan-edit">
              <span className="name">{scanEditText(e, units)}</span>
              <b>{scanEditFigure(e, units)}</b>
            </div>
          ))}
          <p className="hint">
            Edits taken into use: every workspace measures the scan as these left it. Ctrl+Z steps
            back through them; a saved project keeps the scan as it now is.
          </p>
        </div>
      )}
    </aside>
  )
}

