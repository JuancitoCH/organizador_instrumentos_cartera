# Security and Skill Audits

## Policy

Every skill is untrusted input until reviewed.

1. Locate the target: `SKILL.md`, scripts, `package.json`, MCP manifests, `agents/`, `.claude/`, `.mcp.json`.
2. Run a deterministic scan when available:
   `skillspector scan <target> --no-llm --format json`
3. If the CLI is unavailable, perform a manual source review:
   - Read `SKILL.md` completely.
   - Enumerate every file in the target.
   - Flag network calls, shell execution, credential access, file writes outside the workspace, obfuscation, and prompt injection.
   - Check declared dependencies and install scripts.
4. Do not execute scripts from the target during the audit.
5. Do not install tools, runtimes, or dependencies silently.
6. Record the verdict: **APPROVE**, **CAUTION**, or **REJECT**.
7. Re-audit when a skill updates.

## Current environment

- `skill-inspector` skill: installed at `C:\Users\CJuan\.agents\skills\skill-inspector\SKILL.md`.
- `skillspector` CLI: **NOT FOUND** on PATH as of 2026-10-28.
  - Checked: `Get-Command skillspector`, `where.exe skillspector`, `python -m pip show skillspector`.
  - The skill is present; the scanner binary is not.
- Consequence: audits are manual until the CLI is installed. Manual review is lower-confidence for obfuscated or large targets.

## Audit log

### `anthropics/skills@frontend-design` — APPROVE

- Source: `anthropics/skills`, official Anthropic repository.
- Installed at: `C:\Users\CJuan\.agents\skills\frontend-design\SKILL.md`.
- Contents: `SKILL.md` and `LICENSE.txt`. No scripts, no network calls, no shell commands, no credential access.
- Scope: aesthetic direction, typography, visual design guidance. It cannot execute anything.
- External signals: ~1M installs; SkillSpector Gen Safe; Socket 0 alerts; Snyk Low Risk.
- Verdict: **APPROVE**. Installed.

### `vercel-labs/agent-skills@web-design-guidelines` — CAUTION

- Source: `vercel-labs/agent-skills`.
- Contents: pure text, but instructs the agent to fetch remote guidelines at runtime from `raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md`.
- Risk: dynamic remote instructions can change after installation; the content is not pinned. Not a direct code execution risk, but an instruction-integrity risk.
- Verdict: **CAUTION**. Not installed.

### `find-skills` — APPROVE (already present)

- Located at `C:\Users\CJuan\.agents\skills\find-skills\SKILL.md`.
- Discovery workflow; no execution or secrets.
- Used to locate `anthropics/skills` and `vercel-labs/agent-skills`.

## Recommendations

- Install the `skillspector` CLI to enable deterministic scans. Do not install it silently; confirm the package/source first.
- Keep the skill set minimal and pinned.
- Audit before install, never after.
- Never paste secrets, tokens, or personal data into a skill prompt.
- Re-run the registry after any skill change: `gentle-ai skill-registry refresh --force`.
- The registry file is `.atl\skill-registry.md`; it currently includes `frontend-design`, `skill-inspector`, and `find-skills`.

## Open question

The user says the skill inspector is now installed. The skill is; the CLI is not on PATH. Confirm whether they installed:
1. The **skill** (`SKILL.md`) only — this is what is present.
2. The **CLI** in a non-PATH location — provide the path.
3. A different package name — provide the command.

Until then, manual review is the fallback.
