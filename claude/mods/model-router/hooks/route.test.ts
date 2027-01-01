import { expect, test } from 'claude-code/testing'

import type { PhaseName } from '../types'
import { PHASE_NAMES, initialState, isTypedOrigin, resolve, transition, withRoute } from './route'
import type { Signal } from './route'

type Row = [phase: PhaseName, signal: Signal, expected: PhaseName]

const mode = (named: string, approvedPlan = false): Signal => ({ kind: 'mode', mode: named, approvedPlan })
const prompt: Signal = { kind: 'prompt' }

const rows: Row[] = [
  // a mode of plan wins from every phase, ExitPlanMode called or not
  ['base', mode('plan'), 'plan'],
  ['exec', mode('plan'), 'plan'],
  ['plan', mode('plan'), 'plan'],
  // a refused plan leaves the mode at plan
  ['plan', mode('plan', true), 'plan'],
  ['base', mode('plan', true), 'plan'],
  // approval: plan mode left after ExitPlanMode was called
  ['plan', mode('default', true), 'exec'],
  ['plan', mode('acceptEdits', true), 'exec'],
  // plan mode left by hand
  ['plan', mode('default'), 'base'],
  ['plan', mode('acceptEdits'), 'base'],
  // ExitPlanMode outside plan mode starts nothing
  ['base', mode('default', true), 'base'],
  ['exec', mode('default', true), 'exec'],
  // other mode changes leave exec and base alone
  ['base', mode('default'), 'base'],
  ['base', mode('acceptEdits'), 'base'],
  ['exec', mode('default'), 'exec'],
  ['exec', mode('acceptEdits'), 'exec'],
  // a typed prompt ends exec, and in plan mode changes nothing
  ['exec', prompt, 'base'],
  ['base', prompt, 'base'],
  ['plan', prompt, 'plan'],
]

for (const [phase, signal, expected] of rows) {
  test(`${phase} + ${JSON.stringify(signal)} -> ${expected}`, () => {
    expect(transition(phase, signal)).toBe(expected)
  })
}

test('every phase has a row that leaves it and one that reaches it', () => {
  for (const name of PHASE_NAMES) {
    expect(rows.some(([from, , to]) => from === name && to !== name), `from ${name}`).toBe(true)
    expect(rows.some(([from, , to]) => to === name && from !== name), `to ${name}`).toBe(true)
  }
})

const origins: [origin: Parameters<typeof isTypedOrigin>[0], typed: boolean][] = [
  [{ kind: 'composer' }, true],
  [{ kind: 'bridge' }, true],
  [{ kind: 'sdk' }, true],
  [{ kind: 'channel' }, true],
  [{ kind: 'slack-ping' }, true],
  [{ kind: 'plugin', asUser: true }, true],
  [undefined, true],
  [{ kind: 'plugin' }, false],
  [{ kind: 'task-notification' }, false],
  [{ kind: 'scheduled-trigger' }, false],
  [{ kind: 'peer' }, false],
  [{ kind: 'peer-send-message' }, false],
  [{ kind: 'projects-relay' }, false],
  [{ kind: 'coordinator' }, false],
  [{ kind: 'observer' }, false],
  [{ kind: 'observer-activity' }, false],
  [{ kind: 'auto-continuation' }, false],
  [{ kind: 'unclassified' }, false],
]

for (const [origin, typed] of origins) {
  test(`a prompt from ${origin ? JSON.stringify(origin) : 'no origin'} ${typed ? 'is' : 'is not'} typed`, () => {
    expect(isTypedOrigin(origin)).toBe(typed)
  })
}

const SESSION = 'claude-opus-5-5[1m]'
const TEXT = 'PRIMARY ~/x  Opus 5.5'

const lines: [name: string, exec: string, enabled: boolean, text: string | null, expected: string | null][] = [
  ['another model', 'sonnet', true, TEXT, `${TEXT} → sonnet · exec`],
  ['another model by id', 'claude-haiku-5-5', true, TEXT, `${TEXT} → haiku · exec`],
  ['a "session" target', 'session', true, TEXT, `${TEXT} · exec`],
  ["the session's model", 'opus', true, TEXT, `${TEXT} · exec`],
  ['routing off', 'sonnet', false, TEXT, TEXT],
  ['routing off and no text', 'sonnet', false, null, null],
  ['no text', 'sonnet', true, null, 'route: exec · sonnet'],
  ['two lines', 'sonnet', true, `${TEXT}\ncontext 10%`, `${TEXT} → sonnet · exec\ncontext 10%`],
  ['three lines', 'sonnet', true, `PRIMARY ~/x\n${TEXT}\ncontext 10%`, `PRIMARY ~/x\n${TEXT} → sonnet · exec\ncontext 10%`],
  ['two lines and a trailing newline', 'sonnet', true, `${TEXT}\ncontext 10%\n`, `${TEXT} → sonnet · exec\ncontext 10%\n`],
]

for (const [name, model, enabled, text, expected] of lines) {
  test(`the status line with ${name}`, () => {
    const state = { ...initialState(), enabled, phase: 'exec' as const, exec: { model } }
    expect(withRoute(text, state, resolve(state, {}), SESSION)).toBe(expected)
  })
}

const withEffort: [name: string, exec: string, text: string | null, expected: string][] = [
  ['another model', 'sonnet', TEXT, `${TEXT} → sonnet medium · exec`],
  ["the session's model", 'opus', TEXT, `${TEXT} → medium · exec`],
  ['a "session" target', 'session', TEXT, `${TEXT} → medium · exec`],
  ['no text', 'sonnet', null, 'route: exec · sonnet medium'],
]

for (const [name, model, text, expected] of withEffort) {
  test(`the status line with an effort and ${name}`, () => {
    const state = { ...initialState(), enabled: true, phase: 'exec' as const, exec: { model, effort: 'medium' as const } }
    expect(withRoute(text, state, resolve(state, {}), SESSION)).toBe(expected)
  })
}
