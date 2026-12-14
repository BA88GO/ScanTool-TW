// SPDX-License-Identifier: AGPL-3.0-only
// The Revolve box: the profiles picked, the axis, the angle or a coil's
// pitch and turns, the body operation, with the preview and the live map.

import { WORLD_AXES } from '../../../src/core/section/frame'
import { useT } from '../../../src/i18n'
import { useStore } from '../../../src/state/store'
import { Icon } from '../../../src/ui/icons'
import { InfoDot } from '../../../src/ui/InfoDot'
import { RefPicker } from '../../../src/ui/RefPicker'
import { NameField } from '../../../src/ui/RefSelect'
import type { AxisRef, SketchFeature } from '../core/features'
import { revolveAngle, revolveDraftReady, useReverse } from '../state/reStore'
import { AnalysisRow, BuildSays, Num, OpFields, PreviewLine, ProfilesField, useRegionCount } from './featureFields'
import { formatFeatureNameZh } from './formatCadErrorZh'

export function RevolveEditor() {
  const { t, lang } = useT()
  const draft = useReverse((s) => s.revolveDraft)
  const features = useReverse((s) => s.features)
  const bodies = useReverse((s) => s.bodies)
  const preview = useReverse((s) => s.preview)
  const elements = useStore((s) => s.elements)
  const re = useReverse
  const sketches = features.filter((f): f is SketchFeature => f.kind === 'sketch')
  const sketch = sketches.find((s) => s.id === draft?.sketchId)
  const found = useRegionCount(sketch)
  if (!draft) return null
  const set = (patch: Partial<NonNullable<typeof draft>>) => re.getState().setRevolve(patch)
  const targets = bodies.filter((b) => b.id !== draft.featureId && !b.surface)
  const axisOptions: { key: string; label: string; ref: AxisRef }[] = [
    ...(sketch ? sketch.sketch.entities.filter((e) => e.kind === 'line').map((e) => ({ key: `sketch:${e.id}`, label: `${sketch.name} line ${e.id}${e.construction ? ' (construction)' : ''}`, ref: { kind: 'sketchLine', entity: e.id } as AxisRef })) : []),
    ...elements
      .filter((e) => e.fit && (e.fit.kind === 'line' || e.fit.kind === 'cylinder' || e.fit.kind === 'cone' || e.fit.kind === 'circle'))
      .map((e) => ({ key: `element:${e.id}`, label: e.name, ref: { kind: 'element', id: e.id } as AxisRef })),
    ...WORLD_AXES.map((axis) => ({ key: `world:${axis}`, label: `${axis.toUpperCase()} axis`, ref: { kind: 'world', axis } as AxisRef })),
  ]
  const axisKey = draft.axis ? (draft.axis.kind === 'sketchLine' ? `sketch:${draft.axis.entity}` : draft.axis.kind === 'element' ? `element:${draft.axis.id}` : `world:${draft.axis.axis}`) : ''
  const ready = revolveDraftReady(draft)
  const coil = draft.pitch !== 0
  const featureName = (name: string) => (lang === 'en' ? name : formatFeatureNameZh(name))
  // The hovered axis shows on the part as a line across it; with nothing
  // hovered, the chosen one does.
  const hintAxis = (key: string | null) => {
    const o = (key ? axisOptions.find((x) => x.key === key) : undefined) ?? (axisKey ? axisOptions.find((x) => x.key === axisKey) : undefined)
    re.getState().setHint(o ? { kind: 'axis', ref: o.ref, sketchId: draft.sketchId, name: o.label } : null)
  }
  return (
    <div className="draftbox" data-test="revolve-editor">
      <div className="sec-head">{draft.featureId !== undefined ? t('rev.common.editNamed', { name: featureName(draft.name ?? '') }) : coil ? t('rev.revolve.newCoil') : t('rev.revolve.newRevolve')}</div>
      {draft.featureId !== undefined && <NameField value={draft.name ?? ''} testId="revolve-name" onChange={(name) => set({ name })} />}
      <BuildSays featureId={draft.featureId} />
      <label className="field">
        <span>{t('rev.common.sketch')}</span>
        <select data-test="revolve-sketch" value={draft.sketchId ?? ''} onChange={(e) => set({ sketchId: e.target.value === '' ? null : Number(e.target.value), axis: null })}>
          <option value="">{t('rev.common.selectPlaceholder')}</option>
          {sketches.map((s) => (
            <option key={s.id} value={s.id}>
              {featureName(s.name)}
            </option>
          ))}
        </select>
      </label>
      <ProfilesField picked={draft.regions.length} found={found} testPrefix="revolve" />
      <label className="field">
        <span>
          {t('rev.revolve.axis')}
          <InfoDot title={t('rev.revolve.axis')}>
            <p>
              {t('rev.revolve.axisInfo')}
            </p>
          </InfoDot>
        </span>
        <RefPicker
          value={axisKey || null}
          options={axisOptions.map((o) => ({ key: o.key, label: o.label, group: o.key.startsWith('sketch:') ? t('rev.revolve.groupSketchLines') : o.key.startsWith('element:') ? t('rev.revolve.groupElements') : t('rev.revolve.groupAxes') }))}
          placeholder={t('rev.revolve.axisPlaceholder')}
          testId="revolve-axis"
          onChange={(key) => {
            const o = axisOptions.find((x) => x.key === key)
            set({ axis: o?.ref ?? null })
            if (o) re.getState().setHint({ kind: 'axis', ref: o.ref, sketchId: draft.sketchId, name: o.label })
          }}
          onHover={hintAxis}
        />
      </label>
      <PreviewLine preview={draft.axis === null ? { status: 'idle' } : preview} testPrefix="revolve" />
      <AnalysisRow testPrefix="revolve" />
      <label className="checkrow">
        <input type="checkbox" data-test="revolve-coil" checked={coil} onChange={(e) => re.getState().setRevolveCoil(e.target.checked)} />
        <span>
          {t('rev.revolve.coilLabel')}
          <InfoDot title={t('rev.revolve.coilTitle')}>
            <p>
              {t('rev.revolve.coilInfo')}
            </p>
          </InfoDot>
        </span>
      </label>
      <Num
        label={t('rev.revolve.angle')}
        unit="°"
        testId="revolve-angle" slot="angleDeg"
        value={draft.angleDeg}
        nominal="angle"
        onCommit={(v) => set({ angleDeg: revolveAngle(v, draft.pitch) })}
        hint={coil ? t('rev.revolve.angleHintCoil') : t('rev.revolve.angleHintRevolve')}
      />
      {coil && (
        <>
          <Num
            label={t('rev.revolve.pitch')}
            testId="revolve-pitch" slot="pitch"
            value={draft.pitch}
            onCommit={(v) => {
              if (v !== 0) set({ pitch: v })
            }}
            hint={t('rev.revolve.pitchHint')}
          />
          <Num label={t('rev.revolve.turns')} unit={t('rev.revolve.turnsUnit')} testId="revolve-turns" slot="turns" value={Math.round((draft.angleDeg / 360) * 1e4) / 1e4} onCommit={(v) => set({ angleDeg: revolveAngle(v * 360, draft.pitch) })} hint={t('rev.revolve.turnsHint')} />
          <Num label={t('rev.revolve.height')} testId="revolve-height" slot="height" value={Math.round(Math.abs(draft.pitch) * (draft.angleDeg / 360) * 1e4) / 1e4} onCommit={(v) => set({ angleDeg: revolveAngle((Math.abs(v) / Math.abs(draft.pitch)) * 360, draft.pitch) })} hint={t('rev.revolve.heightHint')} />
          <label className="checkrow">
            <input type="checkbox" data-test="revolve-left" checked={draft.leftHanded} onChange={(e) => set({ leftHanded: e.target.checked })} />
            <span>{t('rev.revolve.leftHanded')}</span>
          </label>
          <div className="toolrow">
            <button className="withicon" data-test="revolve-flip" title={t('rev.revolve.flipTitle')} onClick={() => set({ pitch: -draft.pitch })}>
              <Icon name="flip" size={16} />
              {t('rev.common.reverseDirection')}
            </button>
          </div>
        </>
      )}
      <OpFields op={draft.op} canCut={targets.length > 0} testPrefix="revolve" onOp={(op) => set({ op })} />
      <button className="primary block" data-test="revolve-create" disabled={!ready} title={t('rev.common.enterOrMiddleClick')} onClick={() => { re.getState().setHint(null); re.getState().commitRevolve() }}>
        {draft.featureId !== undefined ? t('rev.common.saveChanges') : coil ? t('rev.revolve.createCoil') : t('rev.revolve.createRevolve')}
      </button>
      <div className="toolrow">
        <button data-test="revolve-cancel" onClick={() => { re.getState().setHint(null); re.getState().cancelRevolve() }}>
          {t('rev.common.cancel')}
        </button>
      </div>
    </div>
  )
}
