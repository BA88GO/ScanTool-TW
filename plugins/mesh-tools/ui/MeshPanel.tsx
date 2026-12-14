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
import { useT } from '../../../src/i18n'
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

const TOOLS: { id: MeshTool; icon: ReactNode; labelKey: string; titleKey: string }[] = [
  {
    id: 'reduce',
    icon: <Icon name="reduceMesh" />,
    labelKey: 'mesh.panel.tool.reduce',
    titleKey: 'mesh.panel.tool.reduceTitle',
  },
  {
    id: 'islands',
    icon: <Icon name="islands" />,
    labelKey: 'mesh.panel.tool.islands',
    titleKey: 'mesh.panel.tool.islandsTitle',
  },
  {
    id: 'delete',
    icon: <Icon name="deleteSurface" />,
    labelKey: 'mesh.panel.tool.delete',
    titleKey: 'mesh.panel.tool.deleteTitle',
  },
  {
    id: 'flip',
    icon: <MeshIcon name="flipNormals" />,
    labelKey: 'mesh.panel.tool.flip',
    titleKey: 'mesh.panel.tool.flipTitle',
  },
  {
    id: 'cut',
    icon: <Icon name="cutPlane" />,
    labelKey: 'mesh.panel.tool.cut',
    titleKey: 'mesh.panel.tool.cutTitle',
  },
  {
    id: 'mirror',
    icon: <Icon name="mirror" />,
    labelKey: 'mesh.panel.tool.mirror',
    titleKey: 'mesh.panel.tool.mirrorTitle',
  },
  {
    id: 'stretch',
    icon: <MeshIcon name="stretch" />,
    labelKey: 'mesh.panel.tool.stretch',
    titleKey: 'mesh.panel.tool.stretchTitle',
  },
  {
    id: 'holes',
    icon: <Icon name="fillHoles" />,
    labelKey: 'mesh.panel.tool.holes',
    titleKey: 'mesh.panel.tool.holesTitle',
  },
  {
    id: 'smooth',
    icon: <Icon name="smoothMesh" />,
    labelKey: 'mesh.panel.tool.smooth',
    titleKey: 'mesh.panel.tool.smoothTitle',
  },
  {
    id: 'densify',
    icon: <MeshIcon name="densify" />,
    labelKey: 'mesh.panel.tool.densify',
    titleKey: 'mesh.panel.tool.densifyTitle',
  },
  {
    id: 'offset',
    icon: <MeshIcon name="offsetSurface" />,
    labelKey: 'mesh.panel.tool.offset',
    titleKey: 'mesh.panel.tool.offsetTitle',
  },
  {
    id: 'boolean',
    icon: <Icon name="combine" />,
    labelKey: 'mesh.panel.tool.boolean',
    titleKey: 'mesh.panel.tool.booleanTitle',
  },
  {
    id: 'trim',
    icon: <MeshIcon name="trimToScan" />,
    labelKey: 'mesh.panel.tool.trim',
    titleKey: 'mesh.panel.tool.trimTitle',
  },
  {
    id: 'shell',
    icon: <MeshIcon name="shellSolid" />,
    labelKey: 'mesh.panel.tool.shell',
    titleKey: 'mesh.panel.tool.shellTitle',
  },
  {
    id: 'wrap',
    icon: <MeshIcon name="wrapSkin" />,
    labelKey: 'mesh.panel.tool.wrap',
    titleKey: 'mesh.panel.tool.wrapTitle',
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
  const { t } = useT()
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
          {t('mesh.panel.scanTitle')}
          <InfoDot title={t('mesh.panel.scanInfoTitle')}>
            <p>
              {t('mesh.panel.scanInfo1Pre')}
              <b>STL</b>
              {t('mesh.panel.scanInfoSep')}
              <b>PLY</b>
              {t('mesh.panel.scanInfoSep')}
              <b>OBJ</b>
              {t('mesh.panel.scanInfo1Post')}
            </p>
            <p>
              {t('mesh.panel.scanInfo2Pre')}
              <b>{t('mesh.edited.useForAnalysis')}</b>
              {t('mesh.panel.scanInfo2Post')}
            </p>
          </InfoDot>
        </div>
        <ModelSlot
          role={t('mesh.panel.scanRole')}
          name={scanName}
          detail={t(edits.length > 0 ? 'mesh.panel.scanDetailEdited' : 'mesh.panel.scanDetail', { count: count(scanTriangles) })}
          dotColor="#8b9099"
          busy={busy}
          onOpen={onOpenScan}
        />
        {!scanName && <p className="hint">{t('mesh.panel.dropHint')}</p>}
      </div>

      <div className="group">
        <div className="sec-head">
          {t('mesh.panel.toolsTitle')}
          <InfoDot title={t('mesh.panel.toolsInfoTitle')}>
            <p>{t('mesh.panel.toolsInfo')}</p>
          </InfoDot>
        </div>
        <div className="kindrow featurekeys three" role="radiogroup" aria-label={t('mesh.panel.toolsAria')}>
          {TOOLS.map((item) => (
            <button
              key={item.id}
              role="radio"
              aria-checked={tool === item.id}
              className={tool === item.id ? 'on' : undefined}
              data-test={`mesh-tool-${item.id}`}
              disabled={busy}
              title={t(item.titleKey)}
              onClick={() => setTool(tool === item.id ? null : item.id)}
            >
              {item.icon}
              <span>{t(item.labelKey)}</span>
            </button>
          ))}
        </div>
        {tool === null && (
          <p className="hint" data-test="mesh-no-tool">
            {t('mesh.panel.pickToolPre')}
            <b>Escape</b>
            {t('mesh.panel.pickToolPost')}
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
            <span>{t('mesh.panel.inUseTitle')}</span>
            <span>{edits.length}</span>
          </div>
          {edits.map((e, i) => (
            <div key={i} className="kv" data-test="scan-edit">
              <span className="name">{scanEditText(e, units)}</span>
              <b>{scanEditFigure(e, units)}</b>
            </div>
          ))}
          <p className="hint">{t('mesh.panel.inUseHint')}</p>
        </div>
      )}
    </aside>
  )
}

