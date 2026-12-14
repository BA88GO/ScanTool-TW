// SPDX-License-Identifier: AGPL-3.0-only
// Mirror: the scan reflected across a plane — the whole part, or one side of
// it reflected onto the other to make it symmetric.

import { useShallow } from 'zustand/react/shallow'
import { isWorldAxis, SECTION_REF_KINDS, type SectionRef } from '../../../../src/core/section/frame'
import { useStore } from '../../../../src/state/store'
import { useT } from '../../../../src/i18n'
import { InfoDot } from '../../../../src/ui/InfoDot'
import { NumberField } from '../../../../src/ui/NumberField'
import { providersFor } from '../../../../src/ui/RefSelect'
import { PlaneRefOptions } from '../../../../src/ui/SectionEditor'
import { cutPlaneOf } from '../../core/cutPlane'
import { useMeshTools, type MirrorMode } from '../../state/meshStore'

const MODES: { id: MirrorMode; labelKey: string; titleKey: string }[] = [
  { id: 'whole', labelKey: 'mesh.mirror.modeWhole', titleKey: 'mesh.mirror.modeWholeTitle' },
  { id: 'symmetric', labelKey: 'mesh.mirror.modeSymmetric', titleKey: 'mesh.mirror.modeSymmetricTitle' },
]

export function MirrorTool({ ready, busy, onMirror }: { ready: boolean; busy: boolean; onMirror: () => void }) {
  const { t } = useT()
  // Only what the panel reads: the whole store would render it again on
  // every write to it, the mirror preview's while its offset is dragged.
  const m = useMeshTools(
    useShallow((s) => ({
      editing: s.editing,
      mirrorKeep: s.mirrorKeep,
      mirrorMode: s.mirrorMode,
      mirrorOffset: s.mirrorOffset,
      mirrorOffsetAuto: s.mirrorOffsetAuto,
      mirrorRef: s.mirrorRef,
      setMirrorKeep: s.setMirrorKeep,
      setMirrorMode: s.setMirrorMode,
      setMirrorOffset: s.setMirrorOffset,
      setMirrorRef: s.setMirrorRef,
    })),
  )
  const elements = useStore((s) => s.elements)
  const modelCenter = useStore((s) => s.modelCenter)
  const modelSize = useStore((s) => s.modelSize)
  const options = providersFor(['plane', 'axis'], elements, undefined, SECTION_REF_KINDS)
  const plane = cutPlaneOf(m.mirrorRef, m.mirrorOffset, m.mirrorOffsetAuto, m.mirrorKeep, elements, modelCenter, undefined, 2 * modelSize)
  const axisName = isWorldAxis(m.mirrorRef) ? m.mirrorRef.toUpperCase() : null
  const parseRef = (v: string): SectionRef => (isWorldAxis(v) ? v : Number(v))
  const symmetric = m.mirrorMode === 'symmetric'

  return (
    <div className="group" data-test="mirror-tool">
      <div className="sec-head">
        {t('mesh.mirror.title')}
        <InfoDot title={t('mesh.mirror.infoTitle')}>
          <p>
            <b>{t('mesh.mirror.modeWhole')}</b>
            {t('mesh.mirror.infoMid1')}
            <b>{t('mesh.mirror.modeSymmetric')}</b>
            {t('mesh.mirror.infoMid2')}
            <b>Ctrl+Z</b>
            {t('mesh.mirror.infoPost')}
          </p>
        </InfoDot>
      </div>

      <div className="field">
        <span>{t('mesh.mirror.modeLabel')}</span>
        <div className="moderow" role="radiogroup" aria-label={t('mesh.mirror.modeAria')}>
          {MODES.map((mode) => (
            <button
              key={mode.id}
              role="radio"
              aria-checked={m.mirrorMode === mode.id}
              className={m.mirrorMode === mode.id ? 'on' : undefined}
              data-test={`mirror-mode-${mode.id}`}
              disabled={busy}
              onClick={() => m.setMirrorMode(mode.id)}
              title={t(mode.titleKey)}
            >
              {t(mode.labelKey)}
            </button>
          ))}
        </div>
      </div>

      <label className="field">
        <span>{t('mesh.mirror.refLabel')}</span>
        <select
          data-test="mirror-ref"
          value={String(m.mirrorRef)}
          disabled={busy}
          onChange={(e) => m.setMirrorRef(parseRef(e.target.value))}
        >
          <PlaneRefOptions options={options} />
          {!axisName && !options.some((el) => el.id === m.mirrorRef) && (
            <option value={String(m.mirrorRef)}>{t('mesh.common.deletedElement')}</option>
          )}
        </select>
      </label>

      <NumberField
        label={axisName ?? t('mesh.mirror.offsetLabel')}
        testId="mirror-offset"
        value={plane?.offset ?? m.mirrorOffset}
        step={0.1}
        min={-1e6}
        kind="length"
        disabled={busy || !plane}
        onCommit={m.setMirrorOffset}
        hint={
          axisName
            ? t('mesh.mirror.offsetAxisHint', { axis: axisName })
            : t('mesh.mirror.offsetElemHint')
        }
      />

      {symmetric && (
        <div className="field">
          <span>{t('mesh.mirror.keepLabel')}</span>
          <div className="moderow" role="radiogroup" aria-label={t('mesh.mirror.keepAria')}>
            {(['plus', 'minus'] as const).map((k) => (
              <button
                key={k}
                role="radio"
                aria-checked={m.mirrorKeep === k}
                className={m.mirrorKeep === k ? 'on' : undefined}
                data-test={`mirror-keep-${k}`}
                disabled={busy}
                onClick={() => m.setMirrorKeep(k)}
                title={k === 'plus' ? t('mesh.mirror.keepPlusTitle') : t('mesh.mirror.keepMinusTitle')}
              >
                {t('mesh.cut.sideLabel', { sign: k === 'plus' ? '+' : '−', axis: axisName ?? '' })}
              </button>
            ))}
          </div>
        </div>
      )}

      <button
        className="primary block"
        data-test="mirror-scan"
        data-confirm={1}
        disabled={!ready || busy || !plane}
        onClick={onMirror}
      >
        {m.editing ? (
          <>
            <span className="spinner" />
            {t('mesh.mirror.mirroring')}
          </>
        ) : symmetric ? (
          t('mesh.mirror.runSymmetric')
        ) : (
          t('mesh.mirror.runWhole')
        )}
      </button>
      {!plane && <p className="hint">{t('mesh.mirror.chooseRef')}</p>}
      {plane && ready && (
        <p className="hint" data-test="mirror-hint">
          {symmetric ? t('mesh.mirror.hintSymmetric') : t('mesh.mirror.hintWhole')}
        </p>
      )}
    </div>
  )
}
