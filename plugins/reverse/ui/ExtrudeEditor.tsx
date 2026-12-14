// SPDX-License-Identifier: AGPL-3.0-only
// The Extrude box: the profiles picked, the extent from and to the sketch's
// plane or a face, the taper, the direction and the body operation, with
// the preview and the live map.

import { useLength } from '../../../src/app/useUnits'
import { useT } from '../../../src/i18n'
import { Icon } from '../../../src/ui/icons'
import { InfoDot } from '../../../src/ui/InfoDot'
import { NameField } from '../../../src/ui/RefSelect'
import type { FaceRef, PlaneRef, SketchFeature } from '../core/features'
import { MAX_TAPER_DEG } from '../core/preview'
import { describeFaceIn } from '../core/topo'
import { extrudeDraftReady, useReverse } from '../state/reStore'
import { DirectionField } from './DirectionField'
import { AnalysisRow, BuildSays, Num, OpFields, PreviewLine, ProfilesField, useRegionCount } from './featureFields'
import { PlaneSelect } from './PlaneSelect'
import { formatBodyNameZh, formatFeatureNameZh } from './formatCadErrorZh'
import { useEffect, useRef } from 'react'

export function ExtrudeEditor() {
  const { t, lang } = useT()
  const draft = useReverse((s) => s.extrudeDraft)
  const features = useReverse((s) => s.features)
  const bodies = useReverse((s) => s.bodies)
  const preview = useReverse((s) => s.preview)
  const len = useLength()
  const describeFace = describeFaceIn(len.units)
  const re = useReverse
  const sketches = features.filter((f): f is SketchFeature => f.kind === 'sketch')
  const sketch = sketches.find((s) => s.id === draft?.sketchId)
  const found = useRegionCount(sketch)
  const box = useRef<HTMLDivElement | null>(null)
  const open = draft !== null
  const picked = draft?.regions.length ?? 0
  // To takes the keys as the box opens, its number selected to be typed
  // over, and again once a profile is picked on the part — never from
  // another field the operator is in.
  useEffect(() => {
    if (!open) return
    const active = document.activeElement
    if (active instanceof HTMLElement && (active.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName))) return
    const to = box.current?.querySelector<HTMLInputElement>('input[data-test="extrude-to"]')
    to?.focus()
    to?.select()
  }, [open, draft?.featureId, picked])
  if (!draft) return null
  const set = (patch: Partial<NonNullable<typeof draft>>) => re.getState().setExtrude(patch)
  const create = () => {
    re.getState().setHint(null)
    re.getState().commitExtrude()
  }
  const extent = draft.extent
  // The distance an extent switched to starts at: 10 mm, or half an inch.
  const start = len.fromDisplay(len.step(10))
  // A join or a cut needs a body made before this feature — a solid one: a
  // sheet or a fitted surface has no inside to add to or take from.
  const targets = bodies.filter((b) => b.id !== draft.featureId && !b.surface)
  const ready = extrudeDraftReady(draft)
  const featureName = (name: string) => (lang === 'en' ? name : formatFeatureNameZh(name))
  const bodyLabel = (name: string) => (lang === 'en' ? name : (formatBodyNameZh(name) ?? name))
  return (
    <div className="draftbox" data-test="extrude-editor" ref={box}>
      <div className="sec-head">{draft.featureId !== undefined ? t('rev.common.editNamed', { name: featureName(draft.name ?? '') }) : t('rev.extrude.newTitle')}</div>
      {draft.featureId !== undefined && <NameField value={draft.name ?? ''} testId="extrude-name" onChange={(name) => set({ name })} />}
      <BuildSays featureId={draft.featureId} />
      {draft.face ? (
        <div className="field">
          <span>
            {t('rev.common.profile')}
            <InfoDot title={t('rev.extrude.faceProfileTitle')}>
              <p>
                {t('rev.extrude.faceProfileInfo')}
              </p>
            </InfoDot>
          </span>
          <span className="picked" data-test="extrude-face-profile">
            {t('rev.extrude.faceOfBody', {
              face: describeFace(draft.face.face),
              body: (() => {
                const b = bodies.find((x) => x.id === draft.face!.body)?.name
                if (b) return bodyLabel(b)
                const f = features.find((x) => x.id === draft.face!.body)?.name
                return f ? featureName(f) : t('rev.common.body')
              })(),
            })}
          </span>
        </div>
      ) : (
        <>
          <label className="field">
            <span>{t('rev.common.sketch')}</span>
            <select data-test="extrude-sketch" value={draft.sketchId ?? ''} onChange={(e) => set({ sketchId: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">{t('rev.common.selectPlaceholder')}</option>
              {sketches.map((s) => (
                <option key={s.id} value={s.id}>
                  {featureName(s.name)}
                </option>
              ))}
            </select>
          </label>
          <ProfilesField picked={draft.regions.length} found={found} testPrefix="extrude" />
        </>
      )}
      <PreviewLine preview={preview} testPrefix="extrude" />
      <AnalysisRow testPrefix="extrude" />
      <label className="field">
        <span>{t('rev.extrude.extent')}</span>
        <select
          data-test="extrude-extent"
          value={extent.kind}
          onChange={(e) => {
            const kind = e.target.value as typeof extent.kind
            set({
              extent:
                kind === 'distance'
                  ? { kind, from: 0, to: start }
                  : kind === 'symmetric'
                    ? { kind, total: start }
                    : kind === 'toPlane'
                      ? { kind, from: 0, plane: null as unknown as PlaneRef }
                      : kind === 'toFace'
                        ? { kind, from: 0, body: -1, face: null as unknown as FaceRef }
                        : kind === 'toBody'
                          ? { kind, from: 0, body: -1 }
                          : kind === 'toNext' || kind === 'toLast'
                          ? { kind, from: 0 }
                          : { kind: 'betweenPlanes', a: null as unknown as PlaneRef, b: null as unknown as PlaneRef },
            })
          }}
        >
          <option value="distance">{t('rev.extrude.ext.distance')}</option>
          <option value="toPlane">{t('rev.extrude.ext.toPlane')}</option>
          <option value="toFace">{t('rev.extrude.ext.toFace')}</option>
          <option value="toBody">{t('rev.extrude.ext.toBody')}</option>
          <option value="toNext">{t('rev.extrude.ext.toNext')}</option>
          <option value="toLast">{t('rev.extrude.ext.toLast')}</option>
          <option value="betweenPlanes">{t('rev.extrude.ext.betweenPlanes')}</option>
          <option value="symmetric">{t('rev.extrude.ext.symmetric')}</option>
        </select>
      </label>
      <div className="toolrow">
        <button
          className="withicon"
          data-test="extrude-flip"
          disabled={extent.kind !== 'distance' && extent.kind !== 'toNext' && extent.kind !== 'toLast' && extent.kind !== 'toBody'}
          title={
            extent.kind === 'distance'
              ? t('rev.extrude.flip.distance')
              : extent.kind === 'toNext' || extent.kind === 'toLast' || extent.kind === 'toBody'
                ? t('rev.extrude.flip.toBody')
              : extent.kind === 'symmetric'
                ? t('rev.extrude.flip.symmetric')
                : t('rev.extrude.flip.plane')
          }
          onClick={() => re.getState().flipExtrude()}
        >
          <Icon name="flip" size={16} />
          {t('rev.common.reverseDirection')}
        </button>
      </div>
      {extent.kind === 'distance' && (
        <>
          <Num label={t('rev.extrude.to')} testId="extrude-to" slot="extent.to" value={extent.to} nominal="length" passKeys={{ enter: create }} onCommit={(v) => set({ extent: { ...extent, to: v } })} hint={t('rev.extrude.toHint')} />
          <Num label={t('rev.extrude.from')} testId="extrude-from" slot="extent.from" value={extent.from} nominal="length" onCommit={(v) => set({ extent: { ...extent, from: v } })} hint={t('rev.extrude.fromHint')} />
          <p className="hint" data-test="extrude-pick-hint">
            {t('rev.extrude.pickHint')}
            <InfoDot title={t('rev.extrude.pickInfoTitle')}>
              <p>
                {t('rev.extrude.pickInfoBody')}
              </p>
            </InfoDot>
          </p>
        </>
      )}
      {extent.kind === 'symmetric' && (
        <>
          <Num label={t('rev.extrude.total')} testId="extrude-total" slot="extent.total" value={extent.total} nominal="length" onCommit={(v) => set({ extent: { ...extent, total: v } })} hint={t('rev.extrude.totalHint')} />
          <p className="hint" data-test="extrude-pick-hint">
            {t('rev.extrude.symmetricPickHint')}
          </p>
        </>
      )}
      {extent.kind === 'toPlane' && (
        <>
          <Num label={t('rev.extrude.from')} testId="extrude-from" slot="extent.from" value={extent.from} nominal="length" onCommit={(v) => set({ extent: { ...extent, from: v } })} hint={t('rev.extrude.fromShortHint')} />
          <label className="field">
            <span>{t('rev.extrude.upTo')}</span>
            <PlaneSelect value={extent.plane} testId="extrude-plane" placeholder={t('rev.extrude.choosePlane')} onChange={(plane) => set({ extent: { ...extent, plane } })} />
          </label>
        </>
      )}
      {extent.kind === 'toFace' && (
        <>
          <Num label={t('rev.extrude.from')} testId="extrude-from" slot="extent.from" value={extent.from} nominal="length" onCommit={(v) => set({ extent: { ...extent, from: v } })} hint={t('rev.extrude.fromShortHint')} />
          <div className="field">
            <span>{t('rev.extrude.upTo')}</span>
            <span className="picked" data-test="extrude-to-face">
              {extent.face ? describeFace(extent.face) : t('rev.extrude.clickBodyFace')}
            </span>
          </div>
        </>
      )}
      {extent.kind === 'toBody' && (
        <>
          <Num label={t('rev.extrude.from')} testId="extrude-from" slot="extent.from" value={extent.from} nominal="length" onCommit={(v) => set({ extent: { ...extent, from: v } })} hint={t('rev.extrude.fromShortHint')} />
          <label className="field">
            <span>{t('rev.extrude.upTo')}</span>
            <select data-test="extrude-to-body" value={extent.body >= 0 ? extent.body : ''} onChange={(e) => set({ extent: { ...extent, body: e.target.value === '' ? -1 : Number(e.target.value) } })}>
              <option value="">{t('rev.extrude.chooseBody')}</option>
              {bodies
                .filter((b) => b.id !== draft.featureId)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {bodyLabel(b.name)}
                  </option>
                ))}
            </select>
          </label>
          <p className="hint" data-test="extrude-until">{t('rev.extrude.toBodyHint')}</p>
        </>
      )}
      {(extent.kind === 'toNext' || extent.kind === 'toLast') && (
        <>
          <Num label={t('rev.extrude.from')} testId="extrude-from" slot="extent.from" value={extent.from} nominal="length" onCommit={(v) => set({ extent: { ...extent, from: v } })} hint={t('rev.extrude.fromShortHint')} />
          <p className="hint" data-test="extrude-until">
            {extent.kind === 'toNext'
              ? draft.op === 'cut'
                ? t('rev.extrude.toNextCutHint')
                : t('rev.extrude.toNextJoinHint')
              : draft.op === 'cut'
                ? t('rev.extrude.toLastCutHint')
                : t('rev.extrude.toLastJoinHint')}
            {draft.op === 'new' && t('rev.extrude.measuredAgainstAll')}
          </p>
        </>
      )}
      {extent.kind === 'betweenPlanes' && (
        <>
          <label className="field">
            <span>{t('rev.extrude.fromPlane')}</span>
            <PlaneSelect value={extent.a} testId="extrude-plane-a" placeholder={t('rev.extrude.chooseFromPlane')} onChange={(a) => set({ extent: { ...extent, a } })} />
          </label>
          <label className="field">
            <span>{t('rev.extrude.toPlane')}</span>
            <PlaneSelect value={extent.b} testId="extrude-plane-b" placeholder={t('rev.extrude.chooseToPlane')} onChange={(b) => set({ extent: { ...extent, b } })} />
          </label>
        </>
      )}
      {/* Fusion's taper: positive leans the sides out. The feature keeps a
          mould's draft, positive leaning in — the same number turned over. */}
      <Num
        label={t('rev.extrude.taper')}
        unit="°"
        testId="extrude-taper" slot="taper"
        value={draft.draftDeg === 0 ? 0 : -draft.draftDeg}
        nominal="angle"
        onCommit={(v) => set({ draftDeg: v === 0 ? 0 : -Math.max(-MAX_TAPER_DEG, Math.min(MAX_TAPER_DEG, v)) })}
        hint={t('rev.extrude.taperHint')}
      />
      <DirectionField direction={draft.direction} normal={draft.face ? draft.face.face.dir : (sketch?.frame.normal ?? null)} onChange={(direction) => set({ direction })} />
      <OpFields op={draft.op} canCut={targets.length > 0} testPrefix="extrude" onOp={(op) => re.getState().setExtrudeOp(op)} />
      <button className="primary block" data-test="extrude-create" disabled={!ready} title={t('rev.common.enterOrMiddleClick')} onClick={create}>
        {draft.featureId !== undefined ? t('rev.common.saveChanges') : t('rev.extrude.create')}
      </button>
      <div className="toolrow">
        <button data-test="extrude-cancel" onClick={() => { re.getState().setHint(null); re.getState().cancelExtrude() }}>
          {t('rev.common.cancel')}
        </button>
      </div>
    </div>
  )
}
