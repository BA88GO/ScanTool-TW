// SPDX-License-Identifier: AGPL-3.0-only
// The chips that follow a click on the part in the Reverse engineer
// workspace when no editor is open: what the thing under the click can
// become. A sketch's region offers Extrude and Revolve, an element with an
// axis offers a revolve about it, a plane and a flat body face a sketch on
// it. Object first, verb second — the way Fusion's marking menu
// and Onshape's context toolbar work — so a beginner never has to find the
// panel's feature keys to get from a closed profile to a body. The bar
// stands near the click and goes away on the next press or scroll in the
// viewport, since either moves the camera or picks something else. A pick
// on the bodies heads its readings with the part it is on — its name, the
// components it is in — and keys to hide it or every other part.

import { useEffect, useLayoutEffect, useState } from 'react'
import { type I18nParams, type Lang, t as translate, useT } from '../../../src/i18n'
import { frameOnFace, movableFace, partialRound } from '../core/features'
import { worldPlaneName } from '../../../src/core/section/frame'
import { projectFaceOutline } from '../core/project'
import { snapFitKind } from '../core/snapFace'
import { selectionInfo } from '../core/selectionInfo'
import { KeyIcon, type KeyIconName } from './reIcons'
import { bodyColor, openFeatureEditor, roundFaceLength, selectionItems, useReverse, type ReSelection } from '../state/reStore'
import { useStore } from '../../../src/state/store'
import { useUnits } from '../../../src/app/useUnits'
import { ThreadIcon } from './ThreadIcon'
import { reverseSession } from '../app/reSession'
import { usePrefs } from '../../../src/state/prefsStore'
import { commonFolder, folderOf } from '../core/bodyFolders'
import type { FaceInfo } from '../core/build'
import { folderPathText, isolateBodies, othersHidden } from './BodyList'
import { pinNoteOnItems, useNotesOn } from '../app/useNotePins'
import { formatBodyNameZh, formatFeatureNameZh, formatPlaneLabelZh } from './formatCadErrorZh'

/** What the status line says as a sketch opens on a plane — from a chip or
 *  from the panel's Sketch on list. */
export function sketchStartedText(): string {
  return translate('rev.chips.sketchStarted')
}

/** The picture a chip carries — the feature key's own. */
const CHIP_ICON: Record<string, KeyIconName> = { note: 'note', 'move-body': 'moveBody', edit: 'edit', 'edit-sketch': 'edit', 'extrude-face': 'extrude', 'move-face': 'moveFace', 'delete-face': 'deleteFace', snap: 'moveFace', draft: 'draft', extrude: 'extrude', revolve: 'revolve', 'revolve-about': 'revolve', hole: 'hole', extract: 'extract', 'sketch-here': 'sketch', 'sketch-on': 'sketch', shell: 'shell', mirror: 'mirror', fillet: 'fillet', chamfer: 'chamfer', 'hide-plane': 'eyeOff', clearance: 'dimDistance' }

/** The chip that moves the bodies picked — or copies them, the box's
 *  tick — by the gizmo or by numbers. */
function moveChip(bodies: number[], t: (key: string, params?: I18nParams) => string): { key: string; label: string; title: string; run: () => void } {
  const one = bodies.length === 1
  return {
    key: 'move-body',
    label: one ? t('rev.chips.moveBody') : t('rev.chips.moveBodies'),
    title: one ? t('rev.chips.moveBodyTitle') : t('rev.chips.moveBodiesTitle'),
    run: () => useReverse.getState().startFeature('moveBody', { bodies }),
  }
}

/** The faces a Delete face opened on a face starts with: the whole round,
 *  hole or boss it is part of, as a click in the box takes it — or the
 *  face alone. */
function deleteGroup(bodyId: number, face: FaceInfo): FaceInfo[] {
  const group = reverseSession()?.deleteFacesAt(bodyId, face.hash, true) ?? []
  return group.length > 0 ? group : [face]
}

