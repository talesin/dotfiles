import { expect, test } from 'claude-code/testing'

const PROPS = {
  id: 'a1',
  type: 'Explore',
  name: 'Explore',
  description: 'Find config files',
  kind: 'local_agent',
  status: 'running',
  taskStatus: 'running',
  label: 'Find config files',
  startTime: 0,
  cwd: '/tmp',
  tokenCount: 0,
  tokenSamples: [] as number[],
  hasRow: true,
  rowIds: ['a1'] as string[],
  isHidden: false,
} as const

const CASES = [
  ['a two-part version', 'claude-opus-5-5', 'opus 5.5', '#c04fd0'],
  ['a one-part version', 'claude-fable-5', 'fable 5', '#e07b39'],
  ['a dated id', 'claude-haiku-4-5-20251001', 'haiku 4.5', '#2e9e5b'],
  ['a dated one-part version', 'claude-sonnet-4-20250514', 'sonnet 4', '#3b82f6'],
  ['an unknown family', 'claude-novel-6', 'novel 6', undefined],
  ['an unrecognized id', 'my-gateway-model', 'my-gateway-model', undefined],
] as const

const mountRow = (surface: 'terminal' | 'desktop', props: { model?: string; isHidden?: boolean }) =>
  ({
    plugin: 'agent-model',
    surface,
    component: 'AgentRow',
    props: { ...PROPS, ...props },
  }) as const

for (const surface of ['terminal', 'desktop'] as const) {
  for (const [name, model, text, color] of CASES) {
    test(`${surface}: ${name} is tagged "${text}"`, async $ => {
      const ui = await $.ui.mount(mountRow(surface, { model }))
      const tag = await ui.find({ type: 'Text', text })
      expect(tag?.text).toBe(text)
      expect(tag?.props.color).toBe(color)
      await ui.unmount()
    })
  }

  test(`${surface}: the label reaches Claude Code's row unchanged`, async ($, on) => {
    const labels: string[] = []
    on('ui.render', { component: 'AgentRow' }, (_, e, next) => {
      labels.push(e.props.label)
      return next(e)
    })
    const ui = await $.ui.mount(mountRow(surface, { model: 'claude-opus-5-5' }))
    expect(labels.at(-1)).toBe('Find config files')
    await ui.unmount()
  })

  test(`${surface}: a row without a model gets no tag`, async $ => {
    const ui = await $.ui.mount(mountRow(surface, {}))
    expect(await ui.find({ type: 'Text' })).toBeUndefined()
    await ui.unmount()
  })

  test(`${surface}: a hidden row gets no tag`, async $ => {
    const ui = await $.ui.mount(mountRow(surface, { model: 'claude-opus-5-5', isHidden: true }))
    expect(await ui.find({ type: 'Text' })).toBeUndefined()
    await ui.unmount()
  })
}
