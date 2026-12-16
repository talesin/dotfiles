import type { Register } from 'claude-code'

// Mid-tones that stay readable on light and dark backgrounds.
const FAMILY_COLORS: Record<string, string> = {
  haiku: '#2e9e5b',
  sonnet: '#3b82f6',
  opus: '#c04fd0',
  fable: '#e07b39',
}

// claude-opus-5-5 -> "opus 5.5" in the opus color. A trailing date is dropped,
// and an id in any other form is shown as is, without a color.
const modelTag = (id: string): { text: string; color?: string } => {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id)
  if (!m) return { text: id }
  const [, family = '', major, minor] = m
  return {
    text: `${family} ${major}${minor ? `.${minor}` : ''}`,
    color: FAMILY_COLORS[family],
  }
}

// The tag goes before Claude Code's own row so that a long description cannot
// push it off the edge. Only the row shrinks when the width runs out, so the tag
// is never cut.
export const register: Register = on => {
  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    const { model } = e.props
    const row = await next(e)
    // An empty body hides the row, as isHidden does.
    if (!model || e.props.isHidden || e.props.body === '') return row

    const { Box, Text } = $.ui.resolve(e)
    const { text, color } = modelTag(model)
    return (
      <Box gap="sm">
        <Box flexShrink={0}>
          {color ? <Text color={color} bold>{text}</Text> : <Text bold>{text}</Text>}
        </Box>
        {row}
      </Box>
    )
  })
}
