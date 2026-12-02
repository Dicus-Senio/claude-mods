/**
 * Task List: one to-do list per project, in a pane beside the chat.
 *
 * Claude adds, reads, rewords, ticks, removes and reorders items through six
 * tools (add, list, update, remove, move, swap); you do the same in the pane.
 * /claude-tasks opens it; /claude-tasks <text> adds an item.
 *
 * WHY KEYED BY THE WORKING DIRECTORY, NOT BY SESSION
 * One project per session is the convention, so keying on the working directory
 * means the list follows the PROJECT: resume a session, or open a fresh one in
 * the same folder tomorrow, and the same items are there. A session id would
 * strand them the moment the session ended.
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

const keyFor = (cwd: string) => `items:${cwd}`

/* A row's number, right-aligned with FIGURE SPACEs (U+2007, digit width, never
   collapsed the way plain spaces are) so 1-9 line up with 10+. */
const rowNumber = (n: number, total: number): string =>
  String(n + 1).padStart(String(total).length, ' ')

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase()

const projectOf = (cwd: string): string => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd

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

async function load($: any, cwd: string): Promise<Item[]> {
  const raw = await $.store.get(keyFor(cwd))
  return Array.isArray(raw) ? (raw as Item[]) : []
}

async function save($: any, cwd: string, items: Item[]) {
  await $.store.set(keyFor(cwd), items)
  await update($, redraw, n => n + 1)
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
        'duplicates of what you already added this session.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The action item, one short line.' },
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
        'Name the row by number and its current text from your last list read.',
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

    const cwd = await $.session.cwd()
    const items = await load($, cwd)
    await save($, cwd, [...items, { id: String(Date.now()), text, done: false }])

    return { text: `Added: ${text}` }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    // The tool's own arguments are spread onto `e` itself — ToolCallReserved
    // (tool, tool_use_id, consent) sits BESIDE them, not wrapping them. Reading
    // e.tool_input here silently produced "needs some text" on valid input.
    const text = String((e as any).text ?? '').trim()
    if (!text) return { deny: 'An action item needs some text.' }

    const cwd = await $.session.cwd()
    const items = await load($, cwd)
    const item: Item = { id: String(Date.now()), text, done: false }
    await save($, cwd, [...items, item])

    // A tool result must be text (string or content blocks): a raw object makes
    // the engine reject the reply AFTER the save has already committed.
    return {
      result: `Added: ${text} (${items.filter(i => !i.done).length + 1} open)`,
    }
  })

  on('tool.call', { tool: LIST_TOOL }, async ($, e) => {
    const cwd = await $.session.cwd()
    // A tool result must be text, never a raw object.
    return { result: listText(await load($, cwd), projectOf(cwd), (e as any).includeDone === true) }
  })

  on('tool.call', { tool: UPDATE_TOOL }, async ($, e) => {
    const a = e as any
    const cwd = await $.session.cwd()
    const items = await load($, cwd)
    const i = pick(items, a.number, a.currentText)
    if (typeof i === 'string') return { deny: i }
    const newText = typeof a.newText === 'string' ? a.newText.trim() : ''
    const hasDone = typeof a.done === 'boolean'
    if (!newText && !hasDone) return { deny: 'Nothing to change: give newText and/or done.' }
    const old = items[i] as Item
    const next = items.map((it, k) => (k === i ? { ...it, text: newText || it.text, done: hasDone ? a.done : it.done } : it))
    await save($, cwd, next)
    const what = [newText && `reworded to "${newText}"`, hasDone && (a.done ? 'ticked off' : 'reopened')].filter(Boolean).join(' and ')
    return { result: `Row ${i + 1} ("${old.text}") ${what}.\n\n${listText(next, projectOf(cwd), false)}` }
  })

  on('tool.call', { tool: REMOVE_TOOL }, async ($, e) => {
    const a = e as any
    const cwd = await $.session.cwd()
    const items = await load($, cwd)
    const i = pick(items, a.number, a.currentText)
    if (typeof i === 'string') return { deny: i }
    const old = items[i] as Item
    const next = items.filter((_, k) => k !== i)
    await save($, cwd, next)
    return { result: `Removed row ${i + 1}: "${old.text}".\n\n${listText(next, projectOf(cwd), false)}` }
  })

  on('tool.call', { tool: MOVE_TOOL }, async ($, e) => {
    const a = e as any
    const cwd = await $.session.cwd()
    const items = await load($, cwd)
    const i = pick(items, a.number, a.currentText)
    if (typeof i === 'string') return { deny: i }
    const to = Math.min(items.length, Math.max(1, Math.round(Number(a.to)) || 1)) - 1
    const next = [...items]
    const [it] = next.splice(i, 1)
    next.splice(to, 0, it as Item)
    await save($, cwd, next)
    return { result: `Moved "${(it as Item).text}" from row ${i + 1} to row ${to + 1}.\n\n${listText(next, projectOf(cwd), false)}` }
  })

  on('tool.call', { tool: SWAP_TOOL }, async ($, e) => {
    const a = e as any
    const cwd = await $.session.cwd()
    const items = await load($, cwd)
    const i = pick(items, a.a, a.aText)
    if (typeof i === 'string') return { deny: i }
    const j = pick(items, a.b, a.bText)
    if (typeof j === 'string') return { deny: j }
    const next = [...items]
    next[i] = items[j] as Item
    next[j] = items[i] as Item
    await save($, cwd, next)
    return { result: `Swapped rows ${i + 1} and ${j + 1}.\n\n${listText(next, projectOf(cwd), false)}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)

    await read($, redraw) // subscribe so a store write redraws this
    const version = await ownVersion($)
    const cwd = await $.session.cwd()
    const items = await load($, cwd)
    const open = items.filter(i => !i.done).length
    const project = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd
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
      const list = await load($, cwd)
      await save($, cwd, list.map(i => (i.id === id ? { ...i, done: !i.done } : i)))
    }
    const remove = async (id: string) => {
      const list = await load($, cwd)
      await save($, cwd, list.filter(i => i.id !== id))
    }
    const move = async (id: string, delta: number) => {
      const list = await load($, cwd)
      const i = list.findIndex(x => x.id === id)
      const j = i + delta
      if (i < 0 || j < 0 || j >= list.length) return
      const next = [...list]
      const a = next[i]
      const b = next[j]
      if (!a || !b) return
      next[i] = b
      next[j] = a
      await save($, cwd, next)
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
