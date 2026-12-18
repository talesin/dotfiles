export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

// "session" leaves the value as Claude Code built it.
export type EffortSetting = 'session' | Effort

// What this session overrides for a phase. A part left out comes from the
// plugin's options.
export type Phase = { model?: string; effort?: EffortSetting }

export type RouterState = {
  enabled: boolean
  plan: Phase
  exec: Phase
  // The permission mode last seen on the main thread; "plan" selects the plan phase.
  mode: string
}

declare module 'claude-code' {
  interface PluginState {
    'model-router': { state: RouterState }
  }
}
