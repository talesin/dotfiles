import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

type Seen = { model: string; effort?: string | number; agentId?: string }

const PRESENTATION = { isFullscreen: false, columns: 80 }

// Stands in for the engine beneath the plugin and records what reaches it.
const boot = async (
  $: Engine,
  on: On,
  opts: { env?: string; sessionModel?: string; start?: boolean } = {},
) => {
  const sent: Seen[] = []
  const statuses: (string | undefined)[] = []
  const envSets: { name: string; value?: string }[] = []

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
  on('classic.SessionStart', () => ({}))
  on('classic.UserPromptSubmit', () => ({}))
  on('classic.PostToolBatch', () => ({}))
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

  const batch = (tools: string[], permission_mode?: string, agent_id?: string) =>
    $.classic.PostToolBatch({
      tool_calls: tools.map((tool_name, i) => ({ tool_name, tool_input: {}, tool_use_id: `toolu_${i}` })),
      ...(permission_mode ? { permission_mode } : {}),
      ...(agent_id ? { agent_id } : {}),
    })

  const mode = (permission_mode: string, agent_id?: string) => batch([], permission_mode, agent_id)

  // ExitPlanMode is not first, so a first-call check would miss it
  const approve = (permission_mode = 'default', agent_id?: string) =>
    batch(['Read', 'ExitPlanMode'], permission_mode, agent_id)

  // plan mode first: ExitPlanMode only runs there
  const enterExec = async (modeAfter = 'default') => {
    await mode('plan')
    await approve(modeAfter)
  }

  const prompt = (permission_mode?: string, agent_id?: string, source?: string) =>
    $.classic.UserPromptSubmit({
      prompt: 'go on',
      ...(permission_mode ? { permission_mode } : {}),
      ...(agent_id ? { agent_id } : {}),
      ...(source ? { source: source as 'user' } : {}),
    })

  const clear = () => $.classic.SessionStart({ source: 'clear' })

  return { sent, statuses, envSets, step, route, mode, approve, enterExec, prompt, clear, batch }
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

  await mode('plan')
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2', effort: undefined })

  await approve('default')
  expect(await step()).toMatchObject({ model: 'sonnet', effort: 'medium' })

  await prompt('default')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5', effort: undefined })
})

test('"session" leaves a model or an effort alone', async ($, on) => {
  const { step, route, enterExec } = await boot($, on)
  // exec defaults to sonnet at medium; an explicit "session" has to beat that
  await route('exec session session')
  await route('on')
  await enterExec()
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
  const { step, route, mode, approve } = await boot($, on)
  await route('on')
  await mode('plan')
  expect(await step({ turnId: 't1', index: 0 })).toMatchObject({ model: 'claude-fable-5-2' })
  await approve('acceptEdits')
  expect(await step({ turnId: 't1', index: 1 })).toMatchObject({ model: 'sonnet' })
})