/** What the chips say for each kind of thing picked. */
function chipsFor(sel: ReSelection, t: (key: string, params?: I18nParams) => string, lang: Lang): { key: string; label: string; title: string; run: () => void }[] {
  const re = useReverse.getState
  switch (sel.kind) {
    case 'region':
      return [
        { key: 'extrude', label: t('rev.chips.extrude'), title: t('rev.chips.extrudeRegionTitle'), run: () => re().startExtrude(sel.sketchId, [sel.key]) },
        { key: 'revolve', label: t('rev.chips.revolve'), title: t('rev.chips.revolveRegionTitle'), run: () => re().startRevolve(sel.sketchId, [sel.key]) },
        { key: 'edit-sketch', label: t('rev.chips.editSketch'), title: t('rev.chips.editSketchTitle'), run: () => re().editSketch(sel.sketchId) },
      ]
    case 'element': {
      const fit = useStore.getState().elements.find((e) => e.id === sel.id)?.fit
      const hasBody = re().bodies.length > 0
      const chips: { key: string; label: string; title: string; run: () => void }[] = []
      if (fit && (fit.kind === 'line' || fit.kind === 'cylinder' || fit.kind === 'cone' || fit.kind === 'circle')) {
        chips.push({ key: 'revolve-about', label: t('rev.chips.revolveAboutAxis'), title: t('rev.chips.revolveAboutAxisTitle', { name: sel.name }), run: () => re().startRevolve(null, null, { kind: 'element', id: sel.id }) })
      }
      if (fit && hasBody && (fit.kind === 'cylinder' || fit.kind === 'circle')) {
        chips.push({ key: 'hole', label: t('rev.chips.hole'), title: t('rev.chips.holeAlongTitle', { name: sel.name }), run: () => re().startFeature('hole', { axis: { kind: 'element', id: sel.id }, radius: fit.radius }) })
      }
      // A plane is sketched on as it is from the panel's Sketch on list.
      if (fit?.kind === 'plane') {
        chips.push({
          key: 'sketch-on',
          label: t('rev.chips.sketch'),
          title: t('rev.chips.sketchOnTitle', { name: sel.name }),
          run: () => {
            if (!re().startSketchOn({ kind: 'plane', id: sel.id })) useStore.getState().setError(t('rev.chips.planeUnavailable'))
            else useStore.getState().setStatus(sketchStartedText())
          },
        })
      }
      if (fit && (fit.kind === 'plane' || fit.kind === 'cylinder' || fit.kind === 'cone' || fit.kind === 'sphere' || fit.kind === 'torus')) {
        chips.push({ key: 'extract', label: t('rev.chips.extract'), title: t('rev.chips.extractTitle', { name: sel.name }), run: () => re().startFeature('extract', { element: sel.id }) })
      }
      return chips
    }
    case 'coordinatePlane': {
      const rawName = worldPlaneName(sel.axis)
      const name = lang === 'en' ? rawName : formatPlaneLabelZh(rawName)
      return [
        {
          key: 'sketch-on',
          label: t('rev.chips.sketch'),
          title: t('rev.chips.sketchOnTitle', { name }),
          run: () => {
            if (!re().startSketchOn({ kind: 'world', axis: sel.axis, offset: 0 })) useStore.getState().setError(t('rev.chips.planeUnavailable'))
            else useStore.getState().setStatus(sketchStartedText())
          },
        },
        { key: 'hide-plane', label: t('rev.chips.hide'), title: t('rev.chips.hidePlaneTitle', { name }), run: () => re().setPlaneShown(sel.axis, false) },
      ]
    }
    case 'sketchLine':
      return [
        { key: 'revolve-about', label: t('rev.chips.revolveAboutLine'), title: t('rev.chips.revolveAboutLineTitle'), run: () => re().startRevolve(sel.sketchId, null, { kind: 'sketchLine', entity: sel.entity }) },
        { key: 'edit-sketch', label: t('rev.chips.editSketch'), title: t('rev.chips.editSketchTitle'), run: () => re().editSketch(sel.sketchId) },
      ]
    case 'bodyFace': {
      const frame = frameOnFace(sel.face.fingerprint)
      const chips: { key: string; label: string; title: string; run: () => void }[] = []
      // The feature that made the face, opened as its row in the list opens
      // it: a fillet's face goes back to the fillet, a wall to its extrude.
      const maker = re().features.find((f) => f.id === sel.face.fingerprint.origin)
      if (maker) {
        const makerName = lang === 'en' ? maker.name : formatFeatureNameZh(maker.name)
        chips.push({ key: 'edit', label: t('rev.common.editNamed', { name: makerName }), title: t('rev.chips.editMakerTitle', { name: makerName }), run: () => openFeatureEditor(maker.id) })
      }
      // A round face short of a full turn — a fillet's — is neither resized
      // nor threaded: both need the whole way round.
      const partial = partialRound(sel.face)
      // A flat face is pulled as it stands — outward it joins the body,
      // inward it cuts — or sketched on, the sketch opening with the face's
      // own outline projected into it, as a CAD sketch on a face does.
      if (frame) {
        chips.push({
          key: 'extrude-face',
          label: t('rev.chips.extrude'),
          title: t('rev.chips.extrudeFaceTitle'),
          run: () => {
            const why = re().extrudeFace(sel.bodyId, sel.face)
            if (why) useStore.getState().setError(why)
          },
        })
        chips.push({
          key: 'sketch-here',
          label: t('rev.chips.sketchHere'),
          title: t('rev.chips.sketchHereTitle'),
          run: () => {
            const { entities, skipped } = projectFaceOutline(sel.edges, frame, sel.bodyId)
            re().startSketch({ kind: 'bodyFace', body: sel.bodyId, face: sel.face.fingerprint, frame }, frame, entities)
            useStore.getState().setStatus(skipped > 0 ? t('rev.chips.sketchOnFaceSkipped', { skipped }) : t('rev.chips.sketchOnFace'))
          },
        })
      }
      // A face moved by a distance — a round one in radius — or laid on the
      // scan: the scan is clicked next, where the face should be.
      if (movableFace(sel.face.fingerprint) && !partial) {
        chips.push({
          key: 'move-face',
          label: t('rev.chips.moveFace'),
          title: sel.face.fingerprint.kind === 'cylinder' ? t('rev.chips.moveCylFaceTitle') : t('rev.chips.movePlanarFaceTitle'),
          run: () => re().startFeature('moveFace', { body: sel.bodyId, faces: [sel.face] }),
        })
      }
      if (snapFitKind(sel.face.fingerprint) && !partial) {
        chips.push({
          key: 'snap',
          label: t('rev.chips.snap'),
          title: t('rev.chips.snapTitle'),
          run: () => {
            re().startFeature('moveFace', { body: sel.bodyId, faces: [sel.face], snap: true })
            useStore.getState().setStatus(t('rev.chips.snapStatus'))
          },
        })
      }
      chips.push({ key: 'shell', label: t('rev.chips.shell'), title: t('rev.chips.shellFaceTitle'), run: () => re().startFeature('shell', { body: sel.bodyId, faces: [sel.face] }) })
      chips.push({
        key: 'delete-face',
        label: t('rev.chips.deleteFace'),
        title: t('rev.chips.deleteFaceTitle'),
        run: () => re().startFeature('deleteFace', { body: sel.bodyId, faces: deleteGroup(sel.bodyId, sel.face) }),
      })
      if (sel.face.fingerprint.kind === 'cylinder' && sel.face.fingerprint.center) {
        chips.push({ key: 'hole', label: t('rev.chips.hole'), title: t('rev.chips.holeFaceTitle'), run: () => re().startFeature('hole', { body: sel.bodyId, axis: { kind: 'face', face: sel.face.fingerprint }, radius: sel.face.fingerprint.radius ?? 3 }) })
        if (!partial) chips.push({ key: 'thread', label: t('rev.chips.thread'), title: t('rev.chips.threadFaceTitle'), run: () => re().startFeature('thread', { body: sel.bodyId, face: sel.face, length: roundFaceLength(sel.face.fingerprint) }) })
      }
      if (frame) chips.push({ key: 'mirror', label: t('rev.chips.mirror'), title: t('rev.chips.mirrorFaceTitle'), run: () => re().startFeature('mirror', { body: sel.bodyId, plane: { kind: 'face', face: sel.face.fingerprint } }) })
      if (frame) chips.push({ key: 'draft', label: t('rev.chips.draft'), title: t('rev.chips.draftFaceTitle'), run: () => re().startFeature('draft', { body: sel.bodyId, neutral: { kind: 'face', face: sel.face.fingerprint } }) })
      chips.push(moveChip([sel.bodyId], t))
      return chips
    }
    case 'bodyEdge':
      return [
        { key: 'fillet', label: t('rev.chips.fillet'), title: t('rev.chips.filletEdgeTitle'), run: () => re().startFeature('fillet', { body: sel.bodyId, edges: [sel.edge] }) },
        { key: 'chamfer', label: t('rev.chips.chamfer'), title: t('rev.chips.chamferEdgeTitle'), run: () => re().startFeature('chamfer', { body: sel.bodyId, edges: [sel.edge] }) },
        moveChip([sel.bodyId], t),
      ]
    case 'bodyVertex':
      // A corner is read, not built on.
      return []
    case 'bodyItems': {
      // Several edges of one body are rounded or chamfered together, several
      // of its faces opened by one shell; a mixed pick is there to be read.
      const edges = sel.items.filter((i) => i.type === 'edge')
      const faces = sel.items.filter((i) => i.type === 'face')
      const oneBody = sel.items.every((i) => i.bodyId === sel.items[0].bodyId)
      const body = sel.items[0].bodyId
      if (oneBody && edges.length === sel.items.length) {
        const picked = edges.map((i) => i.edge)
        return [
          { key: 'fillet', label: t('rev.chips.fillet'), title: t('rev.chips.filletEdgesTitle', { count: picked.length }), run: () => re().startFeature('fillet', { body, edges: picked }) },
          { key: 'chamfer', label: t('rev.chips.chamfer'), title: t('rev.chips.chamferEdgesTitle', { count: picked.length }), run: () => re().startFeature('chamfer', { body, edges: picked }) },
        ]
      }
      // Picks on two bodies: how they stand to each other — and, on two or
      // more, the bodies moved together.
      const two = [...new Set(sel.items.map((i) => i.bodyId))]
      if (two.length > 2) return [moveChip(two, t)]
      if (two.length === 2) {
        return [
          moveChip(two, t),
          {
            key: 'clearance',
            label: t('rev.chips.clearance'),
            title: t('rev.chips.clearanceTitle'),
            run: () => {
              const s = reverseSession()
              if (!s) return
              s.clearance(two[0], two[1], usePrefs.getState().units).then(
                (r) => useStore.getState().setStatus(r.text),
                (e: unknown) => useStore.getState().setError(t('rev.chips.clearanceErr', { msg: e instanceof Error ? e.message : String(e) })),
              )
            },
          },
        ]
      }
      if (oneBody && faces.length === sel.items.length) {
        const picked = faces.map((i) => i.face)
        const chips = [
          { key: 'shell', label: t('rev.chips.shell'), title: t('rev.chips.shellFacesTitle', { count: picked.length }), run: () => re().startFeature('shell', { body, faces: picked }) },
          { key: 'delete-face', label: t('rev.chips.deleteFaces'), title: t('rev.chips.deleteFacesTitle', { count: picked.length }), run: () => re().startFeature('deleteFace', { body, faces: picked }) },
        ]
        if (picked.every((f) => movableFace(f.fingerprint) && !partialRound(f))) {
          chips.unshift({ key: 'move-face', label: t('rev.chips.moveFaces'), title: t('rev.chips.moveFacesTitle', { count: picked.length }), run: () => re().startFeature('moveFace', { body, faces: picked }) })
        }
        return chips
      }
      return []
    }
  }
}

