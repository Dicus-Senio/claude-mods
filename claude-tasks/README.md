# Task List (`claude-tasks`)

One to-do list per project, in a pane beside the chat, shared by you and Claude.

Claude adds items the moment something is agreed, deferred or left for later, reads the
list when it starts work or decides what's next, and changes items when you ask. You tick,
reorder and remove items with a click. It's the same list on both sides: whatever you change
in the pane, Claude sees on its next read.

## The pane

The pane opens when a session starts, titled with the project folder.

```text
MyProject_AI
3 open · 1 done
─────────────────────────────
 1 ☐ ▲▼ Decide on the export format ✕
 2 ☐ ▲▼ Ask the vendor for the API key ✕
 3 ☑ ▲▼ Fix the date filter ✕
 4 ☐ ▲▼ Write the release note ✕
```

- **☐ / ☑** ticks an item off or reopens it.
- **▲▼** moves it up or down: the order is your priority order, and Claude reads it that way.
- **✕** removes it.
- The **number** is the row's position, the same number Claude uses ("#2"), so you can say
  "move 4 above 2" or "swap 1 and 3".
- Long lists show 40 rows a page with **Prev / Next**. Row numbers stay real positions.

## Commands

| Command | Does |
|---|---|
| `/claude-tasks` | Opens the pane |
| `/claude-tasks <text>` | Adds an item without involving Claude |

## What Claude can do

Seven tools, always loaded so Claude knows when to use them:

| Tool | Use |
|---|---|
| `add` | Adds one item. Used whenever something is agreed, deferred, parked or waiting on you, so nothing lives only in the chat. Can also put an item on another project's list (below). |
| `list` | Reads the list in your order. Used when starting work, choosing what's next, and before adding (no duplicates). |
| `update` | Rewords an item and/or ticks or reopens it, when you ask. |
| `remove` | Deletes an item, only when you ask. |
| `move` | Moves an item to a position ("move 5 above 2"), when you ask. |
| `swap` | Swaps two items ("swap 2 and 5"), when you ask. |
| `change_many` | Ticks, reopens, rewords or removes a whole batch in one call, when you ask ("clean up the list"), with a short reply. |

**Safety check:** every change names the row by its number and its current text. If you
reordered or edited the list since Claude last read it, the change is refused with nothing
touched, and Claude re-reads first. A stale number can never change the wrong item.
A batch is all or nothing: if one row no longer matches, none of it is applied.

**Another project's list:** say "put this on the OtherProject list" and Claude adds it there
from the session you're in. It can only add, never change or remove, and only to a project
that already has a list, so a misspelt name is refused.

## How it's keyed

The list belongs to the **project folder** (the folder the session is set to, even while Claude steps into a subfolder), not to the
session. Open a new session in the same folder tomorrow and the same list is there.

## Make it your one list (optional)

The tools already tell Claude when to use them. To make the habit explicit, add a line like
this to your `CLAUDE.md`:

```text
The Task List pane is my one master to-do list per project: anything agreed, deferred or
left for later goes there with the Task List's add tool, never only in chat.
```

## Data

Stored by Claude Code in its plugin storage (`~/.claude/plugins/store/`), one entry per
project folder. Nothing leaves your machine.
