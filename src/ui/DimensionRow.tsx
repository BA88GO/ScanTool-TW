// SPDX-License-Identifier: AGPL-3.0-only
// One finished dimension, read the way the preview above it is: a DRO window
// with the name and kind over it, the elements it runs between beside the
// row keys, and a note or a warning under it. Shared by the 3D and 2D
// dimension lists, and by the tolerances.

import { useState } from 'react'
import {
  verdictLines,
  type DimensionUnit,
  type Limit,
  type Verdict,
} from '../core/dimensions'
import type { DisplayUnits } from '../core/units'
import { ValueWindow, type ReadValue } from './DroValue'
import { RowTools } from './RowTools'
import { copyText, useContextMenu } from './ContextMenu'
import {
  formatCompactTolerance,
  formatDimensionNoteZh,
  localizeMeasureName,
} from './measureZhTw'
import { useT } from '../i18n'

const QUICK_TOL_PRESETS: ReadonlyArray<{ value: number; label: string; tipKey: string }> = [
  { value: 0.05, label: '±0.05', tipKey: 'ui.dimRow.presetCnc' },
  { value: 0.1, label: '±0.10', tipKey: 'ui.dimRow.presetScan' },
  { value: 0.2, label: '±0.20', tipKey: 'ui.dimRow.presetPrint' },
]

export function WarningNote({ text }: { text: string }) {
  useT()
  return <p className="warnnote">{formatDimensionNoteZh(text)}</p>
}

/** How a reading stands to the limit typed for it: compact single-line
 *  summary when limit info is available, or localized verdict lines. */
export function VerdictNote({
  verdict,
  limit,
  dimUnit = 'mm',
  displayUnits = 'mm',
}: {
  verdict: Verdict
  limit?: Limit
  dimUnit?: DimensionUnit
  displayUnits?: DisplayUnits
}) {
  useT()
  if (limit) {
    const compact = formatCompactTolerance(verdict, limit, dimUnit, displayUnits)
    return (
      <div className="dro-note verdict-compact" data-test="verdict">
        {compact.cardLine}
      </div>
    )
  }
  const lines = verdictLines(verdict)
  const alarm = verdict.pass ? undefined : lines[lines.length - 1]
  const note = lines.length > 1 || verdict.pass ? lines[0] : undefined
  return (
    <>
      {note && (
        <div className="dro-note verdict" data-test="verdict">
          {formatDimensionNoteZh(note)}
        </div>
      )}
      {alarm && (
        <p className="warnnote fail" data-test="fail">
          {formatDimensionNoteZh(alarm)}
        </p>
      )}
    </>
  )
}

