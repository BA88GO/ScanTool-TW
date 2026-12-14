// SPDX-License-Identifier: AGPL-3.0-only
// Smooth: the scan's noise taken out, over the whole part or a marked
// region, its edges kept or let soften.

import { useShallow } from 'zustand/react/shallow'
import { useMark } from '../../../../src/state/markStore'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { MarkTools } from '../../../../src/ui/MarkTools'
import { NumberField } from '../../../../src/ui/NumberField'
import { useMeshTools } from '../../state/meshStore'

export function SmoothTool({
  ready,
  busy,
  onSmooth,
  onClear,
}: {
  ready: boolean
  busy: boolean
  onSmooth: () => void
  onClear: () => void
}) {
  const { t } = useT()
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the cut preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      editing: s.editing,
      setSmoothEdges: s.setSmoothEdges,
      setSmoothLimit: s.setSmoothLimit,
      setSmoothScope: s.setSmoothScope,
      setSmoothSize: s.setSmoothSize,
      smoothEdges: s.smoothEdges,
      smoothLimit: s.smoothLimit,
      smoothScope: s.smoothScope,
      smoothSize: s.smoothSize,
    })),
  )
  const marked = useMark((s) => s.count)
  const regional = m.smoothScope === 'marked'

  return (
    <div className="group" data-test="smooth-tool">
      <div className="sec-head">
        {t('mesh.smooth.title')}
        <InfoDot title={t('mesh.smooth.infoTitle')}>
          <p>
            {t('mesh.smooth.infoPre')}
            <b>{t('mesh.smooth.keepEdges')}</b>
            {t('mesh.smooth.infoMid')}
            <b>Ctrl+Z</b>
            {t('mesh.smooth.infoPost')}
          </p>
        </InfoDot>
      </div>

      <div className="field">
        <span>{t('mesh.smooth.scopeLabel')}</span>
        <div className="moderow" role="radiogroup" aria-label={t('mesh.smooth.scopeAria')}>
          {(['all', 'marked'] as const).map((scope) => (
            <button
              key={scope}
              role="radio"
              aria-checked={m.smoothScope === scope}
              className={m.smoothScope === scope ? 'on' : undefined}
              data-test={`smooth-scope-${scope}`}
              disabled={busy}
              onClick={() => m.setSmoothScope(scope)}
              title={scope === 'all' ? t('mesh.smooth.scopeAllTitle') : t('mesh.smooth.scopeMarkedTitle')}
            >
              {scope === 'all' ? t('mesh.smooth.scopeAll') : t('mesh.smooth.scopeMarked')}
            </button>
          ))}
        </div>
      </div>
      {regional && (
        <MarkTools escapeNote={t('mesh.smooth.escapeNote')} onClear={onClear} />
      )}

      <NumberField
        label={t('mesh.smooth.sizeLabel')}
        testId="smooth-size"
        value={m.smoothSize}
        step={0.1}
        min={0.001}
        kind="length"
        disabled={busy}
        onCommit={m.setSmoothSize}
        hint={t('mesh.smooth.sizeHint')}
      />
      <NumberField
        label={t('mesh.smooth.limitLabel')}
        testId="smooth-limit"
        value={m.smoothLimit}
        step={0.01}
        min={0.0001}
        kind="length"
        disabled={busy}
        onCommit={m.setSmoothLimit}
        hint={t('mesh.smooth.limitHint')}
      />
      <label className="checkrow">
        <input
          type="checkbox"
          data-test="smooth-edges"
          disabled={busy}
          checked={m.smoothEdges}
          onChange={(e) => m.setSmoothEdges(e.target.checked)}
        />
        <span>{t('mesh.smooth.keepEdges')}</span>
      </label>

      <button
        className="primary block"
        data-test="smooth-scan"
        data-confirm={1}
        disabled={!ready || busy || (regional && marked === 0)}
        onClick={onSmooth}
      >
        {m.editing ? (
          <>
            <span className="spinner" />
            {t('mesh.smooth.smoothing')}
          </>
        ) : regional ? (
          t('mesh.smooth.runMarked')
        ) : (
          t('mesh.smooth.runAll')
        )}
      </button>
      {regional && marked === 0 && (
        <p className="hint">{t('mesh.smooth.markHint')}</p>
      )}
    </div>
  )
}
