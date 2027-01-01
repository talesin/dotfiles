# dotfiles

Fork and clone repo then run `setup.sh`.

## Setup

`./setup.sh` picks the macOS or Linux script and shows a full-screen checklist of steps. Steps that are already done start unticked; move with the arrows or `j`/`k`, toggle with space or a click, `a` for all, `n` for none, `d` for the defaults, Enter to run, `q` to quit. On a small or dumb terminal, or with `SETUP_MENU=lines`, a line menu takes numbers or ranges (`4 7 9-11`) to toggle instead.

| Command | Effect |
|---|---|
| `./setup.sh` | Checklist menu, then run the ticked steps |
| `./setup.sh --yes` | Run every step with no prompts |
| `./setup.sh --skip a,b` | Untick these steps in the menu, or leave them out with `--yes` |
| `./setup.sh --list` | Print each step and whether it is done, then exit |
| `./setup.sh --dry-run` | Go through selection, print the steps that would run, then exit |
| `./setup.sh <name> [args...]` | Run one step or helper function by name |

Step names are function names (`install-brew`, `apply-dotfiles`), the same names the failure summary uses in its `Retry:` lines. With no terminal and no `--yes`, the script installs nothing and exits with status 2.

`--yes` does not suppress `sudo`: a step that needs it can still stop for a password. `seed-gitconfig` asks for a name and email on a terminal; under `--yes` it records the missing identity in the summary instead.

## Claude Code settings

The `install-claude-settings` step applies the files in `claude/` to `~/.claude`:

- `claude/settings.json` is merged into `~/.claude/settings.json`. Where both set a value, the repository's value wins. Lists such as `permissions.allow` keep the machine's entries and gain the repository's. Keys that only the machine has are kept. A `statusLine` entry running `claude/statusline.sh primary` is added, and `env.CLAUDE_CODE_PLUGIN_DIRS` is set to `claude/mods/agent-model` and `claude/mods/model-router`, joined with `:`, replacing any value the machine had.
- `claude/CLAUDE.global.md` is symlinked to `~/.claude/CLAUDE.md`, the instructions Claude Code loads in every project.

`claude/mods/agent-model` is a Claude Code mod that puts the model in front of each row in the agent panel, for example `haiku 5.5`, in a color for each model family. A session loads it at startup. Run its tests with `claude plugin test claude/mods/agent-model`.

A file the step would change is first copied to `<file>.backup-<timestamp>`. A settings file that is not a JSON object is left as it is and the step fails. The step needs `jq`.

In the secondary profile the step sets only `statusLine` and `env.CLAUDE_CODE_PLUGIN_DIRS`, and only when `~/.claude-secondary/settings.json` exists. The rest of that file is kept.

These settings stay with the machine, so set them in `~/.claude/settings.json`: `model`, `permissions.additionalDirectories`, `extraKnownMarketplaces`, `enabledPlugins` (apart from the repository's `cc-plugin-plan@builtin` entry) and `autoMode`.

### Model routing

`claude/mods/model-router` is a Claude Code mod that sends planning requests, plan-execution requests and all other requests to separate models. A session loads it at startup. Run its tests with `claude plugin test claude/mods/model-router`.

Start a routed session with `claude --fableplan`. It adds `--model opus` and turns routing on, so plan mode uses fable, the turn that carries out an approved plan uses sonnet, and everything else uses opus. The sonnet phase ends at the next prompt you type after Claude has finished its turn. A prompt you type while it is still working steers the plan and stays on sonnet, and one injected by a task notification or a loop wakeup does not end the phase either. Other arguments work as usual, and a `--model` of your own replaces opus; `claude --fableplan --model sonnet` gives sonnet outside plan mode too.

`claude --fableplan --save` remembers the choice for the current folder and everything below it, so plain `claude` is routed there. It adds a `fableplan <path>` line to `~/.config/claude-profiles` and does not start a session. `--no-fableplan` turns it off for one run, and `--no-fableplan --save` for a folder; the closest folder wins. For every folder, add the line `fableplan /` by hand.

Folders in `~/.config/claude-profiles`, for profiles and routing alike, are compared after resolving symlinks, so one entry covers every way into a folder. A linked git worktree takes its main repository's entries unless an entry names the worktree or a folder inside it. `--save` records the resolved path of the current folder. It also removes entries that decide nothing, and prints each one: a second entry for the same folder, and a worktree's entry that matches what its main repository gives it.

Setting `CLAUDE_MODEL_ROUTER=on` before `claude` turns routing on with the configured models, `CLAUDE_MODEL_ROUTER=<model>` with that execution model, and `CLAUDE_MODEL_ROUTER=session` leaves the execution model as the session's. The mod unsets the variable so nested `claude` processes are not routed.

Change routing inside a session with `/route`:

| Command | Effect |
| --- | --- |
| `/route` | Show whether routing is on, the three phases and the current one |
| `/route on`, `/route off` | Start or stop routing |
| `/route plan <model> [effort]` | Set the model and effort for plan mode |
| `/route exec <model> [effort]` | Set the model and effort for carrying out an approved plan |
| `/route base <model> [effort]` | Set the model and effort for everything else |

Effort is `session`, `low`, `medium`, `high`, `xhigh` or `max`. `session` for a model or an effort leaves it as Claude Code chose it. Setting a phase does not turn routing on. While routing is on, a line under the prompt shows the current phase, for example `route: plan · fable`, or `route: exec · sonnet medium` when the phase sets an effort. The model in the main status line stays the session's.

The defaults for a new session are fields in `/config`: `planModel` (`fable`), `planEffort` (`session`), `execModel` (`sonnet`), `execEffort` (`medium`), `baseModel` (`session`) and `baseEffort` (`session`). Changes made with `/route` apply to the session and win over them.

Limits:

- Each model has its own prompt cache, so the first request after a switch reads the whole conversation uncached.
- A new effort takes hold when a turn starts, not partway through one. After a plan is approved in place, the model switches at once, but the planning effort stays until your next prompt. Approving with the option that clears context starts a new turn, so both switch.
- Routing follows plan mode, not Claude Code's planning sidebar, which takes the place of plan mode in wide fullscreen terminals. `claude/settings.json` turns the sidebar off (`cc-plugin-plan@builtin`), so `Shift+Tab` and `/plan` enter plan mode. The secondary profile does not get that setting; turn the sidebar off there in `/plugin`, under Built-in.
- Subagents that name no model inherit the session's model, not the routed one. `/route on` says so when the two differ.
- Avoid an execution model with a smaller context window than the session's.
