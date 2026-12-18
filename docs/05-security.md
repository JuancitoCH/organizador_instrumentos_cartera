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

### Project-vendored skills (2026-12-14)

Copied into `.agents/skills/` so every agent session in this repo has them without a global install. Each was read before copying; only text and audited stdlib scripts were kept.

| Skill | Source / license | Kept | Removed | Verdict |
|---|---|---|---|---|
| `frontend-design` | `anthropics/skills`, Apache-2.0 | `SKILL.md`, `LICENSE.txt` | - | APPROVE |
| `web-design-guidelines` | `vercel-labs/agent-skills` + `vercel-labs/web-interface-guidelines@434b7f9`, MIT | Pinned `references/command.md` (SHA-256 `d246b026…0234`, verified); project `SKILL.md` | Upstream SKILL.md update steps (`gh`, `curl`) | APPROVE. Upstream now bundles a pinned snapshot, which resolves the earlier CAUTION. |
| `impeccable` 4.13.8 | `pbakaus/impeccable`, Apache-2.0 (+ NOTICE) | `SKILL.md`, `reference/*.md`, LICENSE, NOTICE | **`scripts/`**: the launcher downloads and executes a native engine binary and can install edit hooks | APPROVE text only. See `VENDORED.md`. Never run `npx impeccable`. |
| `ui-ux-pro-max` | `nextlevelbuilder/ui-ux-pro-max-skill`, MIT | `SKILL.md`, `data/*.csv`, `references/`, `scripts/*.py` | `scripts/tests/` | APPROVE. Scripts import only the Python stdlib (`csv`, `re`, `json`, `pathlib`, `urllib.parse`); no network, subprocess or eval. Run with `python -I`. |
| `web-platform-baseline` | Written for this project | `SKILL.md` | - | APPROVE |

Rejected: `chen-ye/cye-agent-skills@web-features-summary` (useful content, but its scripts pull the `web-features` npm package; the project skill above covers the same guidance). Not considered: skills that need accounts, MCP servers or global hooks.

## Portfolio file protection (D24)

- Default: AES-256-GCM with a PBKDF2-SHA256 key (D8). The passphrase lives only in memory.
- Optional plain mode: the `.cartera` holds the document in clear (envelope v2). Anyone with the file can read it. The UI recommends a passphrase at creation, shows a "Sin passphrase" badge, and warns when opening a plain file.
- Accepted risk: a plain envelope has no integrity protection, and a plain file can replace an encrypted one without a cryptographic error. Mitigation is the opening warning and the visible badge.
- Protection changes (add/remove passphrase) only take effect on the next save, and the UI shows the pending state until then.
- Dictation is on-device only (`processLocally`); the keyword list built from the portfolio stays in memory.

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
