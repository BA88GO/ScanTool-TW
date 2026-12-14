// SPDX-License-Identifier: AGPL-3.0-only
// Flip normals: the triangles turned over, so they face the other way — the
// whole part, or the surface marked on it.

import { useState } from 'react'
import { useMark } from '../../../../src/state/markStore'
import { useStore } from '../../../../src/state/store'
import { useT } from '../../../../src/i18n'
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
  const { t } = useT()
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
        {t('mesh.flip.flipping')}
      </>
    ) : (
      text
    )

  return (
    <div className="group" data-test="flip-tool">
      <div className="sec-head">
        {t('mesh.flip.title')}
        <InfoDot title={t('mesh.flip.infoTitle')}>
          <p>
            {t('mesh.flip.info1Pre')}
            <b>{t('mesh.flip.backfaces')}</b>
            {t('mesh.flip.info1Post')}
          </p>
          <p>
            <b>{t('mesh.flip.flipAll')}</b>
            {t('mesh.flip.info2Mid1')}
            <b>{t('mesh.flip.flipMarked')}</b>
            {t('mesh.flip.info2Mid2')}
            <b>Ctrl+Z</b>
            {t('mesh.flip.info2Post')}
          </p>
        </InfoDot>
      </div>

      <MarkTools escapeNote={t('mesh.flip.escapeNote')} onClear={onClear} />

      <div className="toolrow">
        <button
          className={marked > 0 ? 'primary' : undefined}
          data-test="flip-marked"
          // Enter, or a middle click, flips what was just marked — never the
          // whole part, which a stray click would turn over.
          data-confirm={1}
          disabled={!ready || busy || marked === 0}
          onClick={() => flip('marked')}
          title={t('mesh.flip.flipMarkedTitle')}
        >
          {label('marked', t('mesh.flip.flipMarked'))}
        </button>
        <button
          className={marked > 0 ? undefined : 'primary'}
          data-test="flip-all"
          disabled={!ready || busy}
          onClick={() => flip('all')}
          title={t('mesh.flip.flipAllTitle')}
        >
          {label('all', t('mesh.flip.flipAll'))}
        </button>
      </div>
      {ready && marked === 0 && !editing && (
        <p className="hint">{t('mesh.flip.markHint')}</p>
      )}
      {ready && !backfaces && (
        <p className="hint" data-test="flip-backfaces-hint">
          {t('mesh.flip.backfacesHintPre')}
          <b>{t('mesh.flip.backfaces')}</b>
          {t('mesh.flip.backfacesHintPost')}
        </p>
      )}
    </div>
  )
}