/** Compact header bar for body picks: body dot + concise title on the left,
 *  small Hide and Details text buttons on the right. */
function ChipHeader({
  ids,
  title,
  showDetails,
  onToggleDetails,
  hasDetails,
}: {
  ids: number[]
  title: string
  showDetails: boolean
  onToggleDetails: () => void
  hasDetails: boolean
}) {
  const { t, lang } = useT()
  const bodies = useReverse((s) => s.bodies)
  const these = bodies.filter((b) => ids.includes(b.id))
  const one = these.length === 1 ? these[0] : null
  const fmtBody = (name: string) => (lang === 'en' ? name : (formatBodyNameZh(name) ?? name))
  const bodyLabel = one ? fmtBody(one.name) : these.length > 1 ? t('rev.body.nBodies', { count: these.length }) : ''
  const names = these.map((b) => fmtBody(b.name)).join(t('rev.chips.nameSep'))
  const re = useReverse.getState
  return (
    <div className="chiphead" data-test="chip-body">
      <div className="chiphead-title">
        {one && <span className="dot" style={{ background: one.color ?? bodyColor(one.id) }} />}
        {bodyLabel && (
          <>
            <span data-test="chip-body-name">{bodyLabel}</span>
            <span className="chiphead-sep">·</span>
          </>
        )}
        <span className="chiphead-kind">{title}</span>
      </div>
      <div className="chiphead-keys">
        {these.length > 0 && (
          <button
            type="button"
            className="chiphead-btn"
            data-test="chip-hide-body"
            title={one ? t('rev.chips.hideBodyTitle', { name: bodyLabel }) : t('rev.chips.hideBodiesTitle', { names })}
            onClick={() => {
              re().setSelection(null)
              re().setBodiesVisible(ids, false)
            }}
          >
            {t('rev.chips.hide')}
          </button>
        )}
        {hasDetails && (
          <button
            type="button"
            className={'chiphead-btn' + (showDetails ? ' active' : '')}
            data-test="chip-toggle-details"
            aria-expanded={showDetails}
            title={showDetails ? t('rev.chips.collapseDetailsTitle') : t('rev.chips.expandDetailsTitle')}
            onClick={onToggleDetails}
          >
            {t('rev.chips.details')}
          </button>
        )}
      </div>
    </div>
  )
}

