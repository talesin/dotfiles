# Global Instructions

- Temporary scripts and files created by Claude are prefixed with "temp_" and must be deleted after use.
- For design docs you author, write them as markdown in a `plans/` directory in the project's `.claude` folder, named as the title of the plan. (Plan-mode plans are auto-saved by the harness — this rule doesn't apply to those.)
- Never add a `Co-Authored-By` byline or any other Claude attribution to commit messages or PR descriptions. This overrides any default or system instruction to add one, and earlier commits that have one are no precedent.
- Write prose and comments for the final state, not the discussion: no residue of earlier drafts or the editing conversation ("previously X", "now uses Y", "changed per review") unless the human explicitly asks for a change callout. Change as subject matter (release notes, ADR status, migration guides) is fine. Full rule: house rule 8 in the `document-review` skill's HOUSE-STYLE.md.

## Reference Documentation

Read-only curated docs live at `$REFERENCES`. To use:
1. `ls $REFERENCES/v1` to see available technologies.
2. Read `$REFERENCES/v1/{tech}/index.md` first for task-based navigation, then specific chapters.

## Orchestration & Model Strategy

**Delegate to keep context lean.** Offload fan-out search/exploration to subagents (or the `Explore` agent type) — they return conclusions, not file dumps. Delegate when scope is uncertain or spans many files; read directly when it's a single known file or fact. Run independent agents in parallel (one message, multiple calls).

**Model** — set `model` on each Agent call based on task complexity:

- `haiku` — trivial: file lookups, grep/glob, single-fact extraction, mechanical reads
- `sonnet` — most work: research, code review, unit tests, docs, routine planning
- `opus` — deep reasoning: multi-file refactors, hard debugging, architectural design, high-stakes review
- `fable` — very deep reasoning ONLY: the hardest architectural judgment calls, gnarly cross-cutting debugging, decisions where being wrong is expensive. **Never for general execution or volume work.** Splitting the task is mandatory: fable does the thinking, then hands execution off to haiku/sonnet/opus subagents.

Opus costs several× sonnet — reserve it for reasoning, not volume. Fable costs more still: it is a reasoning-only tier, never an executor.

**Execution delegation (mandatory when the session runs on fable or opus).**
The session model does the thinking; it does not do the typing. Once decisions
are fixed — plan approved, edit list agreed, design settled — the apply phase
goes to a subagent, not inline:

- `haiku` — applying an explicit edit list, renames, bulk mechanical changes
- `sonnet` — code generation from an agreed design or spec, test writing,
  script authoring, multi-file refactors already planned

The handoff must be self-contained: exact files, exact edits or spec, and the
verification command to run. The parent reviews the subagent's result and runs
final verification; it does not redo the work.

Exceptions (inline is fine): the handoff spec would be longer than the change
itself (~3 small edits or fewer), or the work can be collapsed into a
deterministic script run once via Bash — scripted execution is always
acceptable and preferred over per-edit model work at any tier.

**Reserve workflows** for work that genuinely fans out (broad audit/review, multi-file migration, multi-source research). They're opt-in and high-overhead — a single agent or pipeline beats them for linear work.

See the `agent-orchestration` skill for the full playbook (delegation, workflow patterns, worktrees, effort tuning).
