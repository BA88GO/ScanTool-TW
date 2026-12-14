// SPDX-License-Identifier: AGPL-3.0-only
// Densify: the triangles cut until none has an edge longer than a length
// set, the surface where it was — for an STL exported from CAD (issue 42).

import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { useMeshTools } from '../../state/meshStore'

export function DensifyTool({ ready, busy, onDensify }: { ready: boolean; busy: boolean; onDensify: () => void }) {
  const { t } = useT()
  const edge = useMeshTools((s) => s.densifyEdge)
  const setEdge = useMeshTools((s) => s.setDensifyEdge)
  const editing = useMeshTools((s) => s.editing)

  return (
    <div className="group" data-test="densify-tool">
      <div className="sec-head">
        {t('mesh.densify.title')}
        <InfoDot title={t('mesh.densify.infoTitle')}>
          <p>
            {t('mesh.densify.infoPre')}
            <b>Ctrl+Z</b>
            {t('mesh.densify.infoPost')}
          </p>
        </InfoDot>
      </div>

      <NumberField
        label={t('mesh.densify.edgeLabel')}
        testId="densify-edge"
        value={edge}
        step={0.1}
        min={0.001}
        kind="length"
        disabled={busy}
        onCommit={setEdge}
        hint={t('mesh.densify.edgeHint')}
      />

      <div className="toolrow">
        <button className="primary" data-test="densify-run" data-confirm={1} disabled={!ready || busy} onClick={onDensify} title={t('mesh.densify.runTitle')}>
          {editing ? (
            <>
              <span className="spinner" />
              {t('mesh.densify.densifying')}
            </>
          ) : (
            t('mesh.densify.run')
          )}
        </button>
      </div>
    </div>
  )
}
