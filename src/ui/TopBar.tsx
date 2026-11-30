// SPDX-License-Identifier: AGPL-3.0-only
// Instrument chassis header: identity on the left, the workspace selector next
// to it, the project's name and the loaded part alongside. Models are opened from the
// workspace itself, not from here — a single "open" in a bar shared by two
// workspaces cannot say which model it means. What the bar does open is a
// project, which says for itself what it holds; a plain scan or image dropped
// on the same button goes where it would have gone from its workspace.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useStore } from '../state/store'
import { useFlat } from '../state/flatStore'
import { usePrefs } from '../state/prefsStore'
import { useDeviation } from '../state/deviationStore'
import { useShell, type Workspace } from '../state/shellStore'
import { plugins } from '../plugins/registry'
import { UndoRedo } from './UndoRedo'
import { AGENT_STATUS, useAgentLink } from '../commands/agentLink'
import { Icon, type IconName } from './icons'
import { IMAGE_ACCEPT, SCAN_ACCEPT, isImageFile, isModelFile, isTextureFile } from '../core/formats'
import { bundleFiles } from '../app/scanFiles'
import { PROJECT_ACCEPT, PROJECT_EXTENSION, projectStem } from '../core/project/manifest'
import { holdsProject, isProjectFile } from '../app/useProject'
import { APP_VERSION } from '../version'
import type { RecoveryStatus } from '../app/useRecovery'
import { MAINTAINER_SUPPORT_URL, REPO_GITHUB_URL } from './brandLinks'

const GITHUB_URL = REPO_GITHUB_URL

/** What the GitHub key links to: the whole app, or — with plugins in use,
 *  which are not published there — the app without them. */
const sourceTitle = () =>
  plugins().length > 0 ? 'ScanTool-TW 開源核心原始碼（GitHub / AGPL-3.0-only）' : 'ScanTool-TW 開源原始碼（GitHub / AGPL-3.0-only）'

const CORE_TABS: { id: Workspace; icon: IconName; label: string; title: string }[] = [
  { id: 'elements', icon: 'wsMeasure', label: '3D Measure', title: 'Fit spheres, cylinders and planes, and measure between them' },
  { id: 'deviation', icon: 'compare', label: 'Surface Deviation', title: 'Best-fit the scan to a nominal part and map the difference' },
  { id: 'thickness', icon: 'wsThickness', label: 'Wall Thickness', title: 'Map the wall thickness of the part itself — no reference needed' },
  { id: 'flat', icon: 'wsFlat', label: '2D Measure', title: 'Measure a flatbed scan the way a measuring microscope would' },
]

/** 依 order 組合工作區分頁：負值外掛分頁排在最左側（如網格工具），接著核心分頁，最後為非負值外掛分頁。
 *  新手模式下僅隱藏壁厚分析分頁，不刪除其程式與狀態。 */
const workspaceTabs = (noviceMode: boolean) => {
  const pluginTabs = plugins()
    .flatMap((p) => (p.workspace ? [p.workspace] : []))
    .sort((a, b) => a.order - b.order)
  const before = pluginTabs.filter((t) => t.order < 0)
  const after = pluginTabs.filter((t) => t.order >= 0)
  const core = noviceMode ? CORE_TABS.filter((t) => t.id !== 'thickness') : CORE_TABS
  return [...before, ...core, ...after]
}

/** 未命名專案時的預設網頁標題 */
const APP_TITLE = 'ScanTool-TW'

/** The project's name, typed in place — what Save Project saves it under,
 *  every export is named on and the browser tab reads. Unnamed, those go by
 *  the scan's name, or the image's. Enter or leaving the field takes what
 *  was typed; Escape puts it back. */
function ProjectName() {
  const name = useStore((s) => s.projectName)
  const fileName = useStore((s) => s.fileName)
  const imageName = useFlat((s) => s.imageName)
  /** The text while it is being typed, or null. */
  const [typed, setTyped] = useState<string | null>(null)
  const dropped = useRef(false)
  useEffect(() => {
    document.title = name ? `${name} — ScanTool-TW` : APP_TITLE
  }, [name])
  const shown = typed ?? name ?? ''
  const fallback = projectStem(null, fileName, imageName)
  const placeholder = 'Untitled project'
  return (
    <input
      className="projectname"
      data-test="project-name"
      aria-label="Project name"
      spellCheck={false}
      value={shown}
      placeholder={placeholder}
      size={Math.max(14, Math.min(32, (shown || placeholder).length + 1))}
      title={`The project's name — what Save Project saves it under and every export is named on.${name ? '' : ` Unnamed, they go by ${fallback === 'project' ? 'the scan or the image it holds' : `“${fallback}”`}.`}`}
      onFocus={() => setTyped(name ?? '')}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={() => {
        if (!dropped.current && typed !== null) useStore.getState().setProjectName(typed)
        dropped.current = false
        setTyped(null)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') {
          // The field takes the key: the name goes back, and nothing else
          // the key would close is closed.
          e.preventDefault()
          dropped.current = true
          e.currentTarget.blur()
        }
      }}
    />
  )
}

