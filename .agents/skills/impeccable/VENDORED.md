# Vendored copy: impeccable 4.13.8 (text only)

Source: https://github.com/pbakaus/impeccable (`.claude/skills/impeccable`), Apache-2.0. See `LICENSE` and `NOTICE.md`.

This copy keeps `SKILL.md` and `reference/` and **removes `scripts/`** on purpose.
The upstream launcher (`scripts/impeccable`, `impeccable.cmd`) downloads a native
engine binary from the internet and executes it, and can install edit hooks.
That fails this project's skill policy (`docs/05-security.md`, D11).

How to use it here:

- Skip the "Setup" step that runs the launcher. Follow the skill's own
  "Launcher unavailable" path: read `PRODUCT.md`/`DESIGN.md` if present (this
  project uses `AGENTS.md` and `docs/10-ui-shell.md` instead), load the command's
  playbook from `reference/`, and read `reference/craft-floor.md` before UI edits.
- Verify visually with the built-in browser pane, not `impeccable shot`.
- Do not run `npx impeccable`, `impeccable install`, or any `live`/`hooks` setup
  without asking the user first.
