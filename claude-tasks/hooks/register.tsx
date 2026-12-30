/**
 * Task List: one to-do list per project, in a pane beside the chat.
 *
 * Claude adds, reads, rewords, ticks, removes and reorders items through seven
 * tools (add, list, update, remove, move, swap, change_many); you do the same in
 * the pane. add can also put an item on another project's list.
 * /claude-tasks opens it; /claude-tasks <text> adds an item.
 *
 * WHY KEYED BY THE PROJECT FOLDER, NOT BY SESSION
 * One project per session is the convention, so keying on the session's project
 * folder means the list follows the PROJECT: resume a session, or open a fresh one
 * in the same folder tomorrow, and the same items are there. A session id would
 * strand them the moment the session ended.
 *
 * WHY $.session.root() AND NOT cwd()
 * cwd() follows a shell `cd`, so the list switched to an empty one whenever Claude
 * stepped into a subfolder, and items added there were stranded. root() stays on
 * the project and moves only when the session itself is moved to another folder.
 *
 * WHY $.store AND NOT $.state
 * $.state survives a hot reload but not a restart. Anything meant to outlive the
 * app has to go through $.store.
 */
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

const PANE = 'claude-tasks'
// A tool's full name is mcp__<plugin name>__<tool name>.
const TOOL = 'mcp__claude-tasks__add'
const LIST_TOOL = 'mcp__claude-tasks__list'
const UPDATE_TOOL = 'mcp__claude-tasks__update'
const REMOVE_TOOL = 'mcp__claude-tasks__remove'
const MOVE_TOOL = 'mcp__claude-tasks__move'
const SWAP_TOOL = 'mcp__claude-tasks__swap'
const MANY_TOOL = 'mcp__claude-tasks__change_many'

type Item = { id: string; text: string; done: boolean }

/* $.store writes do not redraw a pane; $.state writes do. Bumping this after
   every write is what puts the new list on screen. */
const redraw = atom({ plugin: 'claude-tasks', key: 'redraw' } as const, 0)

/* PAGING. The engine refuses a whole drawing past 100,000 characters serialized
   ("every tree's bounds (20,000 nodes, 32 deep, 100,000 characters serialized)"),
   and a long list (about 130+ rows) goes over, leaving the pane blank. So the pane
   draws PAGE_SIZE rows at a time with Prev / Next. Row numbers stay the real
   positions, so "#57" still means row 57, and the tools always see every row. */
const PAGE_SIZE = 40
const page = atom({ plugin: 'claude-tasks', key: 'page' } as const, 0)

const keyFor = (folder: string) => `items:${folder}`

/* A row's number, right-aligned with FIGURE SPACEs (U+2007, digit width, never
   collapsed the way plain spaces are) so 1-9 line up with 10+. */
const rowNumber = (n: number, total: number): string =>
  String(n + 1).padStart(String(total).length, ' ')

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase()

const projectOf = (folder: string): string => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder

/** The list as text, numbered by pane position (ticked rows keep their numbers). */
function listText(items: Item[], project: string, includeDone: boolean): string {
  if (items.length === 0) return `Task List for ${project}: empty.`
  const open = items.filter(i => !i.done).length
  const lines = [`Task List for ${project}: ${open} open, ${items.length - open} done (the user's priority order; numbers match the pane).`]
  items.forEach((i, n) => {
    if (!i.done) lines.push(`${n + 1}. ${i.text}`)
  })
  if (includeDone && open < items.length) {
    lines.push('Done:')
    items.forEach((i, n) => {
      if (i.done) lines.push(`${n + 1}. [done] ${i.text}`)
    })
  }
  return lines.join('\n')
}

/**
 * Row `number` (1-based), but only while it still holds `currentText`: the user
 * may have reordered or edited the pane since Claude read it, and a stale number
 * must never change the wrong row. Returns the index, or the reason to refuse.
 */