export function DimensionRow({
  name,
  visible,
  title,
  value,
  verdict,
  limit,
  dimUnit = 'mm',
  displayUnits = 'mm',
  rawValue,
  onQuickLimit,
  testPrefix = 'dimension',
  editorOpen,
  onEdit,
  onToggleVisible,
  onDelete,
}: {
  name: string
  visible: boolean
  /** The referenced element names, joined — what the dimension runs between. */
  title: string
  value: ReadValue
  /** Present when a limit was typed and there is a value to hold to it. */
  verdict?: Verdict
  limit?: Limit
  dimUnit?: DimensionUnit
  displayUnits?: DisplayUnits
  rawValue?: number
  /** Direct inline tolerance update without opening the full edit form. */
  onQuickLimit?: (limit: Limit | undefined) => void
  /** The data-test stem of the row and its value: "dimension" or "tolerance". */
  testPrefix?: string
  /** True while anything is being assembled — the edit key stands down, since
   *  re-opening would throw away what is already in the box. */
  editorOpen: boolean
  onEdit: () => void
  onToggleVisible: () => void
  onDelete: () => void
}) {
  const { t } = useT()
  const [quickOpen, setQuickOpen] = useState(false)
  const [nomText, setNomText] = useState('')

  const isDeg = dimUnit === '°'
  const scale = isDeg ? 1 : displayUnits === 'in' ? 1 / 25.4 : 1
  const unitWord = isDeg ? '°' : displayUnits

  const suggestNominal = (): number => {
    if (limit?.kind === 'band') return limit.nominal * scale
    if (rawValue !== undefined && Number.isFinite(rawValue)) {
      const valInDisplay = rawValue * scale
      return Math.round(valInDisplay * 2) / 2
    }
    return 0
  }

  const toggleQuick = () => {
    if (!quickOpen) {
      const sug = suggestNominal()
      setNomText(Number.isFinite(sug) ? sug.toFixed(1) : '')
    }
    setQuickOpen((o) => !o)
  }

  const parseNomMm = (): number | undefined => {
    const parsed = Number(nomText.trim())
    if (!Number.isFinite(parsed)) return undefined
    return parsed / scale
  }

  const applyPreset = (tolValue: number) => {
    if (!onQuickLimit) return
    const nomMm = parseNomMm() ?? suggestNominal() / scale
    if (!Number.isFinite(nomMm)) return
    setNomText((nomMm * scale).toFixed(1))
    const tolMm = tolValue / scale
    onQuickLimit({ kind: 'band', nominal: nomMm, plus: tolMm, minus: tolMm })
  }

  const commitNominalInput = () => {
    if (!onQuickLimit) return
    const nomMm = parseNomMm()
    if (nomMm === undefined) return
    if (limit?.kind === 'band') {
      if (Math.abs(limit.nominal - nomMm) > 1e-9) {
        onQuickLimit({ ...limit, nominal: nomMm })
      }
    } else {
      const defaultTolMm = 0.1 / scale
      onQuickLimit({ kind: 'band', nominal: nomMm, plus: defaultTolMm, minus: defaultTolMm })
    }
  }

  const compact = verdict ? formatCompactTolerance(verdict, limit, dimUnit, displayUnits) : undefined
  const activeTol =
    limit?.kind === 'band' && Math.abs(limit.plus - limit.minus) < 1e-6
      ? limit.plus * scale
      : undefined

  const ctx = useContextMenu(name, () => [
    { label: 'Copy reading', disabled: !value.value || Boolean(value.invalid), onSelect: () => copyText(value.value ?? '') },
    { label: 'Edit', disabled: editorOpen, onSelect: onEdit },
    { label: visible ? 'Hide in viewport' : 'Show in viewport', onSelect: onToggleVisible },
    { label: 'Delete', danger: true, rule: true, onSelect: onDelete },
  ])
  return (
    <>
    <div className={'dro hero dim' + (visible ? '' : ' ghost')} data-test={`${testPrefix}-row`} onContextMenu={ctx.onContextMenu}>
      <div className="dro-label">
        <span>
          {localizeMeasureName(name)} · {localizeMeasureName(value.label)}
        </span>
        <span className="dro-tools">
          <span className="dro-title">{localizeMeasureName(title)}</span>
          {onQuickLimit && !value.invalid && (
            <button
              type="button"
              className={
                'tol-quick-btn' +
                (quickOpen ? ' is-open' : '') +
                (limit ? ' has-limit' : '')
              }
              data-test="quick-tol-toggle"
              title={t('ui.dimRow.quickTolTitle')}
              onClick={toggleQuick}
            >
              {t('ui.dimRow.quickTolBtn')}
            </button>
          )}
          <RowTools
            name={name}
            visible={visible}
            editTestId={`edit-${testPrefix}`}
            editDisabled={editorOpen}
            editTitle={
              editorOpen
                ? 'Finish what is open first'
                : `Edit ${name} — change its type or what it measures between`
            }
            onEdit={onEdit}
            onToggleVisible={onToggleVisible}
            onDelete={onDelete}
          />
        </span>
      </div>
      <ValueWindow
        value={value}
        testId={`${testPrefix}-value`}
        over={verdict ? !verdict.pass : false}
        badge={compact?.badge}
      />
      {verdict && (
        <VerdictNote
          verdict={verdict}
          limit={limit}
          dimUnit={dimUnit}
          displayUnits={displayUnits}
        />
      )}
      {value.detail && !value.invalid && <div className="dro-note">{formatDimensionNoteZh(value.detail)}</div>}
      {(value.warning ?? value.invalid) && (
        <WarningNote text={(value.warning ?? value.invalid)!} />
      )}
      {quickOpen && onQuickLimit && (
        <div className="tol-quick-bar" data-test="quick-tol-bar">
          <div className="tol-quick-row">
            <label className="tol-quick-nom">
              <span>{t('ui.dimRow.quickNominal')}</span>
              <input
                type="number"
                step="0.1"
                value={nomText}
                data-test="quick-tol-nominal"
                onChange={(e) => setNomText(e.target.value)}
                onBlur={commitNominalInput}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitNominalInput()
                    ;(e.target as HTMLInputElement).blur()
                  }
                }}
              />
              <i>{unitWord}</i>
            </label>
            <div className="tol-quick-presets">
              {QUICK_TOL_PRESETS.map((p) => {
                const isActive = activeTol !== undefined && Math.abs(activeTol - p.value) < 1e-4
                return (
                  <button
                    key={p.value}
                    type="button"
                    className={'tol-preset-btn' + (isActive ? ' is-active' : '')}
                    title={t(p.tipKey)}
                    data-test={`quick-tol-preset-${p.value}`}
                    onClick={() => applyPreset(p.value)}
                  >
                    {p.label}
                  </button>
                )
              })}
            </div>
            {limit && (
              <button
                type="button"
                className="tol-clear-btn"
                data-test="quick-tol-clear"
                onClick={() => onQuickLimit(undefined)}
              >
                {t('ui.dimRow.clearTol')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
    {ctx.menu}
    </>
  )
}
