declare module 'claude-code' {
  interface PluginState {
    'claude-tasks': {
      /** Bumped after every $.store write, purely to redraw the pane.
       *  $.store writes do NOT redraw on their own; $.state writes do. */
      redraw: number
      /** Which 40-row page of the list the pane shows (0 = first). */
      page: number
    }
  }
}

export {}
