# Quick Agent Shifting Instructions

This project is a lightweight switching kit for work that moves between AI tools, model sizes, and review/implementation roles.

## Operating Rules

- Treat this file as the shared source of truth for Claude, Codex, and other agents.
- Read the live files before acting. Do not assume the current role, task, or handoff state from memory.
- Use `agents/roster.json` for role defaults and `scripts/shift.ps1` to create copy-ready handoff prompts.
- Keep model-specific files thin. Put shared process, role, and handoff rules here.
- Every handoff should include: current goal, role requested, changed files, verification done, open risks, and the exact next action.
- Review roles should lead with findings, risks, and missing tests. Implementation roles should make scoped changes and leave a clear verification note.

## Role Pattern

- `sol`: review pass. Use for architectural review, bug risk, security, correctness, and final confidence checks.
- `terra`: implementation pass. Use for practical coding, edits, test fixes, and repo cleanup.
- `fable`: final review/editor pass. Use after implementation to tighten quality, clarity, docs, and handoff readiness.
- `sonnet`: Claude normal implementation pass. Use for steady implementation when the task is not deeply complex.
- `opus`: Claude complex reasoning pass. Use when the task needs deeper architecture, difficult debugging, or high-stakes decisions.
- `codex`: local execution pass. Use when file edits, shell commands, tests, commits, or local verification matter.

## Fast Switch Flow

Use the helper from the project root:

```powershell
.\scripts\shift.ps1 sol review "Review the current implementation and list blocking issues."
.\scripts\shift.ps1 terra implement "Implement the fixes from the latest Sol review."
.\scripts\shift.ps1 fable review "Do the final quality/readability review before I ship it."
.\scripts\shift.ps1 opus plan "Think through the architecture before implementation."
```

The helper saves each prompt under `handoffs/` and copies it to the clipboard when `Set-Clipboard` is available.

## Handoff Contract

When finishing a pass, leave a concise handoff in this shape:

```markdown
## Handoff
Role completed: <role>
Goal: <what this pass tried to accomplish>
Changed files: <files or none>
Verification: <commands/checks run>
Findings or risks: <important issues>
Next role: <sol|terra|fable|sonnet|opus|codex>
Next action: <exact prompt/action for the next model>
```
## VS Code Extension Direction

- Prefer a VS Code-first workflow because the user normally works across multiple VS Code windows.
- The extension should keep per-workspace task state under `.shift/` inside each active workspace.
- The extension should report each active workspace into `state/sessions/` so a later detached Shift Hub can list running VS Code sessions.
- Do not make the prompt opaque. Users should be able to inspect and edit every handoff before sending it to another model.
- Keep shared role definitions in `agents/roster.json`; do not fork separate role logic per tool unless there is a strong reason.
