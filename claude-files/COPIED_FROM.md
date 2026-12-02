Based on https://github.com/data-goblin/claude-code-filetree v0.2.24 by Kurt Buhler (MIT; his LICENSE is kept unchanged in this folder).

Changes in this version: renamed (plugin claude-files, command /claude-files); a multi-root tree (any file Claude reads or writes outside the known roots adds a sensible root, and /claude-files add <path> pins one); hover tooltips on every header icon; the open command's terminal-only layout checks apply only when the session has no desktop surface; and the two classic hooks a built-in Anthropic plugin intercepts are left out.
