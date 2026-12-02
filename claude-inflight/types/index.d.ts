declare module 'claude-code' {
  interface PluginState {
    'claude-inflight': {
      /** Bumped by the 60 s poll ONLY when a session file changed (or every
       *  5 min, so "N min ago" never goes stale): the pane's one redraw trigger. */
      tick: number
      /** Session key (usage.startedAt) -> folded in the pane. */
      collapsed: Record<string, boolean>
      /** Also list sessions idle 3+ days. */
      showOld: boolean
    }
  }
}

export {}