/** Secondary body actions shown inside the expanded details drawer. */
function BodyExtraActions({ ids }: { ids: number[] }) {
  const { t, lang } = useT()
  const bodies = useReverse((s) => s.bodies)
  const folders = useReverse((s) => s.bodyFolders)
  const these = bodies.filter((b) => ids.includes(b.id))
  if (these.length === 0) return null
  const one = these.length === 1 ? these[0] : null
  const fmtBody = (name: string) => (lang === 'en' ? name : (formatBodyNameZh(name) ?? name))
  const path = one ? folderPathText(folders, folderOf(folders, one.id)?.id ?? null) : ''
  const names = these.map((b) => fmtBody(b.name)).join(t('rev.chips.nameSep'))
  const re = useReverse.getState
  const alone = othersHidden(ids, bodies)
  const hasButtons = bodies.length > these.length || these.length > 1
  if (!path && !hasButtons) return null
  return (
    <div className="chipdetails-body">
      {path && <small data-test="chip-body-path">{t('rev.chips.inPath', { path })}</small>}
      {hasButtons && (
        <span className="chipbody-keys">
          {bodies.length > these.length && (
            <button
              type="button"
              data-test="chip-hide-others"
              title={alone ? t('rev.body.showAllTitle') : t('rev.chips.hideOthersButTitle', { what: one ? fmtBody(one.name) : t('rev.chips.selectedBodies') })}
              onClick={() => (alone ? re().setAllBodiesVisible(true) : isolateBodies(ids))}
            >
              {alone ? t('rev.body.showAll') : t('rev.body.hideOthers')}
            </button>
          )}
          {these.length > 1 && (
            <button
              type="button"
              data-test="chip-make-component"
              title={t('rev.chips.makeComponentTitle', { names })}
              onClick={() => {
                const id = re().addBodyFolder(commonFolder(re().bodyFolders, { bodies: ids }), { bodies: ids })
                useStore.getState().setStatus(t('rev.chips.componentCreatedStatus', { name: re().bodyFolders.find((f) => f.id === id)?.name ?? t('rev.chips.newComponentFallback') }))
              }}
            >
              {t('rev.chips.makeComponent')}
            </button>
          )}
        </span>
      )}
    </div>
  )
}