/** How many of its folds the bar takes — see the top bar in styles.css —
 *  when everything spelled out does not fit its row. */
const FOLDS = 5

/** What the fold depends on, read without asking the page for a layout: the
 *  words, how many things hold them, the class that sets the bar's mode, and
 *  which tab is open, since from the fourth fold on only that tab shows its
 *  word, so the row's width follows the tab with no change of text. The
 *  project's name sits in an input, whose words are not the bar's text: its
 *  size, which follows the name, stands in for them. */
function signature(el: HTMLElement) {
  const open = el.querySelector('.modeswitch .on')?.getAttribute('data-test')
  const name = el.querySelector<HTMLInputElement>('.projectname')?.size
  return el.textContent + '|' + el.childElementCount + '|' + el.className + '|' + open + '|' + name
}

/** Folds the bar just as far as its row needs, and marks the ends with keys
 *  scrolled out of sight ('start', 'end' or both) for the fade that says
 *  there is more that way. Measured rather than set by window width, since
 *  what the bar holds varies: the plugins' tabs, a part chip, the agent chip.
 *  It measures with nothing squeezed (see .top.measuring), so the words go
 *  before the part's name is cut to an ellipsis. Written to
 *  the bar directly, so a fit costs no render; it runs after every render of
 *  the bar — a chip coming or going changes the row and not the bar — and
 *  whenever the bar's own width changes. A render that left the bar's content
 *  as it was (a tab tap re-renders the bar for the highlight alone) is told
 *  apart without a layout read and skipped: each fit forces the page's layout
 *  several times over, which is most of what such a tap costs. The resize and
 *  font paths always fit, as then it is the width, not the content, that moved. */
function useFit(ref: RefObject<HTMLElement | null>) {
  const fit = useRef((_force?: boolean) => {})
  const last = useRef('')
  fit.current = (force) => {
    const el = ref.current
    if (!el) return
    if (!force && signature(el) === last.current) return
    el.classList.add('measuring')
    for (let fold = 0; ; fold++) {
      el.dataset.fold = Array.from({ length: fold }, (_, i) => i + 1).join(' ')
      if (fold === FOLDS || el.scrollWidth <= el.clientWidth) break
    }
    el.classList.remove('measuring')
    markEnds(el)
    // Taken after the fold and the measuring class are settled, so what is
    // remembered is what the next render will be compared with.
    last.current = signature(el)
  }
  useLayoutEffect(() => fit.current())
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onScroll = () => markEnds(el)
    el.addEventListener('scroll', onScroll, { passive: true })
    // The web fonts arriving widen every word.
    document.fonts?.ready.then(() => fit.current(true))
    if (typeof ResizeObserver === 'undefined') return () => el.removeEventListener('scroll', onScroll)
    const observer = new ResizeObserver(() => fit.current(true))
    observer.observe(el)
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', onScroll)
    }
  }, [ref])
}

function markEnds(el: HTMLElement) {
  const over = el.scrollWidth - el.clientWidth
  const ends = [el.scrollLeft > 1 && 'start', el.scrollLeft < over - 1 && 'end'].filter(Boolean).join(' ')
  if (ends) el.dataset.hidden = ends
  else delete el.dataset.hidden
}

