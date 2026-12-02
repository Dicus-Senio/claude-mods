/**
 * In Flight: what this session is working on, and roughly how long is left.
 *
 *   - `report` tool: a session sends its whole work tree (sections, items,
 *     status, estimates in minutes, notes). It replaces the last one.
 *   - Automatic facts beside it: the app checklist (update_plan / wrap_up
 *     calls), running agents ($.agent.list), last activity.
 *   - The pane opens at session start (setting "Open at start", default on;
 *     turn it off to open it only on demand). /claude-inflight opens it any
 *     time; /claude-inflight text prints this session's tree, /claude-inflight
 *     all prints every session on this machine.
 *   - The pane polls this session's file every 60 s and redraws only when it
 *     changed, or every 5 min so "N min ago" stays true (no redraws without a
 *     reason: on desktop a needless redraw flickers other panes' charts).
 *   - Freshness: once a main-loop work stretch has gone 15 min past the last
 *     tree (or 15 min with no tree), one line rides on the next tool result's
 *     `context` asking for a fresh report. At most once per 15 min, never on a
 *     subagent's calls. The pane says "tree is behind" in the same case.
 *   - A working session's now-line (and its "now" item) shimmers green, drawn
 *     by the live.tsx Client so the animation never redraws here.
 *   - `report` is refused from agents: an agent's slice would replace the main
 *     session's whole tree.
 *   - A toast when ANY session adds a Waiting-on-you item, shown in whichever
 *     session is on screen. The first look after a load only seeds, so a reload
 *     never replays old items.
 *   - The 60 s check is (re)started from any hook or /claude-inflight, since a
 *     reload stops timers and session.start doesn't re-fire for unchanged modules.
 *   - Calibration: an estimated item is timed from the first report showing it
 *     running to the first showing it done. The pane shows "estimates vs actual:
 *     1.4x long here (N) · 1.2x across all sessions (N)", scales time left by the
 *     all-session ratio once there are 5+ timed items, and each report result
 *     tells Claude its track record. Timing is by item text, so the report tool
 *     asks for stable text with progress in the note; clocks for items gone from
 *     the tree are cleared.
 *   - No Later sections: parked work belongs on a to-do list (the Task List
 *     mod's add tool, if installed). A later section that still arrives is
 *     dropped with that note, and older trees' Later sections are never shown.
 *   - Saves are safe against overlap: several hooks can save the same session
 *     file at once, so saves go one at a time through a module queue
 *     (`saveQueue`); every read goes through `parseSession`, which strips NULs
 *     and answers undefined instead of throwing; a file that still won't parse
 *     is started fresh (keeping the session's identity), so a bad file costs one
 *     tree, never the session. ($.fs has no rename, so write-then-swap isn't
 *     possible.)
 *
 * WHY ONE FILE PER SESSION (not $.store): $.store is one JSON file shared by
 * every session of the mod, so two sessions writing at once could overwrite
 * each other. Each session writes only its own file, outside every mod folder
 * (a write inside a watched mod folder could trigger a plugin reload).
 * WHY usage.startedAt: $.session.id() changes on every app restart;
 * usage.startedAt is stable for the life of a conversation.
 *
 * Engine facts this relies on: tool.call sees mcp__ccd_turn__update_plan with
 * its full input; agents launch in the background, so the Agent tool call
 * returns at launch, and their real state comes from $.agent.list().
 *
 * Engine rules kept: helpers that take $ are top level; on(...) and
 * $.noun.method(...) are spelled literally; every file write is wrapped so a
 * failure never blocks the tool call, spawn or turn it rides on.
 */
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type { LiveProps } from './live'

const PANE = 'claude-inflight'
// A tool's full name is mcp__<plugin name>__<tool name>.
const REPORT_TOOL = 'mcp__claude-inflight__report'
// The Task List mod's add tool, where parked work goes (named in text only).
const TASKS_ADD_TOOL = 'mcp__claude-tasks__add'
const PLAN_TOOL = 'mcp__ccd_turn__update_plan'
const WRAP_TOOL = 'mcp__ccd_turn__wrap_up'
const ACTIVITY_MS = 60_000 // at most one plain-activity write a minute
const IDLE_HIDE_MS = 3 * 24 * 3600_000 // idle 3+ days: listed only with `all`

type Status = 'done' | 'running' | 'todo' | 'blocked'
type Kind = 'progress' | 'waiting_you' | 'waiting_others' | 'later'
type Item = { text: string; status: Status; estMin?: number; estMax?: number; note?: string; children?: Item[] }
type Section = { name: string; kind: Kind; items: Item[] }
type Tree = { title?: string; sections: Section[] }
type PlanStep = { content: string; status: string }
type AgentRow = { id: string; description: string; type: string; status: string }
type SessionFile = {
  v: 1
  cwd: string
  folder: string
  startedAt: number
  lastActive: number
  reportedAt?: number
  tree?: Tree
  plan?: PlanStep[]
  planAt?: number
  agents?: AgentRow[]
  agentsAt?: number
  // is it working right now? (main-loop turn start/end, last tool call)
  turnStartedAt?: number
  turnEndedAt?: number
  toolAt?: number
  lastTool?: string
  // estimated items seen running (key -> first-running time and
  // estimate midpoint), and finished samples (estimate vs actual, minutes).
  track?: Record<string, { at: number; est: number }>
  samples?: Sample[]
}
type Sample = { text: string; est: number; actual: number; at: number }

const STATUSES: readonly Status[] = ['done', 'running', 'todo', 'blocked']
const KINDS: readonly Kind[] = ['progress', 'waiting_you', 'waiting_others', 'later']
const LIVE_AGENT = ['pending', 'running', 'waiting']

