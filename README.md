# claude-mods

Three Claude Code mods that keep you oriented while Claude works: what's left to do,
what's happening right now, and where in your files it's happening.

| Mod | What it gives you | Opens with |
|---|---|---|
| [**Task List**](claude-tasks/) (`claude-tasks`) | One to-do list per project, in a pane beside the chat. Claude adds, reads, rewords, ticks and reorders items as you talk; you do the same with a click. | Opens at session start; `/claude-tasks` |
| [**In Flight**](claude-inflight/) (`claude-inflight`) | A live view of the session's work: each step with an estimate, what's running now, and what's waiting on you, with a pop-up when any session needs you. | Opens at session start (setting); `/claude-inflight` |
| [**Files**](claude-files/) (`claude-files`) | A multi-root file tree that lights up as Claude reads and writes, with git status per file. | Opens at session start; `/claude-files` |

Each mod is independent: install one, two or all three. Each pane shows its version in
small text at the right end of its title line (for example `v1.2.0`), which is handy when
helping someone else. The three mods always share one version number: any release bumps
all three together.

> **Not made by Anthropic.** These are independent community mods, written by
> Kurt Dicus. "Claude" and "Claude Code" are Anthropic's names for its products;
> the `claude-` prefix only says what these mods are for.

## Install

The repo is a plugin marketplace. Add it once, then install the mods you want.

In the **Claude desktop app**: open `/plugin`, choose **+ Add → Add marketplace**, enter
`Dicus-Senio/claude-mods`, then install each mod from the list.

In a **Claude Code session** (terminal or app):

```text
/plugin marketplace add Dicus-Senio/claude-mods
/plugin install claude-tasks@claude-mods
/plugin install claude-inflight@claude-mods
/plugin install claude-files@claude-mods
```

Mods load when a session starts, so start a new session (or restart the app) after installing.

## Tab order

The panes open as tabs in the order the mods load, and you can't drag them. Two ways to
choose the order:

- **When installing:** install the mods in the order you want the tabs, for example the
  Task List first.
- **Afterwards, just ask Claude.** Paste this into any session, with your own order:

  ```text
  Put my claude-mods tabs in this order: Task List, In Flight, Files.
  Follow "Tab order: instructions for Claude" in the claude-mods README
  (~/.claude/plugins/marketplaces/claude-mods/README.md, or
  https://github.com/Dicus-Senio/claude-mods/blob/main/README.md).
  ```

### Tab order: instructions for Claude

Use these steps when the user asks for a tab order. They change one setting; nothing is
installed or deleted.

1. **Why the order is what it is.** No mod API sets tab order, and tabs can't be dragged.
   Each mod opens its pane when a session starts, so tabs appear in **plugin load order**:
   first any plugins listed in the `CLAUDE_CODE_PLUGIN_DIRS` environment value (in that
   list's order), then the entries of `enabledPlugins` in `settings.json`, **in the order
   they appear in the file**. `/plugin install` adds entries in install order.
2. **Find the entries.** Open the user's `~/.claude/settings.json` (on Windows
   `%USERPROFILE%\.claude\settings.json`) and find `enabledPlugins`. The mods appear as
   `"claude-tasks@claude-mods"` (Task List), `"claude-inflight@claude-mods"` (In Flight) and
   `"claude-files@claude-mods"` (Files). If one isn't there, it was installed for a single
   project: look in that project's `.claude/settings.json` instead, reorder within that
   file the same way, and tell the user these steps can't change the order between
   user-wide and project-only mods.
3. **Back up first:** copy `settings.json` to `settings.json.bak` beside it.
4. **Reorder only those keys.** Edit the file as text, moving the `"<name>@claude-mods": …`
   lines (usually `true`) into the requested order, keeping their values. Change nothing else: keep every other key, value and
   comma exactly as they were. Then re-read the file and confirm it still parses as JSON
   and the same entries are present.
5. **Explain what can't move.** Any plugin loaded through `CLAUDE_CODE_PLUGIN_DIRS`
   always opens before every `enabledPlugins` entry; to move one of those, reorder that
   environment value instead (and note it needs a full restart too). A pane that opens
   later than startup (some mods wait for the window) lands after all of these.
6. **Tell the user to restart fully** (quit the app, including from the system tray, and
   reopen it); a plugin reload alone may not re-open the panes in the new order. Then ask
   them to confirm the tab order. If anything looks wrong, restore `settings.json.bak`.

A mod runs with your own permissions, like any plugin. Every line is in this repo, with no
network calls and nothing sent anywhere: read it before you install, as you should with any mod.

## Requirements

- **Claude Code with mod support.** Built and type-checked against 2.1.308; older builds may lack
  pieces these mods use.
- **Files** shows git status only where `git` is installed; the tree works without it.
- Built and used daily on **Windows 11 in the Claude desktop app**. The code is written to run
  on macOS, Linux and in the terminal too, but those are tested less, so reports are welcome.

## Where your data lives

Nothing leaves your machine.

| Mod | Stored in |
|---|---|
| Task List | Claude Code's own plugin storage (`~/.claude/plugins/store/`), one list per project folder |
| In Flight | One small file per session in `~/.claude/claude-inflight/` |
| Files | Nothing kept between sessions |

## Credits

**Files** is based on [claude-code-filetree](https://github.com/data-goblin/claude-code-filetree)
by Kurt Buhler (MIT). Its original license and acknowledgements are kept in `claude-files/`.

## License

[MIT](LICENSE). Files keeps its original author's MIT license as well.
