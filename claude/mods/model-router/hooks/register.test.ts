import type { On, PromptOrigin, RenderElement } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

type Seen = { model: string; effort?: string | number; agentId?: string }

const PRESENTATION = { isFullscreen: false, columns: 80 }
const MODE = { plan: 'plan', normal: 'default', edits: 'acceptEdits' }

// Stands in for the engine beneath the plugin and records what reaches it.
const boot = async (
  $: Engine,
  on: On,
  opts: { env?: string; sessionModel?: string; start?: boolean; mode?: unknown } = {},
) => {
  const sent: Seen[] = []
  const statuses: (string | undefined)[] = []
  const lines: (string | null)[] = []
  const envSets: { name: string; value?: string }[] = []
  // what the engine reports as the permission mode
  let engineMode: unknown = opts.mode ?? MODE.normal

  on('command.register', () => ({ value: { command: 'route' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.get', (_, e) => ({
    value: e.name === 'CLAUDE_MODEL_ROUTER' ? opts.env : undefined,
  }))
  on('env.set', (_, e) => {
    envSets.push(e)
    return { value: {} }
  })
  on('ui.status', (_, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })
  // the status line text that reaches the engine
  on('ui.render', { component: 'StatusLine' }, ($, e) => {
    lines.push(e.props.text)
    const { Text } = $.ui.resolve(e)
    return h(Text, {}, e.props.text ?? '') as RenderElement
  })
  on('state.get', { plugin: 'engine', key: 'mode' }, () => ({
    value: { value: engineMode as string, version: 1 },
  }))
  on('tool.call', () => ({ result: {} }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  // nothing beneath binds a session here, so the swap is refused after the plugin has seen it
  on('session.load', () => ({ skip: 'no session in the test' }))
  on('session.model', () => ({ value: opts.sessionModel ?? 'claude-opus-5-5' }))
  on('turn.step', async function* (_, e) {
    sent.push({ model: e.model, effort: e.effort, agentId: e.agentId })
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn' as const,
      usage: null,
    }
  })

  if (opts.start !== false) {
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  }

  const step = async (
    request: { turnId?: string; index?: number; model?: string; effort?: 'low' | 'high'; agentId?: string } = {},
  ) => {
    for await (const _ of $.turn.step({
      turnId: request.turnId ?? 't1',
      index: request.index ?? 0,
      model: request.model ?? 'claude-opus-5-5',
      messageCount: 1,
      ...(request.effort ? { effort: request.effort } : {}),
      ...(request.agentId ? { agentId: request.agentId } : {}),
    })) {
      // Only what reaches the engine matters.
    }
    return sent.at(-1)
  }

  const route = async (args: string) =>
    (
      await $.command.run({
        command: 'route',
        args,
        origin: { kind: 'composer' },
        presentation: PRESENTATION,
      })
    ).text ?? ''

  // the next request or event reads it
  const mode = (named: string) => {
    engineMode = named
  }

  const exitPlan = (agentId?: string) =>
    $.tool.call({ tool: 'ExitPlanMode', ...(agentId ? { agentId } : {}) })

  // a request in plan mode comes first, as ExitPlanMode only runs there; the last
  // one stands in for the mode event the engine raises when the mode changes
  const approve = async (after = MODE.normal) => {
    mode(MODE.plan)
    await step({ turnId: 'approval' })
    await exitPlan()
    mode(after)
    await step({ turnId: 'approval' })
  }

  // turnId: the turn that was running when the prompt was typed
  const prompt = (origin: PromptOrigin = { kind: 'composer' }, isMeta = false, turnId?: string) =>
    $.prompt.submit({
      text: 'go on',
      wait: false,
      origin,
      ...(isMeta ? { isMeta: true as const } : {}),
      ...(turnId ? { turnId } : {}),
    })

  const newSession = (id?: string) => $.session.load(id ? { id } : {})

  const render = (text: string | null) =>
    $.ui.mount({
      plugin: 'model-router',
      surface: 'terminal',
      component: 'StatusLine',
      props: { text, isManaged: false, isWorking: false, maxRows: 5, columns: 80 },
    })

  return { sent, statuses, lines, render, envSets, step, route, mode, exitPlan, approve, prompt, newSession }
}

test('routing off leaves requests as they are', async ($, on) => {
  const { step } = await boot($, on)
  expect(await step()).toEqual({ model: 'claude-opus-5-5', effort: undefined, agentId: undefined })
  expect(await step({ effort: 'high' })).toEqual({
    model: 'claude-opus-5-5',
    effort: 'high',
    agentId: undefined,
  })
})

test('each phase gets its own model and effort', async ($, on) => {
  const { step, route, mode, approve, prompt } = await boot($, on)
  await route('on')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5', effort: undefined })

  mode(MODE.plan)
  expect(await step()).toMatchObject({ model: 'fable', effort: undefined })

  await approve()
  expect(await step()).toMatchObject({ model: 'sonnet', effort: 'medium' })

  await prompt()
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5', effort: undefined })
})

test('"session" leaves a model or an effort alone', async ($, on) => {
  const { step, route, approve } = await boot($, on)
  // exec defaults to sonnet at medium; an explicit "session" has to beat that
  await route('exec session session')
  await route('on')
  await approve()
  expect(await step({ effort: 'high' })).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
  expect(await step({ turnId: 't2' })).toMatchObject({ model: 'claude-opus-5-5', effort: undefined })
})

test(
  'a blank model counts as "session", and the effort still applies',
  { options: { baseModel: '  ', baseEffort: 'high' } },
  async ($, on) => {
    const { step, route } = await boot($, on)
    await route('on')
    expect(await step()).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
  },
)

test('the mode changing mid-turn routes the next request in the new phase', async ($, on) => {
  const { step, route, mode, exitPlan } = await boot($, on)
  await route('on')
  mode(MODE.plan)
  expect(await step({ turnId: 't1', index: 0 })).toMatchObject({ model: 'fable' })
  await exitPlan()
  mode(MODE.edits)
  expect(await step({ turnId: 't1', index: 1 })).toMatchObject({ model: 'sonnet' })
})

test('a session that starts in plan mode starts in the plan phase', async ($, on) => {
  const { step, statuses } = await boot($, on, { env: 'on', mode: MODE.plan })
  expect(statuses.at(-1)).toBe('route: plan · fable')
  expect(await step()).toMatchObject({ model: 'fable' })
})

test('leaving plan mode without ExitPlanMode gives the base phase', async ($, on) => {
  const { step, route, mode } = await boot($, on)
  await route('on')
  mode(MODE.plan)
  await step()
  mode(MODE.normal)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('a refused plan stays in the plan phase, and a later hand-off is not an approval', async ($, on) => {
  const { step, route, mode, exitPlan } = await boot($, on)
  await route('on')
  mode(MODE.plan)
  await step()
  await exitPlan()
  expect(await step()).toMatchObject({ model: 'fable' })
  mode(MODE.normal)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('a subagent calling ExitPlanMode starts nothing', async ($, on) => {
  const { step, route, mode, exitPlan } = await boot($, on)
  await route('on')
  mode(MODE.plan)
  await step()
  await exitPlan('a1')
  mode(MODE.normal)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('ExitPlanMode outside plan mode starts nothing, now or at the next plan mode', async ($, on) => {
  const { step, route, mode, exitPlan } = await boot($, on)
  await route('on')
  await exitPlan()
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
  mode(MODE.plan)
  await step()
  mode(MODE.normal)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('a prompt typed while a turn runs keeps the exec phase, and one typed after it ends it', async ($, on) => {
  const { step, route, approve, prompt } = await boot($, on)
  await route('on')
  await approve()
  await prompt({ kind: 'composer' }, false, 'approval')
  expect(await step({ turnId: 'approval', index: 2 })).toMatchObject({ model: 'sonnet' })
  await prompt()
  expect(await step({ turnId: 't2' })).toMatchObject({ model: 'claude-opus-5-5' })
})

for (const origin of [{ kind: 'composer' }, { kind: 'bridge' }, { kind: 'sdk' }] as const) {
  test(`the exec phase lasts until a prompt from ${origin.kind}`, async ($, on) => {
    const { step, route, approve, prompt } = await boot($, on)
    await route('on')
    await approve(MODE.edits)
    expect(await step()).toMatchObject({ model: 'sonnet' })
    expect(await step({ turnId: 't1', index: 1 })).toMatchObject({ model: 'sonnet' })
    await prompt(origin)
    expect(await step({ turnId: 't2' })).toMatchObject({ model: 'claude-opus-5-5' })
  })
}

for (const origin of [
  { kind: 'task-notification' },
  { kind: 'scheduled-trigger' },
  { kind: 'peer' },
  { kind: 'auto-continuation' },
  { kind: 'plugin', name: 'other' },
] as const) {
  test(`a prompt from ${origin.kind} does not end the exec phase, a typed one does`, async ($, on) => {
    const { step, route, approve, prompt } = await boot($, on)
    await route('on')
    await approve()
    await prompt(origin)
    expect(await step()).toMatchObject({ model: 'sonnet' })
    await prompt()
    expect(await step({ turnId: 't2' })).toMatchObject({ model: 'claude-opus-5-5' })
  })
}

test('a prompt flagged as not typed does not end the exec phase', async ($, on) => {
  const { step, route, approve, prompt } = await boot($, on)
  await route('on')
  await approve()
  await prompt({ kind: 'composer' }, true)
  expect(await step()).toMatchObject({ model: 'sonnet' })
})

test('a typed prompt in plan mode keeps the plan phase', async ($, on) => {
  const { step, route, mode, prompt } = await boot($, on)
  await route('on')
  mode(MODE.plan)
  await step()
  await prompt()
  expect(await step()).toMatchObject({ model: 'fable' })
})

test('planning again during exec, then leaving by hand, gives the base phase', async ($, on) => {
  const { step, route, approve, mode } = await boot($, on)
  await route('on')
  await approve()
  mode(MODE.plan)
  expect(await step()).toMatchObject({ model: 'fable' })
  mode(MODE.normal)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('subagent requests are not routed', async ($, on) => {
  const { step, route } = await boot($, on)
  await route('on')
  expect(await step({ agentId: 'a1', effort: 'low' })).toEqual({
    model: 'claude-opus-5-5',
    effort: 'low',
    agentId: 'a1',
  })
})

test('a subagent request does not read the mode', async ($, on) => {
  const { step, route, mode, statuses } = await boot($, on)
  await route('on')
  mode(MODE.plan)
  expect(await step({ agentId: 'a1' })).toMatchObject({ model: 'claude-opus-5-5' })
  expect(statuses.at(-1)).toBe('route: base · session')
  expect(await step()).toMatchObject({ model: 'fable' })
})

test('an engine mode that is not a string is ignored', async ($, on) => {
  const { step, route } = await boot($, on, { mode: 3 })
  await route('on')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('the environment variable turns routing on with that exec model, then is unset', async ($, on) => {
  const { step, envSets, statuses, approve } = await boot($, on, { env: 'haiku' })
  expect(envSets).toEqual([{ name: 'CLAUDE_MODEL_ROUTER', value: undefined }])
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
  await approve()
  expect(await step()).toMatchObject({ model: 'haiku', effort: 'medium' })
  expect(statuses.at(-1)).toBe('route: exec · haiku medium')
})

test('the variable set to "on" routes with the configured models', async ($, on) => {
  const { step, mode, approve, statuses } = await boot($, on, { env: 'ON' })
  expect(statuses.at(-1)).toBe('route: base · session')
  mode(MODE.plan)
  expect(await step()).toMatchObject({ model: 'fable' })
  await approve()
  expect(await step()).toMatchObject({ model: 'sonnet', effort: 'medium' })
})

test('the variable set to "session" routes plan only', async ($, on) => {
  const { step, mode, approve, statuses } = await boot($, on, { env: 'session' })
  expect(await step({ model: 'claude-sonnet-5-5' })).toMatchObject({ model: 'claude-sonnet-5-5' })
  mode(MODE.plan)
  expect(await step({ model: 'claude-sonnet-5-5' })).toMatchObject({ model: 'fable' })
  expect(statuses.at(-1)).toBe('route: plan · fable')
  await approve()
  expect(await step({ model: 'claude-sonnet-5-5' })).toMatchObject({ model: 'claude-sonnet-5-5' })
  expect(statuses.at(-1)).toBe('route: exec · session medium')
})

test('a blank variable changes nothing but is still unset', async ($, on) => {
  const { step, envSets } = await boot($, on, { env: '  ' })
  expect(envSets).toHaveLength(1)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('a new session after a plan approval keeps exec until a typed prompt', async ($, on) => {
  const { step, route, approve, prompt, newSession, statuses } = await boot($, on)
  await route('on')
  await approve()
  await newSession()
  expect(await step()).toMatchObject({ model: 'sonnet' })
  expect(statuses.at(-1)).toBe('route: exec · sonnet medium')
  await prompt()
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
  expect(statuses.at(-1)).toBe('route: base · session')
})

test('the phase is saved to $.state when it changes, and a new session saves it again', async ($, on) => {
  const writes: { phase?: string }[] = []
  // the harness skips a hook that returns no { value }
  on('state.set', (_, e) => {
    writes.push(e.value as { phase?: string })
    return { value: { isSet: true as const, version: writes.length } }
  })
  const { route, approve, step, newSession } = await boot($, on)
  await route('on')
  await approve()
  await step()
  expect(writes.at(-1)).toMatchObject({ phase: 'exec' })

  writes.length = 0
  await newSession()
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ phase: 'exec' })
})

test('loading a saved session by id does not overwrite its state', async ($, on) => {
  const writes: unknown[] = []
  on('state.set', (_, e) => {
    writes.push(e.value)
    return { value: { isSet: true as const, version: writes.length } }
  })
  const { route, newSession } = await boot($, on)
  await route('on')
  writes.length = 0
  await newSession('earlier')
  expect(writes).toEqual([])
})

test('the phase is tracked while routing is off', async ($, on) => {
  const { step, route, approve } = await boot($, on)
  await approve()
  await step()
  await route('on')
  expect(await step()).toMatchObject({ model: 'sonnet' })
})

test('saved state is restored', async ($, on) => {
  on('state.get', () => ({
    value: {
      value: {
        enabled: true,
        plan: { model: 'opus', effort: 'max' },
        exec: { model: 'haiku' },
        mode: 'plan',
      },
      version: 1,
    },
  }))
  const { step, statuses } = await boot($, on)
  expect(await step()).toMatchObject({ model: 'opus', effort: 'max' })
  expect(statuses.at(-1)).toBe('route: plan · opus max')
})

test('saved state from before the base phase gets its defaults', async ($, on) => {
  on('state.get', () => ({
    value: { value: { enabled: true, plan: {}, exec: {}, mode: 'default' }, version: 1 },
  }))
  const { step, route } = await boot($, on)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
  expect(await route('')).toContain('Base: session, effort session')
})

test('a saved phase is restored', async ($, on) => {
  on('state.get', () => ({
    value: { value: { enabled: true, phase: 'exec', plan: {}, exec: {}, base: {} }, version: 1 },
  }))
  const { step, statuses } = await boot($, on)
  expect(await step()).toMatchObject({ model: 'sonnet', effort: 'medium' })
  expect(statuses.at(-1)).toBe('route: exec · sonnet medium')
})

// state from the version that saved `mode` and `executing` in place of `phase`
for (const [name, saved, model] of [
  ['executing outside plan mode is exec', { mode: 'default', executing: true }, 'sonnet'],
  ['executing in plan mode is plan', { mode: 'plan', executing: true }, 'fable'],
  ['not executing is base', { mode: 'acceptEdits', executing: false }, 'claude-opus-5-5'],
] as const) {
  test(`saved state with mode and executing: ${name}`, async ($, on) => {
    on('state.get', () => ({
      value: { value: { enabled: true, plan: {}, exec: {}, base: {}, ...saved }, version: 1 },
    }))
    const { step } = await boot($, on)
    expect(await step()).toMatchObject({ model })
  })
}

for (const [name, saved] of [
  ['a base of the wrong shape', { base: 3, phase: 'exec' }],
  ['a phase that is not one', { phase: 'bogus' }],
  ['an executing flag that is not a boolean', { mode: 'default', executing: 'yes' }],
  ['neither a phase nor a mode', {}],
] as const) {
  test(`saved state with ${name} is declined`, async ($, on) => {
    on('state.get', () => ({
      value: { value: { enabled: true, plan: {}, exec: {}, ...saved }, version: 1 },
    }))
    const { step } = await boot($, on)
    expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
  })
}

test('malformed saved state is declined', async ($, on) => {
  on('state.get', () => ({ value: { value: { enabled: 'yes', plan: 3 }, version: 1 } }))
  const { step } = await boot($, on)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('saved state outranks the environment variable, which is still unset', async ($, on) => {
  on('state.get', () => ({
    value: { value: { enabled: false, plan: {}, exec: {}, mode: 'default' }, version: 1 },
  }))
  const { step, envSets } = await boot($, on, { env: 'haiku' })
  expect(envSets).toHaveLength(1)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('a fallback in the same turn is left alone, and the next turn routes again', async ($, on) => {
  const { step, route, mode } = await boot($, on)
  await route('on')
  mode(MODE.plan)
  expect(await step({ turnId: 't1', index: 0 })).toMatchObject({ model: 'fable' })
  // Claude Code retried on another model after the routed one failed.
  expect(await step({ turnId: 't1', index: 1, model: 'claude-haiku-5-5' })).toMatchObject({
    model: 'claude-haiku-5-5',
  })
  expect(await step({ turnId: 't2', index: 0 })).toMatchObject({ model: 'fable' })
})

test('a phase change after a fallback still routes', async ($, on) => {
  const { step, route, mode, exitPlan } = await boot($, on)
  await route('on')
  mode(MODE.plan)
  await step({ turnId: 't1', index: 0 })
  await step({ turnId: 't1', index: 1, model: 'claude-haiku-5-5' })
  await exitPlan()
  mode(MODE.normal)
  expect(await step({ turnId: 't1', index: 2, model: 'claude-haiku-5-5' })).toMatchObject({
    model: 'sonnet',
  })
})

test('/route with no words shows the state', async ($, on) => {
  const { route } = await boot($, on)
  const text = await route('')
  expect(text).toContain('Routing is off.')
  expect(text).toContain('Plan: fable, effort session')
  expect(text).toContain('Exec: sonnet, effort medium')
  expect(text).toContain('Base: session, effort session')
  expect(text).toContain('Current phase: base.')
})

test('/route sets a phase without turning routing on', async ($, on) => {
  const { route, step } = await boot($, on)
  const text = await route('  PLAN   opus   HIGH ')
  expect(text).toContain('Plan: opus, effort high')
  expect(text).toContain('Routing is off. /route on starts it.')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('an omitted effort keeps the current one', async ($, on) => {
  const { route } = await boot($, on)
  await route('exec haiku low')
  expect(await route('exec sonnet')).toContain('Exec: sonnet, effort low')
})

test('/route base sets the base phase', async ($, on) => {
  const { route, step } = await boot($, on)
  expect(await route('base haiku low')).toContain('Base: haiku, effort low')
  await route('on')
  expect(await step()).toMatchObject({ model: 'haiku', effort: 'low' })
})

test('/route on and off', async ($, on) => {
  const { route, statuses } = await boot($, on)
  expect(await route('ON')).toContain('Routing is on.')
  expect(statuses.at(-1)).toBe('route: base · session')
  expect(await route('off')).toContain('Routing is off.')
  expect(statuses.at(-1)).toBeUndefined()
})

test('bad /route input names the problem and shows the usage', async ($, on) => {
  const { route } = await boot($, on)
  for (const [args, problem] of [
    ['plan', 'needs a model'],
    ['base', 'needs a model'],
    ['exec opus loud', 'Unknown effort "loud"'],
    ['exec opus high extra', 'Extra words'],
    ['on now', 'takes no arguments'],
    ['frobnicate', 'Unknown word "frobnicate"'],
  ] as const) {
    const text = await route(args)
    expect(text).toContain(problem)
    expect(text).toContain('Usage: /route')
  }
})

test('the status shortens ids and keeps other names', async ($, on) => {
  const { route, statuses, mode, step } = await boot($, on)
  await route('base my-gateway-model')
  await route('on')
  expect(statuses.at(-1)).toBe('route: base · my-gateway-model')
  await route('base session')
  expect(statuses.at(-1)).toBe('route: base · session')
  mode(MODE.plan)
  await step()
  expect(statuses.at(-1)).toBe('route: plan · fable')
})

const OPTIONS = {
  planModel: 'opus',
  planEffort: 'xhigh',
  execModel: 'haiku',
  execEffort: 'low',
  baseModel: 'sonnet',
  baseEffort: 'high',
}

test('options override the defaults', { options: OPTIONS }, async ($, on) => {
  const { step, route, mode, approve } = await boot($, on)
  await route('on')
  expect(await step()).toMatchObject({ model: 'sonnet', effort: 'high' })
  mode(MODE.plan)
  expect(await step()).toMatchObject({ model: 'opus', effort: 'xhigh' })
  await approve()
  expect(await step()).toMatchObject({ model: 'haiku', effort: 'low' })
})

test('/route on tells when subagents run on another model', async ($, on) => {
  const { route } = await boot($, on, { sessionModel: 'claude-opus-5-5[1m]' })
  const text = await route('on')
  expect(text).toContain('Subagents without a model of their own')
  expect(text).toContain('claude-opus-5-5[1m]')
})

test('/route on is quiet when the session already runs the exec model', async ($, on) => {
  const { route } = await boot($, on, { sessionModel: 'claude-sonnet-5-5[1m]' })
  expect(await route('on')).not.toContain('Subagents')
})

test('/route on is quiet when the exec model is "session"', async ($, on) => {
  const { route } = await boot($, on)
  await route('exec session')
  expect(await route('on')).not.toContain('Subagents')
})

const LINE = 'PRIMARY ~/x (main)  Opus 5.5\ncontext 10%'

test('the exec phase goes on line 1 of the status line', async ($, on) => {
  const { route, approve, render, lines } = await boot($, on)
  await route('on')
  await approve()
  const ui = await render(LINE)
  expect(lines.at(-1)).toBe('PRIMARY ~/x (main)  Opus 5.5 → sonnet medium · exec\ncontext 10%')
  await ui.unmount()
})

test('the first render clears the pinned line, and phase changes redraw the status line', async ($, on) => {
  const { route, approve, render, lines, statuses } = await boot($, on)
  await route('on')
  expect(statuses.at(-1)).toBe('route: base · session')
  const ui = await render(LINE)
  expect(statuses.at(-1)).toBeUndefined()
  const pinned = statuses.length

  await approve()
  await ui.find({ type: 'Text' })
  expect(lines.at(-1)).toBe('PRIMARY ~/x (main)  Opus 5.5 → sonnet medium · exec\ncontext 10%')
  expect(statuses).toHaveLength(pinned)
  await ui.unmount()
})

test('a main-thread request on another model changes what the line compares with', async ($, on) => {
  const { route, approve, step, render, lines } = await boot($, on)
  await route('on')
  await approve()
  await step({ turnId: 't2', model: 'claude-sonnet-5-5' })
  await step({ turnId: 't3', agentId: 'a1', model: 'claude-haiku-5-5' })
  const ui = await render('Sonnet 5.5')
  expect(lines.at(-1)).toBe('Sonnet 5.5 → medium · exec')
  await ui.unmount()
})

test('with no status line drawn, the pinned line follows the phase', async ($, on) => {
  const { route, approve, statuses, lines } = await boot($, on)
  await route('on')
  await approve()
  expect(statuses.at(-1)).toBe('route: exec · sonnet medium')
  expect(lines).toEqual([])
})