// Hover-card colours (a dark panel with light text); literals, never '' (an
// empty colour voids the whole tree).
const CARD_BG = '#1a2148'
const CARD_FG = '#eef2fa'
// Shimmer: one green = working right now (base → band centre), the same green
// the Files mod uses, so both panes read alike.
const WORKING_GREEN = ['#22c55e', '#4ade80', '#86efac', '#dcfce7']
const POLL_MS = 60_000
const AGO_REFRESH_MS = 300_000
const STALE_MS = 15 * 60_000 // a tree is stale 15 min into unreported work
const STRETCH_GAP_MS = 10 * 60_000 // a 10-min quiet gap ends a work stretch
const STALE_CHECK_MS = 60_000 // read our own file for the reminder at most once a minute
const STUCK_MS = 30 * 60_000 // a turn quiet this long is shown as possibly stuck

const tick = atom({ plugin: 'claude-inflight', key: 'tick' } as const, 0)
const collapsed = atom({ plugin: 'claude-inflight', key: 'collapsed' } as const, {} as Record<string, boolean>)
const showOld = atom({ plugin: 'claude-inflight', key: 'showOld' } as const, false)

// Module variables: they reset on a reload, which only costs one extra write
// or one extra redraw.
let lastActivityWrite = 0
let lastSig = ''
// This session's main-loop work stretch and its last reminder.
let stretchStart = 0
let lastToolAt = 0
let lastStaleCheck = 0
let lastReminderAt = 0
// Waiting-on-YOU items already seen (`<startedAt>|<text>`), and the
// signature of every session file. Undefined until the first look, which only
// seeds (a reload or restart must never replay old items as pop-ups).
let seenWaiting: Set<string> | undefined
let lastAllSig = ''
let polling = false // the 60 s check is running in this module load
// The "Open at start" setting (plugin.json userConfig `openOnStart`, default on):
// read in register() from the options the app passes in on every load.
let openOnStart = true

/* ---------- pure helpers ---------- */

const folderOf = (cwd: string): string => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined

function cleanItem(v: unknown, depth: number): Item | undefined {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  const text = str(o.text, 200)
  if (!text) return undefined
  const status = STATUSES.includes(o.status as Status) ? (o.status as Status) : 'todo'
  const item: Item = { text, status }
  const lo = num(o.estMin)
  const hi = num(o.estMax)
  if (lo !== undefined || hi !== undefined) {
    const a = lo ?? hi ?? 0
    const b = hi ?? lo ?? 0
    item.estMin = Math.min(a, b)
    item.estMax = Math.max(a, b)
  }
  const note = str(o.note, 300)
  if (note) item.note = note
  if (depth === 0 && Array.isArray(o.children)) {
    const kids = o.children.slice(0, 30).map(c => cleanItem(c, 1)).filter((c): c is Item => !!c)
    if (kids.length) item.children = kids
  }
  return item
}

/** what a report with a Later section is told (Task List is the one master list). */
const LATER_NOTE =
  "In Flight shows live work only: Later/parked items were left out. Put each one on the user's to-do list " +
  `(the Task List's ${TASKS_ADD_TOOL}, if installed; one short line per item), the one master list of everything to do.`

/** A clean tree, or the reason the input was refused. */
function cleanTree(input: Record<string, unknown>): Tree | string {
  if (!Array.isArray(input.sections) || input.sections.length === 0) {
    return 'In Flight needs `sections`: a list of { name, kind, items }.'
  }
  const sections: Section[] = []
  let laterCount = 0
  for (const raw of input.sections.slice(0, 12)) {
    if (!raw || typeof raw !== 'object') continue
    const o = raw as Record<string, unknown>
    const name = str(o.name, 120)
    if (!name) continue
    // No Later sections in In Flight: parked work belongs on a to-do list.
    // Parked work belongs on the Task List; a 'later' section is dropped, not stored.
    if (o.kind === 'later') {
      laterCount++
      continue
    }
    const kind = KINDS.includes(o.kind as Kind) ? (o.kind as Kind) : 'progress'
    const items = Array.isArray(o.items)
      ? o.items.slice(0, 40).map(i => cleanItem(i, 0)).filter((i): i is Item => !!i)
      : []
    sections.push({ name, kind, items })
  }
  if (sections.length === 0 && laterCount) return LATER_NOTE
  if (sections.length === 0) return 'In Flight found no usable section: each needs a `name`.'
  const tree: Tree = { sections }
  const title = str(input.title, 120)
  if (title) tree.title = title
  return tree
}

/** Summed estimates of unfinished work in the progress sections. */
function openEstimate(tree: Tree): { min: number; max: number; unestimated: number } {
  let min = 0
  let max = 0
  let unestimated = 0
  const add = (it: Item) => {
    if (it.status === 'done') return
    if (it.estMin === undefined) {
      unestimated++
      return
    }
    min += it.estMin
    max += it.estMax ?? it.estMin
  }
  for (const s of tree.sections) {
    if (s.kind !== 'progress') continue
    for (const it of s.items) {
      // An item's own estimate covers its children; only an item with none is
      // counted through its children's estimates.
      const kids = it.children ?? []
      if (it.estMin === undefined && kids.some(k => k.estMin !== undefined)) kids.forEach(add)
      else add(it)
    }
  }
  return { min, max, unestimated }
}

function applyPlan(prev: PlanStep[] | undefined, a: Record<string, unknown>): PlanStep[] | undefined {
  if (Array.isArray(a.items)) {
    return a.items
      .map(i => {
        const o = (i ?? {}) as Record<string, unknown>
        return { content: str(o.content, 200), status: str(o.status, 20) || 'pending' }
      })
      .filter(s => s.content)
  }
  if (!prev) return prev
  const steps = prev.map(s => ({ ...s }))
  if (Array.isArray(a.done)) {
    for (const n of a.done) {
      const s = steps[Number(n) - 1]
      if (s) s.status = 'completed'
    }
  }
  if (typeof a.start === 'number') {
    const s = steps[a.start - 1]
    if (s) s.status = 'in_progress'
  }
  if (a.advance === true) {
    const i = steps.findIndex(s => s.status === 'in_progress')
    const cur = steps[i]
    if (cur) cur.status = 'completed'
    const nextStep = steps.find((s, k) => k > i && s.status === 'pending')
    if (nextStep) nextStep.status = 'in_progress'
  }
  return steps
}