function pick(items: Item[], number: unknown, currentText: unknown): number | string {
  const n = Number(number)
  if (!Number.isInteger(n) || n < 1 || n > items.length) {
    return `There is no row ${String(number)}; the list has ${items.length}. Read it again with list.`
  }
  const it = items[n - 1] as Item
  if (typeof currentText !== 'string' || norm(it.text) !== norm(currentText)) {
    return `Row ${n} is now "${it.text}", not "${String(currentText)}": the list changed since you read it. Nothing was changed; read it again with list and retry.`
  }
  return n - 1
}

/* The mod's own version, read once per load from its plugin.json (the one place
   it is set), for the dim line at the bottom of the pane: anyone helping a user
   can see at a glance which version they run. '' if it can't be read. */
let versionLabel: string | undefined
async function ownVersion($: any): Promise<string> {
  if (versionLabel !== undefined) return versionLabel
  try {
    const v = JSON.parse(String(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`))).version
    versionLabel = typeof v === 'string' && v ? `v${v}` : ''
  } catch {
    versionLabel = ''
  }
  return versionLabel
}

async function load($: any, folder: string): Promise<Item[]> {
  const raw = await $.store.get(keyFor(folder))
  return Array.isArray(raw) ? (raw as Item[]) : []
}

async function save($: any, folder: string, items: Item[]) {
  await $.store.set(keyFor(folder), items)
  await update($, redraw, n => n + 1)
}

/* SAVES THAT CANNOT LOSE A ROW. The store is one file every session shares, and
   add can write to a list another open session is changing. hold reads a list with
   the version it stands at; saveHeld writes only while it still stands there and
   answers false when someone else saved first, so the caller reads again and
   retries. An engine without versions answers the plain value: a plain save then. */
type Held = { items: Item[]; version?: number }
const TRIES = 25
const BUSY = 'The list kept changing while this was being saved. Nothing was changed; try again.'

async function hold($: any, folder: string): Promise<Held> {
  const raw = await $.store.get(keyFor(folder), { isVersioned: true })
  if (raw && !Array.isArray(raw) && typeof raw.version === 'number') {
    return { items: Array.isArray(raw.value) ? (raw.value as Item[]) : [], version: raw.version }
  }
  return { items: Array.isArray(raw) ? (raw as Item[]) : [] }
}

async function saveHeld($: any, folder: string, held: Held, items: Item[]): Promise<boolean> {
  if (held.version === undefined) {
    await save($, folder, items)
    return true
  }
  const r = await $.store.set(keyFor(folder), items, { ifVersion: held.version })
  if (!r?.isSet) return false
  await update($, redraw, n => n + 1)
  return true
}

/**
 * The folder of the project named `project`: its folder name, or its full path when
 * two share a name. Only projects that already have a list count, so a misspelt
 * name is refused instead of starting a list nobody opens.
 */
function findProject(folders: string[], project: string): { folder: string } | { deny: string } {
  const flat = (s: string) => s.trim().replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
  const want = flat(project)
  const hits = folders.filter(f => flat(f) === want || flat(projectOf(f)) === want)
  if (hits.length === 1) return { folder: hits[0] as string }
  if (hits.length > 1) {
    return { deny: `"${project}" fits ${hits.length} projects; nothing was added. Give the full path of one: ${hits.join(' | ')}` }
  }
  const names = [...new Set(folders.map(projectOf))].sort((a, b) => a.localeCompare(b))
  return {
    deny:
      `No Task List for a project called "${project}"; nothing was added. Projects with a list: ${names.join(', ')}. ` +
      'A project gets its list with the first item added from a session in its own folder.',
  }
}

/* change_many names rows by number and text like the single-row tools, but the text
   may be cut to its beginning (long lists are costly to repeat in full). A cut text
   counts only at MIN_START+ characters and when no other row starts the same, so it
   still points at exactly one row. */
const MIN_START = 20
const clip = (s: string): string => (s.length > 80 ? `${s.slice(0, 80)}…` : s)

function pickLoose(items: Item[], number: unknown, currentText: unknown): number | string {
  const n = Number(number)
  if (!Number.isInteger(n) || n < 1 || n > items.length) return `row ${String(number)}: no such row (the list has ${items.length})`
  const given = typeof currentText === 'string' ? norm(currentText) : ''
  const text = norm((items[n - 1] as Item).text)
  if (given === text) return n - 1
  if (given.length < MIN_START || !text.startsWith(given)) {
    return `row ${n}: is now "${clip((items[n - 1] as Item).text)}", not "${clip(String(currentText))}"`
  }
  if (items.some((it, k) => k !== n - 1 && norm(it.text).startsWith(given))) {
    return `row ${n}: another row starts with the same words; give more of its text`
  }
  return n - 1
}

/** Every change applied to one copy of the list, or the reasons none was. */
function applyMany(items: Item[], changes: any[]): { next: Item[]; summary: string } | { deny: string } {
  const problems: string[] = []
  const edits = new Map<number, { remove: boolean; text: string; done?: boolean }>()
  for (const c of changes) {
    const i = pickLoose(items, c?.number, c?.currentText)
    if (typeof i === 'string') {
      problems.push(i)
      continue
    }
    const text = typeof c.newText === 'string' ? c.newText.trim() : ''
    const done = typeof c.done === 'boolean' ? (c.done as boolean) : undefined
    const remove = c.remove === true
    if (edits.has(i)) problems.push(`row ${i + 1}: named twice`)
    else if (remove && (text || done !== undefined)) problems.push(`row ${i + 1}: remove can't be combined with newText or done`)
    else if (!remove && !text && done === undefined) problems.push(`row ${i + 1}: nothing to change (give newText, done or remove)`)
    else edits.set(i, { remove, text, done })
  }
  if (problems.length > 0) {
    const more = problems.length > 10 ? `\n…and ${problems.length - 10} more` : ''
    return { deny: `Nothing was changed: ${problems.length} of ${changes.length} changes don't fit the list.\n${problems.slice(0, 10).join('\n')}${more}\nRead it again with list, then send the whole batch again.` }
  }
  const all = [...edits.values()]
  const count = (n: number, what: string) => (n > 0 ? `${n} ${what}` : '')
  const did = [
    count(all.filter(e => e.done === true).length, 'ticked off'),
    count(all.filter(e => e.done === false).length, 'reopened'),
    count(all.filter(e => e.text).length, 'reworded'),
    count(all.filter(e => e.remove).length, 'removed'),
  ].filter(Boolean)
  const next = items.flatMap((it, k) => {
    const e = edits.get(k)
    if (!e) return [it]
    return e.remove ? [] : [{ ...it, text: e.text || it.text, done: e.done ?? it.done }]
  })
  const open = next.filter(i => !i.done).length
  const moved = next.length < items.length ? ' Rows below a removed one have new numbers: read the list again before changing more.' : ' Row numbers are unchanged.'
  return { next, summary: `Changed ${edits.size} ${edits.size === 1 ? 'row' : 'rows'}: ${did.join(', ')}. The list now has ${open} open, ${next.length - open} done.${moved}` }
}

/* After a restart or reload a draw can be missed: the desktop window attaches
   AFTER session.start, so a draw asked for before then is lost, and the pane
   stays blank until something else redraws it. kickRedraw redraws this plugin's
   sites now and again at 3 s and 15 s; it runs at session.start and whenever a
   surface attaches. */
function kickRedraw($: any): void {
  $.ui.invalidate('ui.render')
  $.clock.after(3_000, () => $.ui.invalidate('ui.render'))
  $.clock.after(15_000, () => $.ui.invalidate('ui.render'))
}

export const register: Register = on => {
  on('session.attach', async ($, e, next) => {
    const r = await next(e)
    kickRedraw($)
    return r
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'claude-tasks',
      description: "Task List — /claude-tasks to open, /claude-tasks <text> to add",
    })

    // A tool, so action items are captured as they come up in conversation
    // instead of being retyped afterwards; that is the point of the list living
    // inside Claude. It is the ONE master to-do list per project, so every tool is
    // always loaded (isDeferred: false) and its description says when to use it.
    await $.tool.register({
      name: 'add',
      description:
        "Add an item to the user's Task List for the current project: their ONE master list of everything " +
        'still to do (each project folder has its own). Use it whenever something is agreed, deferred, ' +
        'parked for later, left outstanding, or is a follow-up only the user can do, so nothing lives only in ' +
        'chat, in CLAUDE.md or in a live-status view (In Flight, if installed, shows current work and is never ' +
        'a to-do list). One item per call; short, imperative, plain business language. Before adding, avoid ' +
        "duplicates of what you already added this session. To put an item on ANOTHER project's list (when the user " +
        'asks, or the work clearly belongs there), name it in project; that list can only be added to from here.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The action item, one short line.' },
          project: {
            type: 'string',
            description: "Only for another project's list: its folder name (or full path). Leave out for the current project.",
          },
        },
        required: ['text'],
      },
      isDeferred: false,
    })

    // The read side: always loaded, read-only.
    await $.tool.register({
      name: 'list',
      description:
        "Read the user's Task List for the current project: the contract between the user and Claude about what " +
        'needs to be worked on (each project folder has its own list; the pane shows the same list). Items ' +
        "come back in the user's priority order (they reorder them with ▲▼). Call it when starting work in a " +
        'project, when deciding what to do next, before adding items (to avoid duplicates), and whenever the user ' +
        'refers to "the list". Row numbers match the pane. To change items use update, remove, move or swap, ' +
        'when the user asks.',
      inputSchema: {
        type: 'object',
        properties: {
          includeDone: { type: 'boolean', description: 'Also list ticked-off items (default false).' },
        },
      },
      isDeferred: false,
    })

    // Update / delete / reorder. Each names its row by number AND current text,
    // so a list the user reordered since the last read is refused, never changed
    // in the wrong place. Each answers with the fresh list.
    const ROW = { type: 'number', description: 'The row number, as list shows it (matches the pane).' }
    const CURRENT = { type: 'string', description: "That row's current text, exactly as list showed it (a safety check)." }
    await $.tool.register({
      name: 'update',
      description:
        "Change one item on the user's Task List when they ask: reword it (newText), and/or tick or untick it (done). " +
        'Name the row by number and its current text from your last list read. For several rows use change_many.',
      inputSchema: {
        type: 'object',
        properties: {
          number: ROW,
          currentText: CURRENT,
          newText: { type: 'string', description: 'The new wording (short, imperative, plain business language).' },
          done: { type: 'boolean', description: 'true ticks it off, false reopens it.' },
        },
        required: ['number', 'currentText'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'remove',
      description:
        "Delete one item from the user's Task List, only when they ask. Name the row by number and its current text " +
        'from your last list read.',
      inputSchema: {
        type: 'object',
        properties: { number: ROW, currentText: CURRENT },
        required: ['number', 'currentText'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'move',
      description:
        "Move one item on the user's Task List to another position when they ask (\"move 5 above 2\" = move row 5 " +
        'to position 2; the rows between shift down one). Name the row by number and its current text.',
      inputSchema: {
        type: 'object',
        properties: {
          number: ROW,
          currentText: CURRENT,
          to: { type: 'number', description: 'The position it should end up at (1 = top).' },
        },
        required: ['number', 'currentText', 'to'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'swap',
      description:
        "Swap two items on the user's Task List when they ask (\"swap 2 and 5\"); nothing else moves. Name both rows " +
        'by number and current text.',
      inputSchema: {
        type: 'object',
        properties: { a: ROW, aText: CURRENT, b: ROW, bText: CURRENT },
        required: ['a', 'aText', 'b', 'bText'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'change_many',
      description:
        "Change several items on the user's Task List in one call when they ask (a clean-up, ticking off a batch): tick, " +
        'reopen, reword or remove each. The reply is short (counts, not the list), so use it instead of repeated update ' +
        'or remove calls. All or nothing: if any row no longer matches, nothing changes. Every number is the row as your ' +
        'last list read showed it, even when the same call removes rows above it.',
      inputSchema: {
        type: 'object',
        properties: {
          changes: {
            type: 'array',
            description: 'One entry per row.',
            items: {
              type: 'object',
              properties: {
                number: ROW,
                currentText: {
                  type: 'string',
                  description: `That row's current text (a safety check): all of it, or just its first ${MIN_START}+ characters when no other row starts the same.`,
                },
                newText: { type: 'string', description: 'The new wording.' },
                done: { type: 'boolean', description: 'true ticks it off, false reopens it.' },
                remove: { type: 'boolean', description: 'true deletes the row (not with newText or done).' },
              },
              required: ['number', 'currentText'],
            },
          },
        },
        required: ['changes'],
      },
      isDeferred: false,
    })

    void $.ui.open({ id: PANE, title: "Task List" })
    kickRedraw($)

    return next(e)
  })

  on('command.run', { command: 'claude-tasks' }, async ($, e) => {
    await $.ui.open({ id: PANE, title: "Task List" })

    // Bare `/claude-tasks` just opens it; anything typed after becomes an item.
    // Without this the ONLY way to add one was for Claude to call the tool,
    // which is a strange thing to need a conversation for.
    const text = (e.args ?? '').trim()
    if (!text) return { text: "Task List opened." }

    const folder = await $.session.root()
    const items = await load($, folder)
    await save($, folder, [...items, { id: String(Date.now()), text, done: false }])

    return { text: `Added: ${text}` }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    // The tool's own arguments are spread onto `e` itself — ToolCallReserved
    // (tool, tool_use_id, consent) sits BESIDE them, not wrapping them. Reading
    // e.tool_input here silently produced "needs some text" on valid input.
    const text = String((e as any).text ?? '').trim()
    if (!text) return { deny: 'An action item needs some text.' }

    const own = await $.session.root()
    let folder = own
    const project = String((e as any).project ?? '').trim()
    if (project && project.toLowerCase() !== projectOf(own).toLowerCase()) {
      const folders = (await $.store.keys()).filter(k => k.startsWith('items:')).map(k => k.slice('items:'.length))
      const found = findProject(folders, project)
      if ('deny' in found) return found
      folder = found.folder
    }

    for (let t = 0; t < TRIES; t++) {
      const held = await hold($, folder)
      const open = held.items.filter(i => !i.done)
      // Claude can't see another project's list, so check it for the same item here.
      if (folder !== own && open.some(i => norm(i.text) === norm(text))) {
        return { result: `Already on ${projectOf(folder)}'s Task List, not added again: ${text} (${open.length} open there)` }
      }
      // The row count keeps two items added in the same millisecond apart.
      const item: Item = { id: `${Date.now()}-${held.items.length}`, text, done: false }
      if (!(await saveHeld($, folder, held, [...held.items, item]))) continue
      // A tool result must be text (string or content blocks): a raw object makes
      // the engine reject the reply AFTER the save has already committed.
      return {
        result: folder === own ? `Added: ${text} (${open.length + 1} open)` : `Added to ${projectOf(folder)}'s Task List: ${text} (${open.length + 1} open there)`,
      }
    }
    return { deny: BUSY }
  })

  on('tool.call', { tool: MANY_TOOL }, async ($, e) => {
    const changes = (e as any).changes
    if (!Array.isArray(changes) || changes.length === 0) return { deny: 'Nothing to change: give at least one entry in changes.' }
    const folder = await $.session.root()
    for (let t = 0; t < TRIES; t++) {
      const held = await hold($, folder)
      const done = applyMany(held.items, changes)
      if ('deny' in done) return done
      if (await saveHeld($, folder, held, done.next)) return { result: done.summary }
    }
    return { deny: BUSY }
  })

  on('tool.call', { tool: LIST_TOOL }, async ($, e) => {
    const folder = await $.session.root()
    // A tool result must be text, never a raw object.
    return { result: listText(await load($, folder), projectOf(folder), (e as any).includeDone === true) }
  })

  on('tool.call', { tool: UPDATE_TOOL }, async ($, e) => {
    const a = e as any
    const folder = await $.session.root()
    const items = await load($, folder)
    const i = pick(items, a.number, a.currentText)
    if (typeof i === 'string') return { deny: i }
    const newText = typeof a.newText === 'string' ? a.newText.trim() : ''
    const hasDone = typeof a.done === 'boolean'
    if (!newText && !hasDone) return { deny: 'Nothing to change: give newText and/or done.' }
    const old = items[i] as Item
    const next = items.map((it, k) => (k === i ? { ...it, text: newText || it.text, done: hasDone ? a.done : it.done } : it))
    await save($, folder, next)
    const what = [newText && `reworded to "${newText}"`, hasDone && (a.done ? 'ticked off' : 'reopened')].filter(Boolean).join(' and ')
    return { result: `Row ${i + 1} ("${old.text}") ${what}.\n\n${listText(next, projectOf(folder), false)}` }
  })

  on('tool.call', { tool: REMOVE_TOOL }, async ($, e) => {
    const a = e as any
    const folder = await $.session.root()
    const items = await load($, folder)
    const i = pick(items, a.number, a.currentText)
    if (typeof i === 'string') return { deny: i }
    const old = items[i] as Item
    const next = items.filter((_, k) => k !== i)
    await save($, folder, next)
    return { result: `Removed row ${i + 1}: "${old.text}".\n\n${listText(next, projectOf(folder), false)}` }
  })

  on('tool.call', { tool: MOVE_TOOL }, async ($, e) => {
    const a = e as any
    const folder = await $.session.root()
    const items = await load($, folder)
    const i = pick(items, a.number, a.currentText)
    if (typeof i === 'string') return { deny: i }
    const to = Math.min(items.length, Math.max(1, Math.round(Number(a.to)) || 1)) - 1
    const next = [...items]
    const [it] = next.splice(i, 1)
    next.splice(to, 0, it as Item)
    await save($, folder, next)
    return { result: `Moved "${(it as Item).text}" from row ${i + 1} to row ${to + 1}.\n\n${listText(next, projectOf(folder), false)}` }
  })

  on('tool.call', { tool: SWAP_TOOL }, async ($, e) => {
    const a = e as any
    const folder = await $.session.root()
    const items = await load($, folder)
    const i = pick(items, a.a, a.aText)
    if (typeof i === 'string') return { deny: i }
    const j = pick(items, a.b, a.bText)
    if (typeof j === 'string') return { deny: j }
    const next = [...items]
    next[i] = items[j] as Item
    next[j] = items[i] as Item
    await save($, folder, next)
    return { result: `Swapped rows ${i + 1} and ${j + 1}.\n\n${listText(next, projectOf(folder), false)}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)

    await read($, redraw) // subscribe so a store write redraws this
    const version = await ownVersion($)
    const folder = await $.session.root()
    const items = await load($, folder)
    const open = items.filter(i => !i.done).length
    const project = folder.split(/[\\/]/).filter(Boolean).pop() ?? folder
    // Paging (see PAGE_SIZE): clamp the saved page to this list's range.
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
    const pageNow = Math.min(Math.max(0, await read($, page)), pages - 1)
    const first = pageNow * PAGE_SIZE
    const shown = items.slice(first, first + PAGE_SIZE)
    const pager =
      items.length > PAGE_SIZE ? (
        <Box gap="sm" alignItems="center">
          {pageNow > 0 && (
            <Button key="pagePrev" label="Prev" onPress={() => void update($, page, () => pageNow - 1)}>
              {'◂ Prev'}
            </Button>
          )}
          <Text dimColor>
            rows {first + 1}–{first + shown.length} of {items.length}
          </Text>
          {pageNow < pages - 1 && (
            <Button key="pageNext" label="Next" onPress={() => void update($, page, () => pageNow + 1)}>
              {'Next ▸'}
            </Button>
          )}
        </Box>
      ) : null

    const toggle = async (id: string) => {
      const list = await load($, folder)
      await save($, folder, list.map(i => (i.id === id ? { ...i, done: !i.done } : i)))
    }
    const remove = async (id: string) => {
      const list = await load($, folder)
      await save($, folder, list.filter(i => i.id !== id))
    }
    const move = async (id: string, delta: number) => {
      const list = await load($, folder)
      const i = list.findIndex(x => x.id === id)
      const j = i + delta
      if (i < 0 || j < 0 || j >= list.length) return
      const next = [...list]
      const a = next[i]
      const b = next[j]
      if (!a || !b) return
      next[i] = b
      next[j] = a
      await save($, folder, next)
    }

    return (
      <Box flexDirection="column">
        {/* Title line: the project on the left, the mod's version right-aligned in
            dim text on the same line, so it costs no extra space. */}
        <Box width="100%" justifyContent="space-between">
          <Text bold>{project}</Text>
          {version ? <Text size="footnote" dimColor>{version}</Text> : null}
        </Box>
        <Text dimColor>
          {open} open{items.length - open > 0 ? ` · ${items.length - open} done` : ''}
        </Text>
        <Text dimColor>─────────────────────────────</Text>

        {items.length === 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>Nothing yet.</Text>
            <Text dimColor>/claude-tasks &lt;text&gt; to add one,</Text>
            <Text dimColor>or just ask Claude to add it.</Text>
          </Box>
        )}

        {/* A row is: number, checkbox, up/down, text, remove, top-aligned so the
            first text line sits level with the checkbox. The number is plain Text
            (the row's position, the same number the list tool reports, so "#4"
            means something), and the checkbox is a real U+2610/U+2611 character
            because the desktop collapses the space in '[ ]' to "[]". */}
        {pager && <Box marginTop={1}>{pager}</Box>}
        {shown.map((item, k) => {
          const n = first + k
          return (
          <Box marginTop={k === 0 ? 1 : 0} width="100%" alignItems="flex-start">
            <Text dimColor>{rowNumber(n, items.length)} </Text>
            <Button plain onPress={() => void toggle(item.id)}>
              {item.done ? '\u2611' : '\u2610'}
            </Button>
            {/* No spacer here: the buttons' own padding is enough between \u2610 and \u25b2\u25bc. */}
            <Button plain dimColor onPress={() => void move(item.id, -1)}>
              {'\u25b2'}
            </Button>
            <Button plain dimColor onPress={() => void move(item.id, 1)}>
              {'\u25bc'}
            </Button>
            {/* The text fills the free width, so every row's ✕ sits in one column at
                the right edge; a long item wraps inside this box and its ✕ stays level
                with the first line. */}
            <Box flexGrow={1} flexShrink={1}>
              <Text dimColor={item.done}> {item.text} </Text>
            </Box>
            <Button plain dimColor onPress={() => void remove(item.id)}>
              {'\u2715'}
            </Button>
          </Box>
          )
        })}
        {pager && <Box marginTop={1}>{pager}</Box>}

        {items.length > 0 && (
          <Box marginTop={1} flexDirection="column">
            <Text dimColor>─────────────────────────────</Text>
            <Text dimColor>☐ tick · ▲▼ reorder · ✕ remove</Text>
          </Box>
        )}
      </Box>
    )
  })
}
