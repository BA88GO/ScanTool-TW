// SPDX-License-Identifier: AGPL-3.0-only
// Offset: the surface moved along its normals, the whole part or a marked
// region, by a distance either way.

import { useShallow } from 'zustand/react/shallow'
import { useLength } from '../../../../src/app/useUnits'
import { useMark } from '../../../../src/state/markStore'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { MarkTools } from '../../../../src/ui/MarkTools'
import { NumberField } from '../../../../src/ui/NumberField'
import { useMeshTools } from '../../state/meshStore'
import { typedLen } from '../meshFormat'

export function OffsetTool({
  ready,
  busy,
  onOffset,
  onClear,
}: {
  ready: boolean
  busy: boolean
  onOffset: () => void
  onClear: () => void
}) {
  const { t } = useT()
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the cut preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      editing: s.editing,
      offsetDirection: s.offsetDirection,
      offsetDistance: s.offsetDistance,
      offsetScope: s.offsetScope,
      setOffsetDirection: s.setOffsetDirection,
      setOffsetDistance: s.setOffsetDistance,
      setOffsetScope: s.setOffsetScope,
    })),
  )
  const marked = useMark((s) => s.count)
  const regional = m.offsetScope === 'marked'
  const expand = m.offsetDirection === 'expand'
  const len = useLength()
  const distText = typedLen(m.offsetDistance, len.units)

  return (
    <div className="group" data-test="offset-tool">
      <div className="sec-head">
        {t('mesh.offset.title')}
        <InfoDot title={t('mesh.offset.infoTitle')}>
          <p>
            {t('mesh.offset.infoPre')}
            <b>{t('mesh.offset.dirExpand')}</b>
            {t('mesh.offset.infoMid1')}
            <b>{t('mesh.offset.dirShrink')}</b>
            {t('mesh.offset.infoMid2')}
            <b>Ctrl+Z</b>
            {t('mesh.offset.infoPost')}
          </p>
        </InfoDot>
      </div>

      <div className="field">
        <span>{t('mesh.offset.scopeLabel')}</span>
        <div className="moderow" role="radiogroup" aria-label={t('mesh.offset.scopeAria')}>
          {(['all', 'marked'] as const).map((scope) => (
            <button
              key={scope}
              role="radio"
              aria-checked={m.offsetScope === scope}
              className={m.offsetScope === scope ? 'on' : undefined}
              data-test={`offset-scope-${scope}`}
              disabled={busy}
              onClick={() => m.setOffsetScope(scope)}
              title={scope === 'all' ? t('mesh.offset.scopeAllTitle') : t('mesh.offset.scopeMarkedTitle')}
            >
              {scope === 'all' ? t('mesh.offset.scopeAll') : t('mesh.offset.scopeMarked')}
            </button>
          ))}
        </div>
      </div>
      {regional && <MarkTools escapeNote={t('mesh.offset.escapeNote')} onClear={onClear} />}

      <div className="field">
        <span>{t('mesh.offset.dirLabel')}</span>
        <div className="moderow" role="radiogroup" aria-label={t('mesh.offset.dirAria')}>
          {(['expand', 'shrink'] as const).map((direction) => (
            <button
              key={direction}
              role="radio"
              aria-checked={m.offsetDirection === direction}
              className={m.offsetDirection === direction ? 'on' : undefined}
              data-test={`offset-${direction}`}
              disabled={busy}
              onClick={() => m.setOffsetDirection(direction)}
              title={direction === 'expand' ? t('mesh.offset.dirExpandTitle') : t('mesh.offset.dirShrinkTitle')}
            >
              {direction === 'expand' ? t('mesh.offset.dirExpand') : t('mesh.offset.dirShrink')}
            </button>
          ))}
        </div>
      </div>

      <NumberField
        label={t('mesh.offset.distLabel')}
        testId="offset-distance"
        value={m.offsetDistance}
        step={0.01}
        min={0.0001}
        kind="length"
        disabled={busy}
        onCommit={m.setOffsetDistance}
        hint={t('mesh.offset.distHint')}
      />

      <button
        className="primary block"
        data-test="offset-run"
        data-confirm={1}
        disabled={!ready || busy || (regional && marked === 0)}
        onClick={onOffset}
      >
        {m.editing ? (
          <>
            <span className="spinner" />
            {expand ? t('mesh.offset.expanding') : t('mesh.offset.shrinking')}
          </>
        ) : regional ? (
          t(expand ? 'mesh.offset.runMarkedExpand' : 'mesh.offset.runMarkedShrink', { dist: distText })
        ) : (
          t(expand ? 'mesh.offset.runAllExpand' : 'mesh.offset.runAllShrink', { dist: distText })
        )}
      </button>
      {regional && marked === 0 && (
        <p className="hint">{t('mesh.offset.markHint')}</p>
      )}
    </div>
  )
}