const fmtMin = (m: number): string => {
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  const r = m % 60
  return r ? `${h}h ${r}m` : `${h}h`
}

const fmtRange = (min: number, max: number): string => {
  if (min === max) return `~${fmtMin(min)}`
  if (max < 60) return `~${min}–${max} min`
  return `~${fmtMin(min)}–${fmtMin(max)}`
}

const fmtAgo = (ms: number): string => {
  const m = Math.floor(ms / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.floor(h / 24)} d ago`
}

const GLYPH: Record<Status, string> = { done: '✓', running: '⏳', todo: '☐', blocked: '⚠' }
const PLAN_GLYPH: Record<string, string> = { completed: '✓', in_progress: '⏳', pending: '☐' }

function itemLine(it: Item, pad: string): string {
  const est = it.status !== 'done' && it.estMin !== undefined ? `  (${fmtRange(it.estMin, it.estMax ?? it.estMin)})` : ''
  const note = it.note ? ` - ${it.note}` : ''
  return `${pad}${GLYPH[it.status]} ${it.text}${est}${note}`
}

const MAX_SAMPLES = 50 // per session file
const MAX_TRACK = 100 // estimated items being timed at once
const CALIB_SHOW_N = 3 // samples before a ratio is shown
const CALIB_ADJUST_N = 5 // samples (all sessions) before time left is adjusted

/**
 * Time the estimated items in a new tree. An item with an estimate is
 * clocked from the first report that shows it running (its estimate's midpoint
 * then is what it promised) to the first report that shows it done. Report
 * times bound both ends, so an actual can run long by up to one report gap.
 * Mutates f.track and f.samples.
 */
function calibrate(f: SessionFile, tree: Tree, at: number): void {
  const track = { ...(f.track ?? {}) }
  const samples = [...(f.samples ?? [])]
  const present = new Set<string>()
  const visit = (sec: string, it: Item, parent: string) => {
    const key = `${sec}|${parent}|${it.text}`
    present.add(key)
    const t = track[key]
    if (it.status === 'running' && it.estMin !== undefined && !t) {
      track[key] = { at, est: (it.estMin + (it.estMax ?? it.estMin)) / 2 }
    } else if (it.status === 'done' && t) {
      samples.push({ text: it.text.slice(0, 80), est: Math.max(1, t.est), actual: Math.max(1, Math.round((at - t.at) / 60000)), at })
      delete track[key]
    }
  }
  for (const s of tree.sections) {
    if (s.kind !== 'progress') continue
    for (const it of s.items) {
      visit(s.name, it, '')
      for (const c of it.children ?? []) visit(s.name, c, it.text)
    }
  }
  // a report carries the whole tree, so a clock whose item is no longer
  // in it (renamed or removed) can never finish: clear it instead of piling up.
  for (const k of Object.keys(track)) if (!present.has(k)) delete track[k]
  const keys = Object.keys(track)
  const keep = keys.length > MAX_TRACK ? keys.sort((a, b) => (track[a]?.at ?? 0) - (track[b]?.at ?? 0)).slice(-MAX_TRACK) : keys
  f.track = Object.fromEntries(keep.map(k => [k, track[k] as { at: number; est: number }]))
  f.samples = samples.slice(-MAX_SAMPLES)
}

/** Actual over estimated minutes, weighted by size; undefined with no samples. */
function ratioOf(samples: Sample[]): { ratio: number; n: number } | undefined {
  const est = samples.reduce((s, x) => s + x.est, 0)
  const act = samples.reduce((s, x) => s + x.actual, 0)
  return samples.length && est > 0 ? { ratio: act / est, n: samples.length } : undefined
}

const ratioWord = (r: number): string => (r >= 1.1 ? 'long' : r <= 0.9 ? 'short' : 'about right')

/** "estimates vs actual: 1.4× long here (5 items) · 1.2× long across all sessions (31)", or ''. */
function calibLine(own: SessionFile | undefined, all: SessionFile[]): string {
  const here = ratioOf(own?.samples ?? [])
  const every = ratioOf(all.flatMap(f => f.samples ?? []))
  const parts: string[] = []
  if (here && here.n >= CALIB_SHOW_N) parts.push(`${here.ratio.toFixed(1)}× ${ratioWord(here.ratio)} here (${here.n} items)`)
  if (every && every.n >= CALIB_SHOW_N) parts.push(`${every.ratio.toFixed(1)}× ${ratioWord(every.ratio)} across all sessions (${every.n})`)
  return parts.length ? `estimates vs actual: ${parts.join(' · ')}` : ''
}

/** Time left scaled by the all-session ratio, once there's enough to trust it; else ''. */
function adjustedLeft(min: number, max: number, all: SessionFile[]): string {
  const every = ratioOf(all.flatMap(f => f.samples ?? []))
  if (!every || every.n < CALIB_ADJUST_N || Math.abs(every.ratio - 1) < 0.1) return ''
  return ` · at ${every.ratio.toFixed(1)}×: ${fmtRange(Math.round(min * every.ratio), Math.round(max * every.ratio))}`
}

/** A short, one-line label for a tool call: "Edit register.tsx", "Bash: npm test". */
function toolLabel(e: Record<string, unknown>, isAgent: boolean): string {
  const tool = String(e.tool ?? '')
  const name = tool.startsWith('mcp__') ? tool.split('__').pop() ?? tool : tool
  const path = str(e.file_path, 400) || str(e.notebook_path, 400) || str(e.path, 400)
  const file = path ? path.split(/[\\/]/).filter(Boolean).pop() ?? '' : ''
  const what = file ? ` ${file}` : ((d: string) => (d ? `: ${d}` : ''))(str(e.description, 60) || str(e.command, 60) || str(e.pattern, 40))
  const label = `${isAgent ? 'agent ' : ''}${name}${what}`
  return label.replace(/\s+/g, ' ').slice(0, 80)
}

/** Is the session working right now, or has its turn ended? '' for files written before this was tracked. */
function nowLine(f: SessionFile, now: number): { text: string; isWorking: boolean } {
  const started = f.turnStartedAt ?? 0
  const ended = f.turnEndedAt ?? 0
  const last = f.lastTool && f.toolAt ? ` · last: ${f.lastTool} (${fmtAgo(now - f.toolAt)})` : ''
  if (started > ended) {
    const quiet = now - Math.max(started, f.toolAt ?? 0)
    if (quiet > STUCK_MS) {
      return { text: `? no activity for ${fmtMin(Math.round(quiet / 60000))} - may be stuck, or the app closed mid-turn`, isWorking: false }
    }
    return { text: `● working · turn running ${fmtMin(Math.max(0, Math.round((now - started) / 60000)))}${last}`, isWorking: true }
  }
  if (ended) {
    const live = (f.agents ?? []).filter(a => LIVE_AGENT.includes(a.status)).length
    const bg = live ? `, ${live} agent${live === 1 ? '' : 's'} still running` : ''
    return { text: `⏸ turn finished ${fmtAgo(now - ended)} - waiting for your reply${bg}`, isWorking: false }
  }
  return { text: '', isWorking: false }
}

/** How long work went on after the last tree, when that is past STALE_MS; else 0. */
const behindMs = (f: SessionFile): number =>
  f.reportedAt && f.lastActive - f.reportedAt > STALE_MS ? f.lastActive - f.reportedAt : 0

function sessionText(f: SessionFile, now: number, all: SessionFile[] = []): string[] {
  const out: string[] = []
  const running = (f.agents ?? []).filter(a => LIVE_AGENT.includes(a.status))
  const head: string[] = [f.folder]
  if (f.tree) {
    const est = openEstimate(f.tree)
    if (est.max > 0) head.push(`${fmtRange(est.min, est.max)} left (estimate${adjustedLeft(est.min, est.max, all)})`)
    const now1 = f.tree.sections.flatMap(s => s.items).find(i => i.status === 'running')
    if (now1) head.push(`running: ${now1.text}`)
  }
  out.push(head.join(' · '))
  const nl = nowLine(f, now)
  if (nl.text) out.push(`  ${nl.text}`)
  const facts: string[] = []
  facts.push(f.reportedAt ? `tree updated ${fmtAgo(now - f.reportedAt)}` : 'no tree reported')
  facts.push(`active ${fmtAgo(now - f.lastActive)}`)
  if (running.length) facts.push(`${running.length} agent${running.length === 1 ? '' : 's'} running`)
  const waiting = f.tree?.sections.filter(s => s.kind === 'waiting_you').reduce((n, s) => n + s.items.length, 0) ?? 0
  if (waiting) facts.push(`${waiting} waiting on you`)
  out.push(`  ${facts.join(' · ')}`)
  const calib = calibLine(f, all)
  if (calib) out.push(`  ${calib}`)
  const behind = behindMs(f)
  if (behind) out.push(`  ⚠ tree is behind: work went on ${fmtMin(Math.round(behind / 60000))} after it`)

  if (f.tree) {
    if (f.tree.title) out.push(`  ${f.tree.title}`)
    // Later sections in older trees are never shown (Task List is king).
    f.tree.sections.filter(s => s.kind !== 'later').forEach((s, n) => {
      const letter = String.fromCharCode(65 + n)
      const count = s.kind === 'progress' ? '' : ` (${s.items.length})`
      out.push(`  ${letter}. ${s.name}${count}`)
      for (const it of s.items) {
        out.push(s.kind === 'progress' ? itemLine(it, '     ') : `     • ${it.text}${it.note ? ` - ${it.note}` : ''}`)
        for (const k of it.children ?? []) out.push(itemLine(k, '        '))
      }
    })
  } else if (f.plan?.length) {
    out.push('  App checklist (no estimates):')
    for (const s of f.plan) out.push(`     ${PLAN_GLYPH[s.status] ?? '☐'} ${s.content}`)
  }
  for (const a of running) out.push(`  agent: ${a.description} (${a.type}, ${a.status})`)
  return out
}

/* ---------- helpers that take $ (top level, per the engine rule) ---------- */

async function dirPath($: EngineInterface): Promise<string> {
  const home = ((await $.env.get('USERPROFILE')) || (await $.env.get('HOME')) || '').replace(/[\\/]+$/, '')
  return `${home}/.claude/claude-inflight`
}

/**
 * a session file's text as a SessionFile, or undefined when it isn't
 * one. Strips the NULs a collided save leaves behind. Never throws.
 */
function parseSession(text: string): SessionFile | undefined {
  try {
    const f = JSON.parse(String(text).replace(/\u0000/g, '').trim()) as SessionFile
    return f && f.v === 1 ? f : undefined
  } catch {
    return undefined
  }
}

/** one save at a time, so two hooks can never write the file at once. */
let saveQueue: Promise<unknown> = Promise.resolve()

/** a session file read after any queued save has landed. Never throws. */
async function readSession($: EngineInterface, path: string): Promise<SessionFile | undefined> {
  try {
    await saveQueue
    if (!(await $.fs.exists(path))) return undefined
    return parseSession(String(await $.fs.read(path)))
  } catch {
    return undefined
  }
}

/** Read-modify-write this session's own file, queued. Never throws. */
async function updateOwn($: EngineInterface, change: (f: SessionFile) => void): Promise<SessionFile | undefined> {
  const run = saveQueue.then(() => updateOwnNow($, change))
  saveQueue = run.catch(() => undefined)
  return run
}

/** The save itself; only ever called through updateOwn's queue. Never throws. */
async function updateOwnNow($: EngineInterface, change: (f: SessionFile) => void): Promise<SessionFile | undefined> {
  try {
    const usage = await $.session.usage()
    const cwd = await $.session.cwd()
    const path = `${await dirPath($)}/session-${usage.startedAt}.json`
    let file: SessionFile = { v: 1, cwd, folder: folderOf(cwd), startedAt: usage.startedAt, lastActive: 0 }
    if (await $.fs.exists(path)) {
      // a file that won't parse is started fresh rather than ending
      // this session's saves for good.
      const parsed = parseSession(String(await $.fs.read(path)))
      if (parsed) file = { ...parsed, cwd, folder: folderOf(cwd) }
    }
    change(file)
    file.lastActive = await $.clock.now()
    await $.fs.write(path, JSON.stringify(file))
    return file
  } catch {
    return undefined
  }
}

async function agentRows($: EngineInterface): Promise<AgentRow[]> {
  try {
    return (await $.agent.list()).map(a => ({
      id: a.id,
      description: String(a.description ?? '').slice(0, 120),
      type: a.type,
      status: a.status,
    }))
  } catch {
    return []
  }
}

async function readAll($: EngineInterface): Promise<SessionFile[]> {
  const dir = await dirPath($)
  if (!(await $.fs.exists(dir))) return []
  const files: SessionFile[] = []
  for (const e of await $.fs.list(dir)) {
    if (!e.name.startsWith('session-') || !e.name.endsWith('.json')) continue
    try {
      const f = parseSession(String(await $.fs.read(`${dir}/${e.name}`)))
      if (f) files.push(f)
    } catch {
      // A half-written file is skipped; the next poll reads it whole.
    }
  }
  return files.sort((a, b) => b.lastActive - a.lastActive)
}

/** this session's own file name (`session-<usage.startedAt>.json`). */
async function ownName($: EngineInterface): Promise<string> {
  return `session-${(await $.session.usage()).startedAt}.json`
}

/** this session's own file, or undefined before its first write. Never throws. */
async function readOwn($: EngineInterface): Promise<SessionFile | undefined> {
  try {
    return await readSession($, `${await dirPath($)}/${await ownName($)}`)
  } catch {
    return undefined
  }
}

/** Redraw the pane only when this session's file changed, or the 5-min bucket rolled. */
async function poll($: EngineInterface): Promise<void> {
  try {
    const dir = await dirPath($)
    const now = await $.clock.now()
    const list = (await $.fs.exists(dir)) ? await $.fs.list(dir) : []
    const own = await ownName($)
    const sig =
      list
        // only our own file, so other sessions' writes never redraw this pane.
        // Was: .filter(f => f.name.startsWith('session-'))
        .filter(f => f.name === own)
        .map(f => `${f.name}:${f.mtimeMs}`)
        .sort()
        .join('|') + `#${Math.floor(now / AGO_REFRESH_MS)}`
    // Any session's file changed -> look for new Waiting-on-YOU items.
    const allSig = list
      .filter(f => f.name.startsWith('session-'))
      .map(f => `${f.name}:${f.mtimeMs}`)
      .sort()
      .join('|')
    if (allSig !== lastAllSig) {
      lastAllSig = allSig
      await checkWaiting($)
    }
    if (sig === lastSig) return
    lastSig = sig
    await update($, tick, n => n + 1)
  } catch {
    // A failed poll just waits for the next one.
  }
}

