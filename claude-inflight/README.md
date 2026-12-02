# In Flight (`claude-inflight`)

A live view of what this session is working on and roughly how long is left, so on a long
job you can tell at a glance whether you're minutes, hours or days away, and what's
waiting on you.

## The pane

It opens when a session starts (see Settings) and shows the session you're in:

- **Time left (estimate)**, added up from the open items, and scaled to Claude's track
  record once 5 or more items have been timed.
- **Now line:** `● working · turn running 4 min · last: Edit report.ts` (with a green
  shimmer while it works), or `⏸ turn finished 2 min ago - waiting for your reply`, or
  `? no activity for 30 min - may be stuck`.
- **Tree age, last activity, agents running**, and **N waiting on you** in bold.
- `⚠ tree is behind` when work has gone on 15+ minutes past the last report.
- `estimates vs actual: 1.4× long here (N) · 1.2× across all sessions (N)`, once 3 items have
  been timed.
- The work tree itself, in sections: **progress** (each item done / running / to do /
  blocked, with an estimate), **waiting on you**, **waiting on others**.
- No tree yet? The app's own checklist shows instead.

## How it gets its information

- **The `report` tool** (always loaded): Claude sends its whole work tree, with honest
  min/max estimates, when a longer job starts, when an item changes status, when something
  new waits on you, and at least every 15 minutes. Each report replaces the last one.
- **A reminder:** after 15 minutes of work with no fresh report, one line on Claude's next
  tool result asks for one (at most every 15 minutes, never on a subagent's calls).
- **Automatic facts:** the app's checklist, running agents, turn start and end, and the last
  tool used.
- **Refused or dropped:** reports from agents (their slice would replace the session's tree),
  and "later" sections. Parked work belongs on a to-do list, such as the
  [Task List](../claude-tasks/) mod.

## Pop-ups from every session

When **any** session adds a "waiting on you" item, the session on screen shows a pop-up
("Reporting_AI is waiting on you: approve the send step"), so you notice even when that
session is in the background. After a reload or restart it seeds silently first, so old
items never replay.

## Estimates that learn

Each estimated item is timed from the first report showing it running to the first showing
it done. Claude is told its track record with every report, so its next estimates can be
truer. Timing is by the item's text, so Claude keeps an item's wording the same until it's
done and puts progress in the item's note.

## Commands

| Command | Does |
|---|---|
| `/claude-inflight` | Opens the pane |
| `/claude-inflight text` | Prints this session's tree as text |
| `/claude-inflight all` | Prints every session on this machine |

## Settings

| Setting | Values | Effect |
|---|---|---|
| **Open at start** | `on` (default), `off` | `on` opens the pane when a session starts; `off` opens it only when you ask |

Settings appear wherever your Claude Code shows plugin settings (`/config` in the terminal).

## Keep it reported (optional)

The `report` tool already tells Claude when to use it. To make the habit explicit, add a line
like this to your `CLAUDE.md`:

```text
On any multi-step job likely to run past ~15 minutes, keep In Flight reported: the whole tree
with honest min/max estimates and anything waiting on me.
```

## Data

One small JSON file per session in `~/.claude/claude-inflight/`, written only by that
session, so sessions never overwrite each other. Nothing leaves your machine.
