import type { Effort, EffortSetting, Phase, PhaseName, RouterState } from '../types'

export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_SETTINGS: readonly EffortSetting[] = ['session', ...EFFORTS]

// Every phase, in the order /route lists them.
export const PHASE_NAMES = ['plan', 'exec', 'base'] as const satisfies readonly PhaseName[]

// Fails to compile when PHASE_NAMES misses a PhaseName.
type AllListed = PhaseName extends (typeof PHASE_NAMES)[number] ? true : never
const phasesListed: AllListed = true
void phasesListed

export const isPhaseName = (value: unknown): value is PhaseName => PHASE_NAMES.some(n => n === value)

export const initialState = (): RouterState => ({
  enabled: false,
  phase: 'base',
  plan: {},
  exec: {},
  base: {},
})

// A phase with every part decided: the session's override, else the option.
export type Resolved = { model: string; effort: EffortSetting }
export type Phases = Record<PhaseName, Resolved>

type Options = Readonly<Record<string, unknown>>

const text = (value: unknown, fallback: string): string => {
  const s = typeof value === 'string' ? value.trim() : ''
  return s === '' ? fallback : s
}

const effortOf = (value: unknown, fallback: EffortSetting): EffortSetting => {
  const s = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return EFFORT_SETTINGS.find(e => e === s) ?? fallback
}

// blank model = "session"; options are <phase>Model and <phase>Effort
const resolvePhase = (name: PhaseName, override: Phase, options: Options): Resolved => ({
  model: text(override.model ?? options[`${name}Model`], 'session'),
  effort: override.effort ?? effortOf(options[`${name}Effort`], 'session'),
})

export const resolve = (state: RouterState, options: Options): Phases => ({
  plan: resolvePhase('plan', state.plan, options),
  exec: resolvePhase('exec', state.exec, options),
  base: resolvePhase('base', state.base, options),
})

// What moves the phase: the permission mode now in force (read from the engine),
// whether ExitPlanMode was called since the mode last read plan, or a prompt a
// person typed while no turn was running.
export type Signal =
  | { kind: 'mode'; mode: string; approvedPlan: boolean }
  | { kind: 'prompt' }

export const transition = (phase: PhaseName, signal: Signal): PhaseName => {
  // a prompt typed while no turn runs ends exec; in plan mode it changes nothing
  if (signal.kind === 'prompt') return phase === 'plan' ? 'plan' : 'base'
  if (signal.mode === 'plan') return 'plan'
  // ExitPlanMode outside plan mode starts nothing
  if (phase === 'plan') return signal.approvedPlan ? 'exec' : 'base'
  return phase
}

// Whether a prompt came from a person. A notification, a scheduled firing, a peer
// session and a plugin's own prompt did not; a continuation the UI sends for the
// person and an origin the engine could not name are not counted as typed.
const TYPED_ORIGINS: readonly string[] = ['composer', 'bridge', 'sdk', 'channel', 'slack-ping']

export const isTypedOrigin = (origin: { kind: string; asUser?: true } | undefined): boolean =>
  origin === undefined || TYPED_ORIGINS.includes(origin.kind) || (origin.kind === 'plugin' && origin.asUser === true)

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

  const target = phases[state.phase]
  const model = target.model === 'session' ? request.model : target.model
  if (failed.has(model)) return unchanged

  return { model, effort: target.effort === 'session' ? request.effort : target.effort }
}

export type Action = 'show' | 'on' | 'off' | PhaseName
export type Parsed =
  | { ok: true; action: Action; state: RouterState }
  | { ok: false; message: string }

export const ARGUMENT_HINT = `[on | off | ${PHASE_NAMES.map(n => `${n} <model> [effort]`).join(' | ')}]`

export const USAGE = [
  `Usage: /route ${ARGUMENT_HINT}`,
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
  if (!isPhaseName(keyword)) return fail(`Unknown word "${first}".`)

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
  const { model, effort } = phases[state.phase]
  const level = effort === 'session' ? '' : ` ${effort}`
  return `route: ${state.phase} · ${shortModel(model)}${level}`
}

// The status line text with the route after the session model it names: on the
// line before the last non-empty one, which is the context bar, or on the only
// line. The route alone when there is no status line text. An arrow names what
// the phase changes: a model other than the session's, then an effort level.
export const withRoute = (
  text: string | null,
  state: RouterState,
  phases: Phases,
  sessionModel: string,
): string | null => {
  if (!state.enabled) return text
  if (text === null) return statusText(state, phases) ?? null
  const lines = text.split('\n')
  const at = Math.max(0, text.replace(/\n+$/, '').split('\n').length - 2)
  const { model, effort } = phases[state.phase]
  const changes = [
    ...(sameModel(model, sessionModel) ? [] : [shortModel(model)]),
    ...(effort === 'session' ? [] : [effort]),
  ]
  const target = changes.length === 0 ? '' : ` → ${changes.join(' ')}`
  return lines.map((line, i) => (i === at ? `${line}${target} · ${state.phase}` : line)).join('\n')
}

export const describeState = (state: RouterState, phases: Phases): string => {
  const line = (name: PhaseName) =>
    `${name.charAt(0).toUpperCase()}${name.slice(1)}: ${phases[name].model}, effort ${phases[name].effort}`
  return [
    `Routing is ${state.enabled ? 'on' : 'off'}.`,
    ...PHASE_NAMES.map(line),
    `Current phase: ${state.phase}.`,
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

// older state saved mode and executing instead of phase; plan wins, as it did there
const savedPhase = (s: Record<string, unknown>): PhaseName | undefined => {
  if (s['phase'] !== undefined) return isPhaseName(s['phase']) ? s['phase'] : undefined
  if (typeof s['mode'] !== 'string') return undefined
  const executing = s['executing'] ?? false
  if (typeof executing !== 'boolean') return undefined
  return s['mode'] === 'plan' ? 'plan' : executing ? 'exec' : 'base'
}

// A value read back from $.state; anything of another shape is declined.
export const parseState = (value: unknown): RouterState | undefined => {
  if (typeof value !== 'object' || value === null) return undefined
  const s = value as Record<string, unknown>
  const phase = savedPhase(s)
  if (typeof s['enabled'] !== 'boolean' || phase === undefined) return undefined
  if (!isPhase(s['plan']) || !isPhase(s['exec'])) return undefined
  // State saved before the base phase existed has no `base`.
  const base = s['base'] ?? {}
  if (!isPhase(base)) return undefined
  return { enabled: s['enabled'], phase, plan: s['plan'], exec: s['exec'], base }
}
