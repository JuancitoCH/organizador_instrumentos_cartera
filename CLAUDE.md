@AGENTS.md

## Model routing (Claude Code)

The main session runs on Opus (`.claude/settings.json` → `"model": "opus"`). It plans, decides and reviews; cheaper models do the bulk work through project subagents in `.claude/agents/`:

| Work | Who | Model | Why |
|---|---|---|---|
| Understand the request, plan, make design calls, talk to the owner | main session | Opus 5.5 | Highest-value reasoning; recommended default for multi-step work. |
| Look things up in the codebase | `Explore` (overrides the built-in) | Haiku 5.5 | Read-only search; ~40x cheaper than Opus per token. |
| Write and edit code, tests, docs for a planned step | `implementer` | Sonnet 5.5, effort medium | Half Opus's price and close on well-scoped coding. |
| Review the finished diff before commit/PR | `reviewer` | Opus 5.5, effort high | Independent, fresh-context check where mistakes are expensive. |

Workflow for any change bigger than a one-line fix:

1. Plan in the main session (plan mode for larger work). Use `Explore` for lookups instead of many Read/Grep calls.
2. Delegate each implementation step to `implementer` with a self-contained brief: files, exact change, acceptance check. Independent steps on different files can run in parallel.
3. Read the implementer's report; spot-check the diff.
4. Send the diff to `reviewer` before committing; fix what it finds (through `implementer` when non-trivial).
5. Visual check in the browser for UI changes, then commit on a feature branch.

Do it inline instead of delegating when the change is tiny (a few lines) or needs the conversation's context more than code-writing effort: a delegated agent starts cold, so a brief that would retell the whole conversation means it is cheaper to do it here.

Escalate to `/model fable` (Fable 5.2, 2x Opus price) only for unusually hard design or debugging; switch back afterwards.
