# Files (`claude-files`)

A file tree beside the chat that shows what Claude is doing and where: files shimmer as
Claude reads and writes them, git status shows per file, and every folder the session
works in becomes a root of its own.

Based on [claude-code-filetree](https://github.com/data-goblin/claude-code-filetree)
v0.2.24 by Kurt Buhler (MIT); see [COPIED_FROM.md](COPIED_FROM.md) for what changed. His
original license and acknowledgements are kept in this folder.

## What it shows

- **A multi-root tree.** The session's working folder is the main root. Any file Claude reads
  or writes outside the known roots adds a sensible root for it (the shallowest folder that
  isn't your home folder or a disk root), and the file flashes in it. Each root is a
  collapsible section row; double-click one to make it the main root.
- **What Claude touches:** reads and searches shimmer **purple**, writes **orange**, commits
  **green**. Collapsed folders open to show the file, and the tree scrolls to it (see
  Settings).
- **Git status** per file and folder in colour, with lines changed (`+N` `-N`) on modified
  files and file counts on folders; branch, upstream and ahead/behind in the header. Git
  actions Claude runs (commit, push, pull, checkout, merge, PRs) show as a status at the
  bottom of the pane.
- **Search** across the tree, including folders you haven't opened.
- **Sizes:** the `Σ` header button swaps the date column for sizes; folders show their disk
  usage, worked out in the background.
- **Hover tooltips** on every header icon.
- Click to select, arrow keys to move, double-click a file to open it in its default app.
  The selected file is passed to Claude as context with your next prompt.

Git status, branch and search cover the main root; the other roots show files, sizes and
activity.

## Commands

| Command | Does |
|---|---|
| `/claude-files` | Opens the tree on the working folder (it follows the folder if it changes) |
| `/claude-files <path>` | Opens the tree on another folder, pinned |
| `/claude-files add <path>` | Pins `<path>` as an extra root |
| `/claude-files drop <path>` | Removes an extra root (the main root stays) |

In the terminal the tree shows in the right sidebar, which needs the fullscreen layout
(`/tui fullscreen`) and at least 110 columns. The desktop app has no such limit.

## Settings

Settings appear wherever your Claude Code shows plugin settings (`/config` in the terminal).

| Setting | Values | Effect |
|---|---|---|
| **Claude activity** | `reads and writes` (default), `writes`, `reads`, `none` | Which of Claude's file activity shimmers. Git status and the status line always show. |
| **Follow Claude** | `on` (default), `off` | `on` scrolls the tree to what Claude reads, writes or commits; `off` leaves the view where you put it (highlights still show). |
| **Right column** | `date` (default), `size` | What the right column shows when a session starts; the `Σ` button toggles it. |
| **Glyphs** | `auto` (default), `nerd`, `plain` | Icon set: `auto` uses Nerd Font icons when one is installed (plain Unicode in the desktop app). |

## Requirements

- `git` for git status; the tree works without it.
- Outside Windows it uses the standard `find`, `du` and `uname` tools; on Windows it walks
  folders itself.

## What it runs

Only local, read-only commands: `git status`, `diff`, `diff-tree`, `ls-files` and
`rev-parse` in the main root, plus file listing and folder sizing. No network calls.

## License

MIT: [LICENSE](LICENSE) (the original author's).
