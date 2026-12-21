import { expect, test } from 'claude-code/testing'

import type { PhaseName } from '../types'
import { PHASE_NAMES, transition } from './route'
import type { Signal } from './route'

type Row = [phase: PhaseName, signal: Signal, expected: PhaseName]

const prompt = (typed: boolean, mode?: string): Signal => ({ kind: 'prompt', typed, ...(mode ? { mode } : {}) })
const batch = (approvedPlan: boolean, mode?: string): Signal => ({
  kind: 'batch',
  approvedPlan,
  ...(mode ? { mode } : {}),
})
const clear: Signal = { kind: 'clear' }

const rows: Row[] = [
  // a mode of plan wins from every phase, on every event type
  ['base', batch(false, 'plan'), 'plan'],
  ['exec', batch(false, 'plan'), 'plan'],
  ['plan', batch(true, 'plan'), 'plan'],
  ['base', prompt(true, 'plan'), 'plan'],
  ['exec', prompt(false, 'plan'), 'plan'],
  // an event with no mode leaves plan alone
  ['plan', batch(false), 'plan'],
  ['plan', prompt(true), 'plan'],
  ['plan', prompt(false), 'plan'],
  // approval: only a plan that was being made and whose mode has moved on
  ['plan', batch(true, 'default'), 'exec'],
  ['plan', batch(true, 'acceptEdits'), 'exec'],
  ['base', batch(true, 'default'), 'base'],
  ['exec', batch(true, 'default'), 'exec'],
  ['plan', batch(true), 'plan'],
  // leaving plan mode by hand
  ['plan', batch(false, 'default'), 'base'],
  ['plan', batch(false, 'acceptEdits'), 'base'],
  ['plan', prompt(false, 'default'), 'base'],
  // other batches change nothing
  ['base', batch(false, 'default'), 'base'],
  ['exec', batch(false, 'acceptEdits'), 'exec'],
  ['exec', batch(false), 'exec'],
  // a typed prompt ends exec, whatever mode it names or none
  ['exec', prompt(true), 'base'],
  ['exec', prompt(true, 'default'), 'base'],
  ['exec', prompt(true, 'acceptEdits'), 'base'],
  ['base', prompt(true, 'default'), 'base'],
  // a prompt nobody typed ends nothing
  ['exec', prompt(false), 'exec'],
  ['exec', prompt(false, 'default'), 'exec'],
  ['base', prompt(false, 'default'), 'base'],
  // a clear leaves plan mode, which means the plan was approved
  ['plan', clear, 'exec'],
  ['exec', clear, 'exec'],
  ['base', clear, 'base'],
]

for (const [phase, signal, expected] of rows) {
  test(`${phase} + ${JSON.stringify(signal)} -> ${expected}`, () => {
    expect(transition(phase, signal)).toBe(expected)
  })
}

test('every phase has a row that leaves it and one that reaches it', () => {
  for (const name of PHASE_NAMES) {
    expect(rows.some(([from]) => from === name), `from ${name}`).toBe(true)
    expect(rows.some(([, , to]) => to === name), `to ${name}`).toBe(true)
  }
})
