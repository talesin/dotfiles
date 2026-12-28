import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import type { RouterState } from '../types'
import {
  ARGUMENT_HINT,
  describeState,
  initialState,
  isPhaseName,
  isTypedOrigin,
  parseRoute,
  parseState,
  resolve,
  route,
  sameModel,
  statusText,
  transition,
  withRoute,
} from './route'
import type { Signal } from './route'

const ref = { plugin: 'model-router', key: 'state' } as const

// The live copy. $.state is its backup: a hot reload loses this variable and
// /clear wipes $.state, so each survives what the other does not.
let live: RouterState | undefined

// The last main-thread request of the turn in progress, and the models that
// failed in it.
let last: { turnId: string; engineModel: string; sentModel: string } | undefined
let failed = new Set<string>()

// ExitPlanMode was called since the mode last read plan. The mode read next says
// which way it went: still plan is a refusal, anything else an approval.
let exitCalled = false

// The terminal has asked for its status line, so the route goes there and not on
// a pinned line of its own.
let inline = false
// the model Claude Code picked, before routing
let sessionModel: string | undefined

const show = ($: EngineInterface, state: RouterState, options: PluginOptions) =>
  inline ? $.ui.invalidate('ui.render') : $.ui.status(statusText(state, resolve(state, options)))

const current = async ($: EngineInterface) => {
  live ??= parseState((await $.state.get(ref)).value)
  return live
}

const commit = async (
  $: EngineInterface,
  next: RouterState,
  options: PluginOptions,
  force = false,
) => {
  const changed = JSON.stringify(live) !== JSON.stringify(next)
  live = next
  if (changed || force) await $.state.set(ref, next)
  show($, next, options)
}

const advance = async ($: EngineInterface, options: PluginOptions, signal: Signal) => {
  const state = await current($)
  if (!state) return
  const phase = transition(state.phase, signal)
  if (phase !== state.phase) await commit($, { ...state, phase }, options)
}

// The engine holds the permission mode, so no hook payload has to carry it.
const syncMode = async ($: EngineInterface, options: PluginOptions, known?: unknown) => {
  const mode = known ?? (await $.state.get({ plugin: 'engine', key: 'mode' })).value
  if (typeof mode !== 'string') return
  const approvedPlan = exitCalled
  exitCalled = false
  await advance($, options, { kind: 'mode', mode, approvedPlan })
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'route',
      description: 'Send planning, plan-execution and other requests to different models',
      argumentHint: ARGUMENT_HINT,
      immediate: true,
    })

    const saved = parseState((await $.state.get(ref)).value)
    // "on": configured models; any other value is the exec model
    const fromEnv = (await $.env.get('CLAUDE_MODEL_ROUTER'))?.trim()
    // Claude processes this session starts inherit the variable and would be
    // routed too, whatever the saved state says.
    await $.env.set('CLAUDE_MODEL_ROUTER', undefined)
    sessionModel = await $.session.model()

    if (saved) {
      live = saved
      show($, saved, options)
    } else if (fromEnv?.toLowerCase() === 'on') {
      await commit($, { ...initialState(), enabled: true }, options, true)
    } else if (fromEnv) {
      await commit($, { ...initialState(), enabled: true, exec: { model: fromEnv } }, options, true)
    } else {
      await commit($, initialState(), options)
    }
    await syncMode($, options)
    return next(e)
  })

  // No classic.* hooks: a managed settings hook can end that chain above every
  // module, so the events below, which never pass through it, carry the signals.
  on('state.set', { plugin: 'engine', key: 'mode' }, async ($, e, next) => {
    await syncMode($, options, e.value)
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool === 'ExitPlanMode' && e.agentId === undefined) exitCalled = true
    return next(e)
  })

  // A prompt typed while no turn runs ends exec. One typed over a running turn
  // (it carries that turn's id) steers the plan, and one a task notification or a
  // wakeup sent is not typed.
  on('prompt.submit', async ($, e, next) => {
    if (!e.isMeta && e.turnId === undefined && isTypedOrigin(e.origin)) await advance($, options, { kind: 'prompt' })
    return next(e)
  })

  // /clear starts a new session and wipes $.state; live is the copy that survives
  on('session.load', async ($, e, next) => {
    const result = await next(e)
    if (e.id === undefined && live) await $.state.set(ref, live)
    return result
  })

  // raised on the terminal only, so other surfaces keep the pinned line
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const state = await current($)
    if (!state) return next(e)
    if (!inline) {
      inline = true
      $.ui.status(undefined)
    }
    sessionModel ??= await $.session.model()
    const text = withRoute(e.props.text, state, resolve(state, options), sessionModel)
    return next({ ...e, props: { ...e.props, text } })
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      sessionModel = e.model
      // a mode change is also caught here, in case its event was missed
      await syncMode($, options)
    }

    const state = await current($)
    if (!state?.enabled || e.agentId !== undefined) return yield* next(e)

    // Claude Code answers an error by running the step again in the same turn on
    // another model. Sending that retry back to the model that just failed ends
    // the turn, so a model that was sent and then replaced stays unrouted for the
    // rest of the turn.
    if (last?.turnId !== e.turnId) failed = new Set()
    else if (last.engineModel !== e.model) failed.add(last.sentModel)

    const routed = route(state, resolve(state, options), e, failed)
    last = { turnId: e.turnId, engineModel: e.model, sentModel: routed.model }

    if (routed.model === e.model && routed.effort === e.effort) return yield* next(e)
    return yield* next({
      ...e,
      model: routed.model,
      ...(routed.effort !== undefined ? { effort: routed.effort as typeof e.effort } : {}),
    })
  })

  on('command.run', { command: 'route' }, async ($, e) => {
    const state = (await current($)) ?? initialState()
    const parsed = parseRoute(e.args, state)
    if (!parsed.ok) return { text: parsed.message, isTextDisplayOnly: true }

    await commit($, parsed.state, options)
    const phases = resolve(parsed.state, options)
    const lines = [describeState(parsed.state, phases)]

    if (isPhaseName(parsed.action) && !parsed.state.enabled) {
      lines.push('Routing is off. /route on starts it.')
    }
    if (parsed.action === 'on') {
      const session = await $.session.model()
      if (!sameModel(session, phases.exec.model)) {
        lines.push(
          `Subagents without a model of their own still run on the session's model, ${session}, not on ${phases.exec.model}.`,
        )
      }
    }
    return { text: lines.join('\n'), isTextDisplayOnly: true }
  })
}
