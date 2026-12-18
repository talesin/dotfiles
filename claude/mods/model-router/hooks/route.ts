import type { Effort, EffortSetting, Phase, RouterState } from '../types'

export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_SETTINGS: readonly EffortSetting[] = ['session', ...EFFORTS]

export const initialState = (): RouterState => ({ enabled: false, plan: {}, exec: {}, mode: 'default' })

// A phase with every part decided: the session's override, else the option.
export type Resolved = { model: string; effort: EffortSetting }
export type Phases = { plan: Resolved; exec: Resolved }

type Options = Readonly<Record<string, unknown>>

const text = (value: unknown, fallback: string): string => {
  const s = typeof value === 'string' ? value.trim() : ''
  return s === '' ? fallback : s
}

const effortOf = (value: unknown, fallback: EffortSetting): EffortSetting => {
  const s = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return EFFORT_SETTINGS.find(e => e === s) ?? fallback
}

// A blank model means "session", as an unset effort does.
export const resolve = (state: RouterState, options: Options): Phases => ({
  plan: {
    model: text(state.plan.model ?? options['planModel'], 'session'),
    effort: state.plan.effort ?? effortOf(options['planEffort'], 'session'),
  },
  exec: {
    model: text(state.exec.model ?? options['execModel'], 'session'),
    effort: state.exec.effort ?? effortOf(options['execEffort'], 'session'),
  },
})

export const phaseOf = (state: RouterState): 'plan' | 'exec' => (state.mode === 'plan' ? 'plan' : 'exec')

export type Request = { model: string; effort?: string | number; agentId?: string }
export type Routed = { model: string; effort?: string | number }

// The model and effort to send. The request comes back as it is when routing is
// off, when a subagent made it, or when the target is a model that already
// failed this turn: Claude Code's fallback retry would die on it.
export const route = (
  state: RouterState,
  phases: Phases,
  request: Request,
  failed: ReadonlySet<string> = new Set(),
): Routed => {
  const unchanged = { model: request.model, effort: request.effort }
  if (!state.enabled || request.agentId !== undefined) return unchanged

  const target = phases[phaseOf(state)]
  const model = target.model === 'session' ? request.model : target.model
  if (failed.has(model)) return unchanged

  return { model, effort: target.effort === 'session' ? request.effort : target.effort }
}

export type Action = 'show' | 'on' | 'off' | 'plan' | 'exec'
export type Parsed =
  | { ok: true; action: Action; state: RouterState }
  | { ok: false; message: string }

export const USAGE = [
  'Usage: /route [on | off | plan <model> [effort] | exec <model> [effort]]',
  `Effort: ${EFFORT_SETTINGS.join(', ')}. "session" leaves the model or effort as Claude Code chose it.`,
].join('\n')

const fail = (problem: string): Parsed => ({ ok: false, message: `${problem}\n${USAGE}` })

export const parseRoute = (args: string, state: RouterState): Parsed => {
  const words = args.trim().split(/\s+/).filter(w => w !== '')
  const [first = '', model, effort, ...extra] = words
  const keyword = first.toLowerCase()

  if (words.length === 0) return { ok: true, action: 'show', state }
  if (keyword === 'on' || keyword === 'off') {
    if (words.length > 1) return fail(`"${keyword}" takes no arguments.`)
    return { ok: true, action: keyword, state: { ...state, enabled: keyword === 'on' } }
  }
  if (keyword !== 'plan' && keyword !== 'exec') return fail(`Unknown word "${first}".`)

  if (model === undefined) return fail(`"${keyword}" needs a model.`)
  if (extra.length > 0) return fail(`Extra words after the effort: ${extra.join(' ')}.`)

  let setting: EffortSetting | undefined = state[keyword].effort
  if (effort !== undefined) {
    const found = EFFORT_SETTINGS.find(e => e === effort.toLowerCase())
    if (found === undefined) return fail(`Unknown effort "${effort}".`)
    setting = found
  }
  const phase: Phase = {
    model: model.toLowerCase() === 'session' ? 'session' : model,
    ...(setting !== undefined ? { effort: setting } : {}),
  }
  return { ok: true, action: keyword, state: { ...state, [keyword]: phase } }
}

// claude-fable-5-2 -> fable. A name of another form stays as it is.
export const shortModel = (model: string): string => /^claude-([a-z]+)-\d/.exec(model)?.[1] ?? model

export const statusText = (state: RouterState, phases: Phases): string | undefined => {
  if (!state.enabled) return undefined
  const phase = phaseOf(state)
  return `route: ${phase} · ${shortModel(phases[phase].model)}`
}

export const describeState = (state: RouterState, phases: Phases): string => {
  const line = (name: string, p: Resolved) => `${name}: ${p.model}, effort ${p.effort}`
  return [
    `Routing is ${state.enabled ? 'on' : 'off'}.`,
    line('Plan', phases.plan),
    line('Exec', phases.exec),
    `Current phase: ${phaseOf(state)}.`,
  ].join('\n')
}

// Whether two model names mean the same model, ignoring a [1m] suffix and
// letting an alias such as "sonnet" match an id that contains it. "session"
// names no model of its own, so it matches anything.
export const sameModel = (a: string, b: string): boolean => {
  const clean = (m: string) => m.replace(/\[1m\]$/i, '').toLowerCase()
  const [x, y] = [clean(a), clean(b)]
  if (x === 'session' || y === 'session' || x === y) return true
  const contains = (alias: string, id: string) => !alias.startsWith('claude-') && id.includes(`-${alias}-`)
  return contains(x, y) || contains(y, x)
}

const isPhase = (v: unknown): v is Phase => {
  if (typeof v !== 'object' || v === null) return false
  const p = v as Record<string, unknown>
  return (
    (p['model'] === undefined || typeof p['model'] === 'string') &&
    (p['effort'] === undefined || EFFORT_SETTINGS.some(e => e === p['effort']))
  )
}

// A value read back from $.state; anything of another shape is declined.
export const parseState = (value: unknown): RouterState | undefined => {
  if (typeof value !== 'object' || value === null) return undefined
  const s = value as Record<string, unknown>
  if (typeof s['enabled'] !== 'boolean' || typeof s['mode'] !== 'string') return undefined
  if (!isPhase(s['plan']) || !isPhase(s['exec'])) return undefined
  return { enabled: s['enabled'], plan: s['plan'], exec: s['exec'], mode: s['mode'] }
}
