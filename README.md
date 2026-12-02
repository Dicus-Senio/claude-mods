# claude-mods

Three Claude Code mods that keep you oriented while Claude works: what's left to do,
what's happening right now, and where in your files it's happening.

| Mod | What it gives you | Opens with |
|---|---|---|
| [**Task List**](claude-tasks/) (`claude-tasks`) | One to-do list per project, in a pane beside the chat. Claude adds, reads, rewords, ticks and reorders items as you talk; you do the same with a click. | Opens at session start; `/claude-tasks` |
| [**In Flight**](claude-inflight/) (`claude-inflight`) | A live view of the session's work: each step with an estimate, what's running now, and what's waiting on you, with a pop-up when any session needs you. | Opens at session start (setting); `/claude-inflight` |
| [**Files**](claude-files/) (`claude-files`) | A multi-root file tree that lights up as Claude reads and writes, with git status per file. | `/claude-files` |

Each mod is independent: install one, two or all three.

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
