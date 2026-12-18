import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import type { RouterState } from '../types'
import {
  describeState,
  initialState,
  parseRoute,
  parseState,
  resolve,
  route,
  sameModel,
  statusText,
} from './route'

const ref = { plugin: 'model-router', key: 'state' } as const

// The live copy. $.state is its backup: a hot reload loses this variable and
// /clear wipes $.state, so each survives what the other does not.
let live: RouterState | undefined

// The last main-thread request of the turn in progress, and the models that
// failed in it.
let last: { turnId: string; engineModel: string; sentModel: string } | undefined
let failed = new Set<string>()

const show = ($: EngineInterface, state: RouterState, options: PluginOptions) =>
  $.ui.status(statusText(state, resolve(state, options)))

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

const recordMode = async (
  $: EngineInterface,
  mode: string | undefined,
  agentId: string | undefined,
  options: PluginOptions,
) => {
  if (agentId !== undefined || !mode) return
  const state = await current($)
  if (state && state.mode !== mode) await commit($, { ...state, mode }, options)
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'route',
      description: 'Send planning and execution requests to different models',
      argumentHint: '[on | off | plan <model> [effort] | exec <model> [effort]]',
      immediate: true,
    })

    const saved = parseState((await $.state.get(ref)).value)
    const fromEnv = (await $.env.get('CLAUDE_MODEL_ROUTER'))?.trim()
    // Claude processes this session starts inherit the variable and would be
    // routed too, whatever the saved state says.
    await $.env.set('CLAUDE_MODEL_ROUTER', undefined)

    if (saved) {
      live = saved
      show($, saved, options)
    } else if (fromEnv) {
      await commit($, { ...initialState(), enabled: true, exec: { model: fromEnv } }, options, true)
    } else {
      await commit($, initialState(), options)
    }
    return next(e)
  })

  // /clear and the plan-approval option that clears context wipe $.state
  // without firing session.start, and the first request after the latter has no
  // prompt event to say the mode changed, so a clear also resets the mode.
  // Startup fires before session.start, when there is nothing to keep yet.
  on('classic.SessionStart', async ($, e, next) => {
    if (e.source !== 'startup' && live) {
      await commit($, e.source === 'clear' ? { ...live, mode: 'default' } : live, options, true)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.UserPromptSubmit', async ($, e, next) => {
    await recordMode($, e.permission_mode, e.agent_id, options)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Carries the mode a plan approval, EnterPlanMode or Shift+Tab changed before
  // the next request is built.
  on('classic.PostToolBatch', async ($, e, next) => {
    await recordMode($, e.permission_mode, e.agent_id, options)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.step', async function* ($, e, next) {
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

    if ((parsed.action === 'plan' || parsed.action === 'exec') && !parsed.state.enabled) {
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
