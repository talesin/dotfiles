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

  const mode = (permission_mode: string, agent_id?: string) =>
    $.classic.PostToolBatch({ tool_calls: [], permission_mode, ...(agent_id ? { agent_id } : {}) })

  return { sent, statuses, envSets, step, route, mode }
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

test('the exec phase gets its model and effort, the plan phase its own', async ($, on) => {
  const { step, route, mode } = await boot($, on)
  await route('on')
  expect(await step()).toMatchObject({ model: 'sonnet', effort: 'medium' })

  await mode('plan')
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2', effort: undefined })

  await mode('default')
  expect(await step()).toMatchObject({ model: 'sonnet', effort: 'medium' })
})

test('"session" leaves a model or an effort alone', async ($, on) => {
  const { step, route } = await boot($, on)
  await route('exec session session')
  await route('on')
  expect(await step({ effort: 'high' })).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5', effort: undefined })
})

test('a blank model counts as "session"', { options: { execModel: '  ' } }, async ($, on) => {
  const { step, route } = await boot($, on)
  await route('on')
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5', effort: 'medium' })
})

test('the mode changing mid-turn routes the next request in the new phase', async ($, on) => {
  const { step, route, mode } = await boot($, on)
  await route('on')
  await mode('plan')
  expect(await step({ turnId: 't1', index: 0 })).toMatchObject({ model: 'claude-fable-5-2' })
  await mode('acceptEdits')
  expect(await step({ turnId: 't1', index: 1 })).toMatchObject({ model: 'sonnet' })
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
  expect(await step()).toMatchObject({ model: 'sonnet' })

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
  const { step, envSets, statuses } = await boot($, on, { env: 'haiku' })
  expect(envSets).toEqual([{ name: 'CLAUDE_MODEL_ROUTER', value: undefined }])
  expect(await step()).toMatchObject({ model: 'haiku', effort: 'medium' })
  expect(statuses.at(-1)).toBe('route: exec · haiku')
})

test('the variable set to "session" routes plan only', async ($, on) => {
  const { step, mode, statuses } = await boot($, on, { env: 'session' })
  expect(await step({ model: 'claude-sonnet-5-5' })).toMatchObject({ model: 'claude-sonnet-5-5' })
  await mode('plan')
  expect(await step({ model: 'claude-sonnet-5-5' })).toMatchObject({ model: 'claude-fable-5-2' })
  expect(statuses.at(-1)).toBe('route: plan · fable')
})

test('a blank variable changes nothing but is still unset', async ($, on) => {
  const { step, envSets } = await boot($, on, { env: '  ' })
  expect(envSets).toHaveLength(1)
  expect(await step()).toMatchObject({ model: 'claude-opus-5-5' })
})

test('/clear keeps routing on and sends the next request as exec', async ($, on) => {
  const { step, route, mode } = await boot($, on)
  await route('on')
  await mode('plan')
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })

  await $.classic.SessionStart({ source: 'clear' })
  expect(await step()).toMatchObject({ model: 'sonnet' })
  // $.state was rewritten, so a later mode change still builds on it.
  await mode('plan')
  expect(await step()).toMatchObject({ model: 'claude-fable-5-2' })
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
  const { step, route, mode } = await boot($, on)
  await route('on')
  await mode('plan')
  await step({ turnId: 't1', index: 0 })
  await step({ turnId: 't1', index: 1, model: 'claude-haiku-5-5' })
  await mode('default')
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
  expect(text).toContain('Current phase: exec.')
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

test('/route on and off', async ($, on) => {
  const { route, statuses } = await boot($, on)
  expect(await route('ON')).toContain('Routing is on.')
  expect(statuses.at(-1)).toBe('route: exec · sonnet')
  expect(await route('off')).toContain('Routing is off.')
  expect(statuses.at(-1)).toBeUndefined()
})

test('bad /route input names the problem and shows the usage', async ($, on) => {
  const { route } = await boot($, on)
  for (const [args, problem] of [
    ['plan', 'needs a model'],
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
  await route('exec my-gateway-model')
  await route('on')
  expect(statuses.at(-1)).toBe('route: exec · my-gateway-model')
  await route('exec session')
  expect(statuses.at(-1)).toBe('route: exec · session')
  await mode('plan')
  expect(statuses.at(-1)).toBe('route: plan · fable')
})

const OPTIONS = { planModel: 'opus', planEffort: 'xhigh', execModel: 'haiku', execEffort: 'low' }

test('options override the defaults', { options: OPTIONS }, async ($, on) => {
  const { step, route, mode } = await boot($, on)
  await route('on')
  expect(await step()).toMatchObject({ model: 'haiku', effort: 'low' })
  await mode('plan')
  expect(await step()).toMatchObject({ model: 'opus', effort: 'xhigh' })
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