/**
 * start the 60 s check once per module load. Module variables reset on
 * a reload while session.start doesn't re-fire, so any hook can start it.
 */
/**
 * The mod's own version, read once per load from its plugin.json (the one place
 * it is set), for the dim line at the bottom of the pane: anyone helping a user
 * can see at a glance which version they run. '' if it can't be read.
 */
let versionLabel: string | undefined
async function ownVersion($: EngineInterface): Promise<string> {
  if (versionLabel !== undefined) return versionLabel
  try {
    const v = JSON.parse(String(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`))).version
    versionLabel = typeof v === 'string' && v ? `v${v}` : ''
  } catch {
    versionLabel = ''
  }
  return versionLabel
}

/**
 * After a restart or reload a draw can be missed: the desktop window attaches
 * AFTER session.start, so a pane opened then can stay blank until something else
 * redraws it. Redraw this plugin's sites now and again at 3 s and 15 s.
 */
function kickRedraw($: EngineInterface): void {
  $.ui.invalidate('ui.render')
  $.clock.after(3_000, () => $.ui.invalidate('ui.render'))
  $.clock.after(15_000, () => $.ui.invalidate('ui.render'))
}

function ensurePoll($: EngineInterface): void {
  if (polling) return
  polling = true
  void poll($)
  $.clock.every(POLL_MS, () => void poll($))
}

/**
 * Pop-ups from every session: one toast per session that added Waiting-on-you
 * items since the last look. A toast only shows in the session on screen, so
 * every session announces every session's items; the one the user is looking
 * at is the one they see. Never throws.
 */
async function checkWaiting($: EngineInterface): Promise<void> {
  try {
    const own = (await $.session.usage()).startedAt
    const first = seenWaiting === undefined
    const seen = seenWaiting ?? new Set<string>()
    seenWaiting = seen
    for (const f of await readAll($)) {
      const fresh: string[] = []
      for (const s of f.tree?.sections ?? []) {
        if (s.kind !== 'waiting_you') continue
        for (const it of s.items) {
          const key = `${f.startedAt}|${it.text}`
          if (seen.has(key)) continue
          seen.add(key)
          fresh.push(it.text)
        }
      }
      if (first || fresh.length === 0) continue
      const who = f.startedAt === own ? 'This session is' : `${f.folder} is`
      const what = fresh.length === 1 ? fresh[0] : `(${fresh.length}) ${fresh.join('; ')}`
      $.ui.toast(`${who} waiting on you: ${what}`, { timeoutMs: 15_000 })
    }
  } catch {
    // A missed look just waits for the next file change.
  }
}

/**
 * The reminder line for this main-loop tool call, or '' when none is
 * due. Due once the work stretch has gone STALE_MS past the last tree (or
 * STALE_MS with no tree), at most once per STALE_MS. Never throws.
 */
async function staleReminder($: EngineInterface, at: number): Promise<string> {
  try {
    if (at - lastReminderAt < STALE_MS || at - lastStaleCheck < STALE_CHECK_MS) return ''
    lastStaleCheck = at
    const usage = await $.session.usage()
    const path = `${await dirPath($)}/session-${usage.startedAt}.json`
    const f = await readSession($, path)
    const since = f?.reportedAt ? Math.max(f.reportedAt, stretchStart) : stretchStart
    if (at - since < STALE_MS) return ''
    lastReminderAt = at
    const tool = REPORT_TOOL
    return f?.reportedAt
      ? `In Flight (the user's live work-tree pane): this session's tree was last reported ${fmtAgo(at - f.reportedAt)} ` +
          `and work has gone on since. If you are still on a multi-step job, call ${tool} now with the whole ` +
          'updated tree (it replaces the last one). If the job is finished or was quick, ignore this.'
      : `In Flight (the user's live work-tree pane): this session has been working for ${fmtMin(Math.round((at - since) / 60000))} ` +
          `and has never reported a work tree. If this is a multi-step job, call ${tool} with the whole tree ` +
          '(progress items with estimates, anything waiting on the user). If it is quick, ignore this.'
  } catch {
    return ''
  }
}

async function summary($: EngineInterface, showAll: boolean): Promise<string> {
  const now = await $.clock.now()
  // This session only; `/claude-inflight all` lists every session.
  if (!showAll) {
    const own = await readOwn($)
    return own ? sessionText(own, now, await readAll($)).join('\n') : 'In Flight: nothing recorded for this session yet.'
  }
  const all = await readAll($)
  if (all.length === 0) return 'In Flight: no sessions recorded yet.'
  const shown = showAll ? all : all.filter(f => now - f.lastActive < IDLE_HIDE_MS)
  const lines: string[] = []
  for (const f of shown) lines.push(...sessionText(f, now, all), '')
  const hidden = all.length - shown.length
  if (hidden) lines.push(`(${hidden} idle 3+ days: /claude-inflight all)`)
  return lines.join('\n').trimEnd()
}

/* ---------- hooks ---------- */

export const register: Register = (on, options) => {
  openOnStart = options?.openOnStart !== 'off'

  on('session.attach', async ($, e, next) => {
    const r = await next(e)
    if (openOnStart) kickRedraw($)
    return r
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'claude-inflight',
      description: 'In Flight: what this session is working on (/claude-inflight text prints it; /claude-inflight all lists every session)',
    })
    await $.tool.register({
      name: 'report',
      description:
        "Report this session's work tree to the user's In Flight pane, which shows what this session is " +
        'working on and roughly how long is left. Send the WHOLE tree each time: it replaces the ' +
        'last one. Call it when you start any multi-step job likely to take more than ~15 minutes, whenever an ' +
        'item changes status, whenever something new is waiting on the user, and at least every 15 minutes while ' +
        'working. Skip it for quick one-step tasks. Sections by kind: "progress" for the work itself (each item ' +
        'done/running/todo/blocked, with an honest estMin/estMax in minutes on every unfinished item; they are ' +
        'shown labelled as estimates, so a range beats false precision); "waiting_you" for decisions or actions ' +
        'only the user can take; "waiting_others" for people outside the session. In Flight is the LIVE view only: ' +
        "parked, future or 'later' work does NOT go here; add each such item to the user's to-do list (the Task " +
        `List's ${TASKS_ADD_TOOL}, if installed), the one master list of everything to do. Keep text short and in plain ` +
        "business language. Keep each item's text EXACTLY the same from first report to done: In Flight times " +
        'items by their text (estimate vs actual), so a reworded item loses its timing. Put progress, status or ' +
        "results in the item's note, never in its text. Items may have one level of children.",
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Optional one-line headline for this work.' },
          sections: {
            type: 'array',
            description: 'The tree, top to bottom (A, B, C...).',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Section heading, e.g. "Email build (designer steps 3 + 4)".' },
                kind: { type: 'string', enum: ['progress', 'waiting_you', 'waiting_others'] },
                items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      text: { type: 'string', description: 'The item, one short line.' },
                      status: { type: 'string', enum: ['done', 'running', 'todo', 'blocked'] },
                      estMin: { type: 'number', description: 'Minutes left, low end (unfinished items).' },
                      estMax: { type: 'number', description: 'Minutes left, high end.' },
                      note: { type: 'string', description: 'Optional short note.' },
                      children: {
                        type: 'array',
                        description: 'Optional sub-items (one level only).',
                        items: {
                          type: 'object',
                          properties: {
                            text: { type: 'string' },
                            status: { type: 'string', enum: ['done', 'running', 'todo', 'blocked'] },
                            estMin: { type: 'number' },
                            estMax: { type: 'number' },
                            note: { type: 'string' },
                          },
                          required: ['text', 'status'],
                        },
                      },
                    },
                    required: ['text', 'status'],
                  },
                },
              },
              required: ['name', 'kind', 'items'],
            },
          },
        },
        required: ['sections'],
      },
      // In the prompt's tool list, not behind ToolSearch: every session must
      // see WHEN to report, or the trees go stale.
      isDeferred: false,
    })
    await updateOwn($, () => {})
    // session.start doesn't re-fire for an unchanged module on /reload-plugins, so
    // ensurePoll also runs from the command and every hook below.
    ensurePoll($)
    // "Open at start" (default on): open the pane the way the Task List does.
    if (openOnStart) {
      void $.ui.open({ id: PANE, title: 'In Flight' })
      kickRedraw($)
    }
    return next(e)
  })

  on('command.run', { command: 'claude-inflight' }, async ($, e) => {
    ensurePoll($)
    const arg = (e.args ?? '').trim().toLowerCase()
    if (arg === 'text' || arg === 'all' || arg === 'text all') {
      return { text: await summary($, arg !== 'text') }
    }
    // Opens (or reopens) the pane; it also opens at session start unless the
    // "Open at start" setting is off.
    await $.ui.open({ id: PANE, title: 'In Flight' })
    return { text: 'In Flight opened. (/claude-inflight text prints it instead.)' }
  })

  on('tool.call', { tool: REPORT_TOOL }, async ($, e) => {
    // The tool's own arguments are spread onto e beside tool/tool_use_id.
    // One tree per session, owned by the main loop. An agent's report would
    // replace the whole tree with its own slice, so it is refused.
    if (typeof (e as unknown as Record<string, unknown>).agentId === 'string') {
      return {
        deny:
          "In Flight's tree belongs to the main session, so agents don't report to it. " +
          'Put your progress in your final answer; the main session updates the tree.',
      }
    }
    const tree = cleanTree(e as unknown as Record<string, unknown>)
    if (typeof tree === 'string') return { deny: tree }
    const at = await $.clock.now()
    const saved = await updateOwn($, f => {
      calibrate(f, tree, at) // Time estimated items, running -> done
      f.tree = tree
      f.reportedAt = at
    })
    if (!saved) return { result: 'In Flight could not save the tree this time (file write failed). Carry on.' }
    await poll($) // this session's pane shows the new tree at once
    const est = openEstimate(tree)
    const open = tree.sections
      .filter(s => s.kind === 'progress')
      .flatMap(s => s.items)
      .filter(i => i.status !== 'done').length
    const left = est.max > 0 ? `, ${fmtRange(est.min, est.max)} left` : ''
    const gaps = est.unestimated ? ` (${est.unestimated} open item(s) have no estimate)` : ''
    // Feed the track record back, so the next estimates can be truer.
    const every = ratioOf((await readAll($)).flatMap(f => f.samples ?? []))
    const record =
      every && every.n >= CALIB_SHOW_N
        ? ` Your estimates so far have run ${every.ratio.toFixed(1)}× ${ratioWord(every.ratio)} (${every.n} timed items, all sessions); size the next ones with that in mind.`
        : ''
    const raw = (e as unknown as Record<string, unknown>).sections
    const hadLater = Array.isArray(raw) && raw.some(s => (s as Record<string, unknown> | null)?.kind === 'later')
    return {
      result: `In Flight updated: ${tree.sections.length} section(s), ${open} open item(s)${left}${gaps}.${record}${hadLater ? ` ${LATER_NOTE}` : ''}`,
    }
  })

  on('tool.call', async ($, e, next) => {
    ensurePoll($)
    const at = await $.clock.now()
    const a = e as unknown as Record<string, unknown>
    const isAgent = typeof a.agentId === 'string'
    const label = toolLabel(a, isAgent)
    if (e.tool === PLAN_TOOL) {
      await updateOwn($, f => {
        f.plan = applyPlan(f.plan, a)
        f.planAt = at
        f.toolAt = at
        f.lastTool = label
      })
    } else if (e.tool === WRAP_TOOL) {
      // wrap_up checks off the step in progress.
      await updateOwn($, f => {
        f.plan = f.plan?.map(s => (s.status === 'in_progress' ? { ...s, status: 'completed' } : s))
        f.planAt = at
        f.toolAt = at
        f.lastTool = label
      })
    } else if (at - lastActivityWrite > ACTIVITY_MS) {
      lastActivityWrite = at
      const agents = await agentRows($)
      await updateOwn($, f => {
        f.agents = agents
        f.agentsAt = at
        f.toolAt = at
        f.lastTool = label
      })
    }

    // Track the main loop's work stretch; a 10-min quiet gap starts a new one.
    if (isAgent) return next(e)
    if (!lastToolAt || at - lastToolAt > STRETCH_GAP_MS) stretchStart = at
    lastToolAt = at
    const r = await next(e)
    if (r.deny !== undefined) return r
    const reminder = await staleReminder($, at)
    return reminder ? { ...r, context: [...(r.context ?? []), reminder] } : r
  })

  on('turn.start', async ($, e, next) => {
    ensurePoll($)
    const r = await next(e)
    if (e.agentId === undefined) {
      const at = await $.clock.now()
      lastActivityWrite = 0 // the turn's first tool call writes at once
      await updateOwn($, f => {
        f.turnStartedAt = at
      })
    }
    return r
  })

  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    const at = await $.clock.now()
    const agents = await agentRows($)
    // The new agent may not be listed yet; add it from the spawn itself.
    const id = String((r as { agentId?: string } | undefined)?.agentId ?? e.tool_use_id)
    if (!agents.some(a => a.id === id)) {
      agents.push({ id, description: e.description.slice(0, 120), type: e.subagentType, status: 'running' })
    }
    await updateOwn($, f => {
      f.agents = agents
      f.agentsAt = at
    })
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    // Main's turn end or an agent's (e.agentId): refresh the agent list either way.
    const at = await $.clock.now()
    const agents = await agentRows($)
    const isMain = e.agentId === undefined
    if (isMain) lastActivityWrite = 0 // the next turn's first tool call writes at once
    await updateOwn($, f => {
      f.agents = agents
      f.agentsAt = at
      if (isMain) f.turnEndedAt = at
    })
    return r
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    // Per-surface feature detection: desktop and terminal draw a Client; any
    // other surface keeps the plain Text lines.
    const Client = 'Client' in ui ? ui.Client : undefined
    await read($, tick) // subscribe: the poll's bump redraws this
    const version = await ownVersion($)
    const folded = await read($, collapsed)
    const older = await read($, showOld)
    const now = await $.clock.now()
    // The pane shows this session only (`/claude-inflight all` prints every session).
    const own = await readOwn($)
    const shown = own ? [own] : []
    const hiddenCount = 0
    const everyFile = await readAll($) // the all-session track record

    // House tooltip pattern: keyed Box scope + absolute card shown on hover.
    // left={0}: these buttons sit at the pane's left edge, so the card opens rightward.
    const tip = (id: string, label: string, button: JSX.Element) => (
      <Box key={`tip-${id}`}>
        {button}
        <Box
          position="absolute"
          top={1}
          left={0}
          width={label.length + 2}
          display="none"
          hover={{ display: 'flex' }}
          backgroundColor={CARD_BG}
          paddingLeft={1}
          paddingRight={1}
        >
          <Text color={CARD_FG} wrap="truncate">
            {label}
          </Text>
        </Box>
      </Box>
    )

    const block = (f: SessionFile) => {
      const k = String(f.startedAt)
      const isFolded = Boolean(folded[k])
      const est = f.tree ? openEstimate(f.tree) : undefined
      const runningItem = f.tree?.sections.flatMap(s => s.items).find(i => i.status === 'running')
      const live = (f.agents ?? []).filter(a => LIVE_AGENT.includes(a.status))
      const waiting =
        f.tree?.sections.filter(s => s.kind === 'waiting_you').reduce((n, s) => n + s.items.length, 0) ?? 0
      const nl = nowLine(f, now)
      const behind = behindMs(f)
      const facts = [
        f.reportedAt ? `tree updated ${fmtAgo(now - f.reportedAt)}` : 'no tree reported',
        `active ${fmtAgo(now - f.lastActive)}`,
        ...(live.length ? [`${live.length} agent${live.length === 1 ? '' : 's'} running`] : []),
      ].join(' · ')

      return (
        <Box key={`s-${k}`} flexDirection="column" marginTop={1}>
          <Box>
            {tip(
              `fold-${k}`,
              isFolded ? 'Expand' : 'Collapse',
              <Button plain dimColor onPress={() => void update($, collapsed, m => ({ ...m, [k]: !isFolded }))}>
                {isFolded ? '▸' : '▾'}
              </Button>,
            )}
            <Text bold> {f.folder}</Text>
            {est && est.max > 0 ? (
              <Text>
                {' '}
                · {fmtRange(est.min, est.max)} left (estimate{adjustedLeft(est.min, est.max, everyFile)})
              </Text>
            ) : null}
          </Box>
          {/* A working session's line shimmers green (Client, live.tsx). */}
          {nl.isWorking && Client ? (
            <Client
              key={`live-${k}`}
              module="./live.tsx"
              props={{ text: `   ${nl.text}`, bold: true, palette: WORKING_GREEN } satisfies LiveProps}
            />
          ) : nl.text ? (
            <Text>   {nl.text}</Text>
          ) : null}
          <Text dimColor>   {facts}</Text>
          {calibLine(f, everyFile) ? <Text dimColor>   {calibLine(f, everyFile)}</Text> : null}
          {behind ? (
            <Text bold>   ⚠ tree is behind: work went on {fmtMin(Math.round(behind / 60000))} after it</Text>
          ) : null}
          {waiting > 0 ? <Text bold>   {waiting} waiting on you</Text> : null}
          {runningItem && nl.isWorking && Client ? (
            <Client
              key={`now-${k}`}
              module="./live.tsx"
              props={{ text: `   ⏳ now: ${runningItem.text}`, palette: WORKING_GREEN } satisfies LiveProps}
            />
          ) : runningItem ? (
            <Text>   ⏳ now: {runningItem.text}</Text>
          ) : null}

          {!isFolded && f.tree
            ? f.tree.sections.filter(s => s.kind !== 'later').map((s, n) => (
                <Box key={`sec-${k}-${n}`} flexDirection="column" marginTop={1}>
                  <Text bold={s.kind === 'waiting_you'}>
                    {'   '}
                    {String.fromCharCode(65 + n)}. {s.name}
                    {s.kind === 'progress' ? '' : ` (${s.items.length})`}
                  </Text>
                  {s.items.map((it, j) => (
                    <Box key={`it-${k}-${n}-${j}`} flexDirection="column">
                      <Text dimColor={it.status === 'done'}>
                        {s.kind === 'progress' ? itemLine(it, '      ') : `      • ${it.text}${it.note ? ` - ${it.note}` : ''}`}
                      </Text>
                      {(it.children ?? []).map(c => (
                        <Text dimColor={c.status === 'done'}>{itemLine(c, '         ')}</Text>
                      ))}
                    </Box>
                  ))}
                </Box>
              ))
            : null}

          {!isFolded && !f.tree && f.plan?.length ? (
            <Box flexDirection="column" marginTop={1}>
              <Text dimColor>   App checklist (no estimates):</Text>
              {f.plan.map(s => (
                <Text dimColor={s.status === 'completed'}>
                  {'      '}
                  {PLAN_GLYPH[s.status] ?? '☐'} {s.content}
                </Text>
              ))}
            </Box>
          ) : null}

          {!isFolded
            ? live.map(a => (
                <Text dimColor>
                  {'   '}agent: {a.description} ({a.type})
                </Text>
              ))
            : null}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {/* Title line: the mod's version right-aligned in dim text on the same line,
            so it costs no extra space. */}
        <Box width="100%" justifyContent="space-between">
          <Text bold>In Flight</Text>
          {version ? <Text size="footnote" dimColor>{version}</Text> : null}
        </Box>
        <Text dimColor>This session · time left is its own estimate</Text>
        <Text dimColor>─────────────────────────────</Text>

        {shown.length === 0 ? (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>Nothing recorded for this session yet.</Text>
            <Text dimColor>It shows up after the session's first activity;</Text>
            <Text dimColor>long jobs add their full tree with the report tool.</Text>
          </Box>
        ) : null}

        {shown.map(block)}

        {hiddenCount > 0 ? (
          <Box marginTop={1} flexDirection="column">
            <Text dimColor>─────────────────────────────</Text>
            <Button
              key="older"
              label={older ? 'Hide idle sessions' : `Show ${hiddenCount} idle (3+ days)`}
              onPress={() => void update($, showOld, v => !v)}
            />
          </Box>
        ) : null}
      </Box>
    )
  })
}