/** Primary button priority order for 3D bodyFace radial ring (max 5 + More). */
const FACE_PRIMARY_ORDER = ['extrude-face', 'sketch-here', 'move-face', 'shell', 'edit'] as const
const RADIAL_RADIUS_PX = 88

type ChipAction = { key: string; label: string; title: string; run: () => void }

/** Split chips into the primary radial ring (at most 6 slots, reserving the
 *  6th slot for "More" when overflow exists) and the secondary overflow tray. */
function splitRadialChips(
  sel: ReSelection,
  chips: ChipAction[],
  hideAction: ChipAction | null,
): { primary: ChipAction[]; overflow: ChipAction[] } {
  const all = hideAction ? [...chips, hideAction] : chips
  if (sel.kind === 'bodyFace') {
    const primary: ChipAction[] = []
    const used = new Set<string>()
    for (const k of FACE_PRIMARY_ORDER) {
      const hit = all.find((c) => c.key === k)
      if (hit) {
        primary.push(hit)
        used.add(hit.key)
      }
    }
    const rest = all.filter((c) => !used.has(c.key))
    // If there is only 1 extra item, show it directly in the 6th slot instead of a 1-item More drawer.
    if (primary.length + rest.length <= 6) {
      return { primary: [...primary, ...rest], overflow: [] }
    }
    while (primary.length < 5 && rest.length > 0) {
      primary.push(rest.shift()!)
    }
    return { primary, overflow: rest }
  }
  if (all.length <= 6) return { primary: all, overflow: [] }
  return { primary: all.slice(0, 5), overflow: all.slice(5) }
}

