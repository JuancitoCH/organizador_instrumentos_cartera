---
name: web-design-guidelines
description: Review UI code against the Web Interface Guidelines (accessibility, focus, forms, motion, typography, content, performance). Use when asked to review the UI, check accessibility, audit the design, or before shipping a UI change in this project.
---

# Web Interface Guidelines review

1. Read `references/command.md` in this folder. It holds every rule and the output format.
2. Read the files to review. In this project that is usually `src/presentation/views.ts`, `src/presentation/app.ts` and `src/presentation/styles.css`.
3. Check every rule and report findings as `file:line — rule — fix`, most severe first.
4. Where the guidelines say `$ARGUMENTS`, use the files or pattern you were asked to review.

Do not fetch rules from the network. The snapshot is pinned:

- Source: https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md (MIT)
- SHA-256: `d246b026f4f29b5823a9cc857f9edf3d2507002e055e32040cadeaf3b38e0234`

Project notes that override generic rules:

- The UI is Spanish (es-AR); copy rules apply to Spanish text.
- There is no framework: rules that mention React or Next.js map to the vanilla TypeScript DOM in `src/presentation`.
- Prices and money use tabular numerals and `decimal.js`; never suggest `Number` math for money.

To update the snapshot: download the new `command.md` at a pinned commit, review the diff, update the URL and SHA-256 above, and record it in `docs/05-security.md`.