test('leaving plan mode without ExitPlanMode gives the base phase', async ($, on) => {
  const { step, route, mode } = await boot($, on)
  await route('on')
  await mode('plan')
  await mode('default')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('a refused plan stays in the plan phase', async ($, on) => {
  const { step, route, mode, approve } = await boot($, on)
  await route('on')
  await mode('plan')
  await approve('plan')
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
})

test('a subagent approving a plan starts nothing', async ($, on) => {
  const { step, route, approve } = await boot($, on)
  await route('on')
  await approve('default', 'a1')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('an ExitPlanMode batch outside plan mode starts nothing', async ($, on) => {
  const { step, route, approve } = await boot($, on)
  await route('on')
  await approve('default')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('an ExitPlanMode batch that names no mode starts nothing', async ($, on) => {
  const { step, route, mode, batch } = await boot($, on)
  await route('on')
  await mode('plan')
  await batch(['ExitPlanMode'])
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
})

for (const named of [undefined, 'default', 'acceptEdits']) {
  test(`the exec phase lasts until a typed prompt naming ${named ?? 'no mode'}`, async ($, on) => {
    const { step, route, enterExec, prompt } = await boot($, on)
    await route('on')
    await enterExec('acceptEdits')
    expect(await step()).toMatchObject({ model: 'sonnet' })
    expect(await step({ turnId: 't1', index: 1 })).toMatchObject({ model: 'sonnet' })
    await prompt(named)
    expect(await step({ turnId: 't2' })).toMatchObject({ model: 'claude-opus-5-5' })
  })
}

test('a typed prompt that names plan mode lands in plan, then base once plan mode is left', async ($, on) => {
  const { step, route, enterExec, prompt, mode } = await boot($, on)
  await route('on')
  await enterExec()
  await prompt('plan')
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
  await mode('default')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('a subagent prompt does not end the exec phase', async ($, on) => {
  const { step, route, enterExec, prompt } = await boot($, on)
  await route('on')
  await enterExec()
  await prompt('default', 'a1')
  expect(await step()).toMatchObject({ model: 'sonnet' })
})

for (const source of ['system', 'loop_wakeup', 'schedule_wakeup', 'poll_event']) {
  test(`a ${source} prompt does not end the exec phase, a typed one does`, async ($, on) => {
    const { step, route, enterExec, prompt } = await boot($, on)
    await route('on')
    await enterExec()
    await prompt('default', undefined, source)
    expect(await step()).toMatchObject({ model: 'sonnet' })
    await prompt('default', undefined, 'user')
    expect(await step({ turnId: 't2' })).toMatchObject({ model: 'claude-opus-5-5' })
  })
}

test('planning again during exec, then leaving by hand, gives the base phase', async ($, on) => {
  const { step, route, enterExec, mode } = await boot($, on)
  await route('on')
  await enterExec()
  await mode('plan')
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
  await mode('default')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('the prompt event records the mode too', async ($, on) => {
  const { step, route } = await boot($, on)
  await route('on')
  await $.classic.UserPromptSubmit({ prompt: 'plan it', permission_mode: 'plan' })
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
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

test('events from a subagent do not change the mode', async ($, on) => {
  const { step, route, mode } = await boot($, on)
  await route('on')
  await mode('plan', 'a1')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })

  await mode('plan')
  await $.classic.UserPromptSubmit({ prompt: 'x', permission_mode: 'default', agent_id: 'a1' })
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
})

test('an event with no mode leaves the mode alone', async ($, on) => {
  const { step, route, mode } = await boot($, on)
  await route('on')
  await mode('plan')
  await $.classic.UserPromptSubmit({ prompt: 'x' })
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
})

test('the environment variable turns routing on with that exec model, then is unset', async ($, on) => {
  const { step, envSets, statuses, enterExec } = await boot($, on, { env: 'haiku' })
  expect(envSets).toEqual([{ name: 'CLAUDE_MODEL_ROUTER', value: undefined }])
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
  await enterExec()
  expect(await step()).toMatchObject({ model: 'haiku', effort: 'medium' })
  expect(statuses.at(-1)).toBe('route: exec · haiku')
})

test('the variable set to "on" routes with the configured models', async ($, on) => {
  const { step, mode, approve, statuses } = await boot($, on, { env: 'ON' })
  expect(statuses.at(-1)).toBe('route: base · session')
  await mode('plan')
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
  await approve('default')
  expect(await step()).toMatchObject({ model: 'sonnet', effort: 'medium' })
})

test('the variable set to "session" routes plan only', async ($, on) => {
  const { step, mode, approve, statuses } = await boot($, on, { env: 'session' })
  expect(await step({ model: 'claude-sonnet-5-5' })).toMatchObject({ model: 'claude-sonnet-5-5' })
  await mode('plan')
  expect(await step({ model: 'claude-sonnet-5-5' })).toMatchObject({ model: 'claude-fable-5-2' })
  expect(statuses.at(-1)).toBe('route: plan · fable')
  await approve('default')
  expect(await step({ model: 'claude-sonnet-5-5' })).toMatchObject({ model: 'claude-sonnet-5-5' })
  expect(statuses.at(-1)).toBe('route: exec · session')
})

test('a blank variable changes nothing but is still unset', async ($, on) => {
  const { step, envSets } = await boot($, on, { env: '  ' })
  expect(envSets).toHaveLength(1)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('a clear made in plan mode starts exec, and the next typed prompt ends it', async ($, on) => {
  const { step, route, mode, prompt, clear, statuses } = await boot($, on)
  await route('on')
  await mode('plan')
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })

  await clear()
  expect(await step()).toMatchObject({ model: 'sonnet' })
  expect(statuses.at(-1)).toBe('route: exec · sonnet')
  await prompt('default')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
  expect(statuses.at(-1)).toBe('route: base · session')
  await mode('plan')
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
})

test('a clear after a plan approval keeps exec', async ($, on) => {
  const { step, route, enterExec, clear } = await boot($, on)
  await route('on')
  await enterExec()
  await clear()
  expect(await step()).toMatchObject({ model: 'sonnet' })
})

test('the phase is saved to $.state when it changes, and a clear saves it again', async ($, on) => {
  const writes: { phase?: string }[] = []
  // the harness skips a hook that returns no { value }
  on('state.set', (_, e) => {
    writes.push(e.value as { phase?: string })
    return { value: { isSet: true as const, version: writes.length } }
  })
  const { route, enterExec, clear } = await boot($, on)
  await route('on')
  await enterExec()
  expect(writes.at(-1)).toMatchObject({ phase: 'exec' })

  writes.length = 0
  await clear()
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ phase: 'exec' })
})

test('the phase is tracked while routing is off', async ($, on) => {
  const { step, route, enterExec } = await boot($, on)
  await enterExec()
  await route('on')
  expect(await step()).toMatchObject({ model: 'sonnet' })
})

test('a clear outside plan mode sends the next request as base', async ($, on) => {
  const { step, route } = await boot($, on)
  await route('on')
  await $.classic.SessionStart({ source: 'clear' })
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('a compact during exec keeps exec', async ($, on) => {
  const { step, route, enterExec } = await boot($, on)
  await route('on')
  await enterExec()
  await $.classic.SessionStart({ source: 'compact' })
  expect(await step()).toMatchObject({ model: 'sonnet' })
})

test('a compact in plan mode keeps the mode', async ($, on) => {
  const { step, route, mode } = await boot($, on)
  await route('on')
  await mode('plan')
  await $.classic.SessionStart({ source: 'compact' })
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
})

test('a start-up event before session.start does nothing', async ($, on) => {
  const { step } = await boot($, on, { start: false })
  await $.classic.SessionStart({ source: 'startup' })
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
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
  expect(statuses.at(-1)).toBe('route: plan · opus')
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
  expect(statuses.at(-1)).toBe('route: exec · sonnet')
})

// state from the version that saved `mode` and `executing` in place of `phase`
for (const [name, saved, model] of [
  ['executing outside plan mode is exec', { mode: 'default', executing: true }, 'sonnet'],
  ['executing in plan mode is plan', { mode: 'plan', executing: true }, 'claude-fable-5-2'],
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
  await mode('plan')
  expect(await step({ turnId: 't1', index: 0 })).toMatchObject({ model: 'claude-fable-5-2' })
  // Claude Code retried on another model after the routed one failed.
  expect(await step({ turnId: 't1', index: 1, model: 'claude-haiku-5-5' })).toMatchObject({
    model: 'claude-haiku-5-5',
  })
  expect(await step({ turnId: 't2', index: 0 })).toMatchObject({ model: 'claude-fable-5-2' })
})

test('a phase change after a fallback still routes', async ($, on) => {
  const { step, route, mode, approve } = await boot($, on)
  await route('on')
  await mode('plan')
  await step({ turnId: 't1', index: 0 })
  await step({ turnId: 't1', index: 1, model: 'claude-haiku-5-5' })
  await approve('default')
  expect(await step({ turnId: 't1', index: 2, model: 'claude-haiku-5-5' })).toMatchObject({
    model: 'sonnet',
  })
})

test('/route with no words shows the state', async ($, on) => {
  const { route } = await boot($, on)
  const text = await route('')
  expect(text).toContain('Routing is off.')
  expect(text).toContain('Plan: claude-fable-5-2, effort session')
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
  const { route, statuses, mode } = await boot($, on)
  await route('base my-gateway-model')
  await route('on')
  expect(statuses.at(-1)).toBe('route: base · my-gateway-model')
  await route('base session')
  expect(statuses.at(-1)).toBe('route: base · session')
  await mode('plan')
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
  await mode('plan')
  expect(await step()).toMatchObject({ model: 'opus', effort: 'xhigh' })
  await approve('default')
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