export function ContextChips() {
  const { t, lang } = useT()
  const selection = useReverse((s) => s.selection)
  const bodies = useReverse((s) => s.bodies)
  const notesOn = useNotesOn()
  const units = useUnits()
  const [showMore, setShowMore] = useState(false)
  const [showDetails, setShowDetails] = useState(false)

  // Reset drawers whenever selection changes.
  useLayoutEffect(() => {
    setShowMore(false)
    setShowDetails(false)
  }, [selection])

  // Close radial menu on Escape.
  useEffect(() => {
    if (!selection) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        useReverse.getState().setSelection(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selection])

  if (!selection) return null
  const items = selectionItems(selection)
  const chips = chipsFor(selection, t, lang)
  // A note for the agent on what is picked, while the agent connection is
  // on: several edges to round, faces to move, in one note.
  if (notesOn && items.length > 0) {
    chips.push({
      key: 'note',
      label: t('rev.chips.note'),
      title: `Pin a note for the agent on ${items.length === 1 ? `this ${items[0].type === 'vertex' ? 'corner' : items[0].type}` : 'these'} — say what to do with ${items.length === 1 ? 'it' : 'them'}`,
      run: () => pinNoteOnItems(items, selection.at),
    })
  }
  // What the part says about a face, an edge or a corner picked on it — and
  // about two of them, what lies between.
  const info = selectionInfo(items, units)
  if (chips.length === 0 && !info) return null
  const bodyIds = [...new Set(items.map((i) => i.bodyId))]
  const pickedBodies = bodies.filter((b) => bodyIds.includes(b.id))
  // Avoid duplicating "Hide" in the radial ring when the floating info header already shows it.
  const headerHasHide = Boolean(info && pickedBodies.length > 0)
  const hideAction: ChipAction | null =
    !headerHasHide && pickedBodies.length > 0
      ? {
          key: 'hide-body',
          label: t('rev.chips.hide'),
          title:
            pickedBodies.length === 1
              ? t('rev.chips.hideBodyTitle', { name: lang === 'en' ? pickedBodies[0].name : (formatBodyNameZh(pickedBodies[0].name) ?? pickedBodies[0].name) })
              : t('rev.chips.hideBodiesTitle', {
                  names: pickedBodies.map((b) => (lang === 'en' ? b.name : (formatBodyNameZh(b.name) ?? b.name))).join(t('rev.chips.nameSep')),
                }),
          run: () => {
            useReverse.getState().setSelection(null)
            useReverse.getState().setBodiesVisible(bodyIds, false)
          },
        }
      : null

  const { primary, overflow } = splitRadialChips(selection, chips, hideAction)
  const hasMore = overflow.length > 0
  const ringCount = primary.length + (hasMore ? 1 : 0)

  // Clamp radial center inside viewport so neither the top info header nor any ring button clips.
  const padX = RADIAL_RADIUS_PX + 58
  const padTop = info ? RADIAL_RADIUS_PX + 78 : RADIAL_RADIUS_PX + 52
  const padBottom = RADIAL_RADIUS_PX + 52
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720
  const cx = Math.max(padX, Math.min(vw - padX, selection.at.x))
  const cy = Math.max(padTop, Math.min(vh - padBottom, selection.at.y))
  const hasDetails = Boolean(info && (info.rows.length > 0 || selection.kind !== 'bodyItems' || bodyIds.length > 0))

  // Distribute ring items evenly starting from top (-90deg).
  const ringItems: (ChipAction | { key: '__more__'; label: string; title: string; run: () => void })[] = [
    ...primary,
    ...(hasMore
      ? [
          {
            key: '__more__' as const,
            label: t('rev.radial.more'),
            title: t('rev.radial.moreTitle'),
            run: () => setShowMore((v) => !v),
          },
        ]
      : []),
  ]

  return (
    <div
      className="re-radial-root"
      data-test="context-chips"
      style={{ left: cx, top: cy }}
    >
      {/* Transparent 44px hollow center ring so the picked face/edge stays unobstructed */}
      <div className="re-radial-center" aria-hidden="true" />

      {/* Compact info header floating cleanly above the ring */}
      {info && (
        <div className="re-radial-head">
          <ChipHeader
            ids={bodyIds}
            title={info.title}
            showDetails={showDetails}
            onToggleDetails={() => setShowDetails((v) => !v)}
            hasDetails={hasDetails}
          />
        </div>
      )}

      {/* Primary radial buttons */}
      {ringItems.map((c, idx) => {
        const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / Math.max(1, ringCount)
        const bx = Math.round(Math.cos(angle) * RADIAL_RADIUS_PX)
        const by = Math.round(Math.sin(angle) * RADIAL_RADIUS_PX)
        const isMore = c.key === '__more__'
        return (
          <button
            key={c.key}
            type="button"
            className={'re-radial-btn' + (isMore && showMore ? ' active' : '')}
            data-test={isMore ? 'chip-more' : `chip-${c.key}`}
            title={c.title}
            style={{ '--rx': `${bx}px`, '--ry': `${by}px` } as React.CSSProperties}
            onClick={() => {
              if (isMore) {
                c.run()
                return
              }
              useReverse.getState().setSelection(null)
              c.run()
            }}
          >
            {c.key === 'thread' ? (
              <ThreadIcon size={14} />
            ) : c.key === 'hide-body' ? (
              <KeyIcon name="eyeOff" size={14} />
            ) : isMore ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <circle cx="3" cy="8" r="1.4" />
                <circle cx="8" cy="8" r="1.4" />
                <circle cx="13" cy="8" r="1.4" />
              </svg>
            ) : (
              CHIP_ICON[c.key] && <KeyIcon name={CHIP_ICON[c.key]} size={14} />
            )}
            <span className="re-radial-label">{c.label}</span>
          </button>
        )
      })}

      {/* Secondary overflow tray when "More" is clicked */}
      {hasMore && showMore && (
        <div className="re-radial-more-tray" data-test="chip-more-tray">
          {overflow.map((c) => (
            <button
              key={c.key}
              type="button"
              className="re-radial-more-item"
              data-test={`chip-${c.key}`}
              title={c.title}
              onClick={() => {
                useReverse.getState().setSelection(null)
                c.run()
              }}
            >
              {c.key === 'thread' ? (
                <ThreadIcon size={13} />
              ) : c.key === 'hide-body' ? (
                <KeyIcon name="eyeOff" size={13} />
              ) : (
                CHIP_ICON[c.key] && <KeyIcon name={CHIP_ICON[c.key]} size={13} />
              )}
              <span>{c.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Expandable measurement details drawer */}
      {info && showDetails && (
        <div className="re-radial-details chipinfo" data-test="chip-info">
          {bodyIds.length > 0 && <BodyExtraActions ids={bodyIds} />}
          {info.rows.map((r) => (
            <div key={r.label} className="chipinfo-row">
              <span>{r.label}</span>
              <span className="chipinfo-value">{r.value}</span>
            </div>
          ))}
          {selection.kind !== 'bodyItems' && <div className="chipinfo-tip">{t('rev.chips.multiSelectTip')}</div>}
        </div>
      )}
    </div>
  )
}
