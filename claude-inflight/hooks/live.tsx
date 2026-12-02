/**
 * In Flight's shimmer: one line of text with a bright band sweeping across it,
 * drawn on the surface by a `Client` (the same technique as the Files mod's
 * rows.tsx). The 90 ms tick lives here, on the drawing surface, so the
 * animation never redraws the hooks module or any other pane (a needless
 * redraw flickers other panes' charts on desktop). Shown only while a session
 * is working; idle lines stay plain Text.
 */
import type { ClientModule } from 'claude-code'

export type LiveProps = { text: string; bold?: boolean; palette: string[] }
type Local = { phase: number }

const TICK_MS = 90

/** The colour of character i: palette[0] is the base, palette[3] the band's centre. */
function shimmer(i: number, phase: number, len: number, palette: string[]): string {
  const band = ((phase * 1.6) % (len + 8)) - 4
  const d = Math.abs(i - band)
  return palette[d < 0.8 ? 3 : d < 1.8 ? 2 : d < 2.8 ? 1 : 0] ?? palette[0] ?? '#22c55e'
}

const Live: ClientModule<LiveProps, Local> = (props, surface) => {
  const { Text } = surface.elements
  if (surface.state === undefined) {
    // Start the tick once, while the state is still unset (the API's rule).
    surface.setState({ phase: 0 })
    surface.every(TICK_MS, () => {
      const cur = surface.state
      if (cur) surface.setState({ phase: cur.phase + 1 })
    })
  }
  const phase = surface.state?.phase ?? 0
  const chars = [...props.text]
  return (
    <Text bold={props.bold}>
      {chars.map((ch, i) => (
        <Text color={shimmer(i, phase, chars.length, props.palette)}>{ch}</Text>
      ))}
    </Text>
  )
}

export default Live