export function TopBar({
  onNewProject,
  onSaveProject,
  onOpenProject,
  onOpenScan,
  onOpenImage,
  savable,
  recovery,
}: {
  onNewProject: () => void
  onSaveProject: () => void
  onOpenProject: (file: File) => void
  onOpenScan: (file: File) => void
  onOpenImage: (file: File) => void
  savable: boolean
  recovery: RecoveryStatus
}) {
  const fileName = useStore((s) => s.fileName)
  const triangleCount = useStore((s) => s.triangleCount)
  const vertexCount = useStore((s) => s.vertexCount)
  const busy = useStore((s) => s.busy)
  const openImprint = useStore((s) => s.openImprint)
  const workspace = useShell((s) => s.workspace)
  const setWorkspace = useShell((s) => s.setWorkspace)
  const picking = useDeviation((s) => s.picking)
  const openSettings = usePrefs((s) => s.openSettings)
  const dark = usePrefs((s) => s.dark)
  const setUiTheme = usePrefs((s) => s.setUiTheme)
  const agentLink = usePrefs((s) => s.agentLink)
  const noviceMode = usePrefs((s) => s.noviceMode)
  const setNoviceMode = usePrefs((s) => s.setNoviceMode)
  const agent = useAgentLink()
  const openRef = useRef<HTMLInputElement>(null)
  const barRef = useRef<HTMLElement>(null)
  useFit(barRef)

  const onLoad = (file: File | undefined) => {
    if (file) {
      if (isProjectFile(file.name)) onOpenProject(file)
      else if (isImageFile(file.name)) {
        onOpenImage(file)
      } else if (isModelFile(file.name)) onOpenScan(file)
      else
        // A project saved under a name the browser made up opens by what it
        // holds.
        void holdsProject(file).then((project) =>
          project
            ? onOpenProject(file)
            : useStore
                .getState()
                .setError(
                  isTextureFile(file.name)
                    ? `${file.name} is part of a textured scan — open it together with its OBJ (select the OBJ, the .mtl and the image at once).`
                    : `Unsupported file type — use a .${PROJECT_EXTENSION} project, STL, PLY, OBJ, 3MF, GLB, STEP, PNG or JPEG.`,
                ),
        )
    }
    // Allow re-picking the same file.
    if (openRef.current) openRef.current.value = ''
  }

  const handlePrimaryCta = () => {
    if (fileName) {
      if (noviceMode) {
        window.dispatchEvent(new CustomEvent('scantool:wizard-jump', { detail: 4 }))
      } else {
        onSaveProject()
      }
      return
    }
    openImprint(true)
  }

  return (
    <header className="top" ref={barRef}>
      {/* 左側：品牌名稱、專案檔名、復原／重做 */}
      <div className="brand" title={`ScanTool-TW v${APP_VERSION}`}>
        <b>ScanTool-TW</b>
        <span>
          <i className="ver" data-test="app-version">
            v{APP_VERSION}
          </i>
        </span>
      </div>
      <ProjectName />
      <UndoRedo />
      {fileName && (
        <div className="partchip file-info" title={fileName}>
          <b>{fileName}</b>
          <span>
            {triangleCount.toLocaleString('en-US')} triangles ·{' '}
            {vertexCount.toLocaleString('en-US')} vertices
          </span>
        </div>
      )}
      <div className="grow" />
      {/* 中間：精簡雙階段模式文字切換（前處理精靈 / 進階後處理）與進階工作區分頁 */}
      <div className="top-center">
        <div className="stage-switch" role="group" aria-label="作業模式切換" data-test="stage-mode-switch">
          <button
            type="button"
            className={noviceMode ? 'on' : undefined}
            aria-pressed={noviceMode}
            data-test="stage-mode-wizard"
            disabled={picking}
            title="四步驟快速完成降面、擺正、多層剖面與貼合曲面匯出"
            onClick={() => {
              setNoviceMode(true)
              if (workspace !== 'elements') setWorkspace('elements')
            }}
          >
            前處理精靈
          </button>
          <button
            type="button"
            className={!noviceMode ? 'on' : undefined}
            aria-pressed={!noviceMode}
            data-test="stage-mode-advanced"
            disabled={picking}
            title="切換至完整網格修復、3D 量測與偏差檢測工具"
            onClick={() => setNoviceMode(false)}
          >
            進階後處理
          </button>
        </div>
        {!noviceMode && (
          <div className="modeswitch" role="tablist">
            {workspaceTabs(false).map((w) => (
              <button
                key={w.id}
                role="tab"
                data-test={`workspace-${w.id}`}
                aria-selected={workspace === w.id}
                className={workspace === w.id ? 'on' : undefined}
                title={`${w.label}\n${w.title}`}
                aria-label={w.label}
                disabled={picking}
                onClick={() => setWorkspace(w.id)}
              >
                <Icon name={w.icon} size={15} />
                <span className="wtxt">{w.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="grow" />
      {/* 右側：代理狀態、專案操作、淺色／深色切換、設定與 Shapr3D 風格主 CTA 按鈕 */}
      {agentLink && (
        <button
          className={`agentchip ${agent.status}`}
          data-test="agent-chip"
          title={`${AGENT_STATUS[agent.status]}${agent.detail ? ` — ${agent.detail}` : ''}. Settings → Agents.`}
          onClick={() => openSettings(true)}
        >
          <span className="agentlamp" />
          <span className="btxt">
            Agent: {agent.status === 'connected' ? 'connected' : agent.status === 'refused' ? 'turned away' : 'listening'}
          </span>
        </button>
      )}
      <span
        className="project-save-status"
        data-test="project-save-status"
        title={`${recovery.status || 'Checkpoints are stored only in this browser.'} Checkpoints and project files include completed work; finish active drawings before leaving. Save Project downloads a portable copy.`}
      >
        {recovery.dirty ? 'Unsaved changes' : 'No unsaved changes'}
        {recovery.status && <small role="status">{recovery.status}</small>}
      </span>
      <input
        ref={openRef}
        type="file"
        accept={`${PROJECT_ACCEPT},${SCAN_ACCEPT},${IMAGE_ACCEPT}`}
        multiple
        hidden
        data-test="project-input"
        onChange={(e) => onLoad(bundleFiles(Array.from(e.target.files ?? [])) ?? undefined)}
      />
      <button
        className="ghost withicon"
        data-test="new-project"
        onClick={onNewProject}
        disabled={busy}
        title="Start a new project: the scan, the reference and the image closed, every measurement and every workspace's work let go, the name taken off — after asking, when there are changes not saved"
      >
        <Icon name="newProject" size={15} />
        <span className="btxt">New<span className="ptxt"> Project</span></span>
      </button>
      <button
        className="ghost withicon"
        data-test="save-project"
        onClick={onSaveProject}
        disabled={busy || !savable}
        title={`Save the scan, the reference, the image and every measurement as one .${PROJECT_EXTENSION} file`}
      >
        <Icon name="save" size={15} />
        <span className="btxt">Save<span className="ptxt"> Project</span></span>
      </button>
      <button
        className="ghost withicon"
        data-test="load-project"
        onClick={() => openRef.current?.click()}
        disabled={busy}
        title={`Open a .${PROJECT_EXTENSION} project — or a plain scan or image to start fresh`}
      >
        <Icon name="load" size={15} />
        <span className="btxt">Load<span className="ptxt"> Project</span></span>
      </button>
      <button
        type="button"
        className="ghost withicon theme-toggle"
        data-test="theme-toggle"
        onClick={() => setUiTheme(dark ? 'light' : 'dark')}
        title={dark ? '目前為深色模式，點擊切換至淺色模式' : '目前為淺色模式，點擊切換至深色模式'}
        aria-label={dark ? '切換至淺色模式' : '切換至深色模式'}
      >
        {dark ? (
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M13.2 10.4A5.5 5.5 0 0 1 5.6 2.8a5.5 5.5 0 1 0 7.6 7.6Z" />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <circle cx="8" cy="8" r="3" />
            <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
          </svg>
        )}
        <span className="btxt">{dark ? '深色' : '淺色'}</span>
      </button>
      <button
        className="ghost withicon"
        data-test="open-settings"
        onClick={() => openSettings(true)}
        title="Interface theme, colour mode, mouse controls, line widths and guided hints"
      >
        <Icon name="settings" size={15} />
        <span className="btxt">Settings</span>
      </button>
      <a
        className="support-btn"
        href={MAINTAINER_SUPPORT_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-test="support-link"
        title="隨喜請老爸喝杯咖啡，支持持續開發更多製造業實用小工具"
        aria-label="贊助開發"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 5.5h8.5v4.25a3.25 3.25 0 0 1-3.25 3.25h-2A3.25 3.25 0 0 1 2.5 9.75V5.5Z" />
          <path d="M11 6.5h1.5a1.75 1.75 0 0 1 0 3.5H11" />
          <path d="M4.5 2.5v1.2M7 2.5v1.2M9.5 2.5v1.2" />
        </svg>
        <span className="btxt">贊助開發</span>
      </a>
      <a
        className="iconbtn"
        href={GITHUB_URL}
        target="_blank"
        rel="noopener noreferrer"
        title={sourceTitle()}
        aria-label={sourceTitle()}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
        </svg>
      </a>
      <button
        type="button"
        className="shapr-cta-btn"
        data-test="topbar-cta"
        disabled={busy}
        onClick={handlePrimaryCta}
        title={fileName ? (noviceMode ? '前往步驟 4 打包匯出（STL / DXF / IGES）' : '儲存專案檔') : '關於 ScanTool-TW 與開源授權'}
      >
        {fileName ? '匯出' : '關於'}
      </button>
    </header>
  )
}
