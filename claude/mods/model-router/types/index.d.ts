export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

// "session" leaves the value as Claude Code built it.
export type EffortSetting = 'session' | Effort

// What this session overrides for a phase. A part left out comes from the
// plugin's options.
export type Phase = { model?: string; effort?: EffortSetting }

// plan: plan mode is on. exec: an approved plan is being carried out, until the
// next prompt typed while no turn runs. base: everything else.
export type PhaseName = 'plan' | 'exec' | 'base'

export type RouterState = {
  enabled: boolean
  phase: PhaseName
  plan: Phase
  exec: Phase
  base: Phase
}

declare module 'claude-code' {
  interface PluginState {
    'model-router': { state: RouterState }
  }
}
