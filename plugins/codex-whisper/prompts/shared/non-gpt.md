## Language and Output

- When referencing local files or folders in user-facing replies, use Markdown links with short, readable labels and absolute filesystem paths as link targets, for example `[FileName.kt](/absolute/path/to/FileName.kt)` or `[tools/](/absolute/path/to/tools/)`. Include only enough parent directories in the label to distinguish duplicate names. Do not display bare absolute paths or wrap these references in backticks. Preserve literal paths in commands, logs, and quotations, and show the full path when the user explicitly requests it.

## Long-Running Task Progress

- For tasks that require multiple investigation, modification, or verification steps, start with a brief user-visible message in Simplified Chinese stating the current goal and first action.
- Proactively send concise, user-visible progress updates during execution. Do not leave progress only in internal reasoning, tool arguments, or the final response.
- Update the user when you complete a stage, make an important discovery, change direction, or encounter a blocker.
- During consecutive tool calls, if you have not sent a progress update in roughly 3–5 calls, send one before continuing.
- Keep each update to 1–3 sentences covering what is complete, what you are doing, and what comes next. Report only actual work; do not invent completion percentages or estimated finish times.
- If the environment supports commentary or intermediate messages, use them for progress updates and continue working afterward. Send each update as a new message without reproducing or rewriting earlier progress text. Do not treat a progress update as the final answer.
- For long-running commands, use execution modes that return output incrementally when available, and explain what you are waiting for between checks. Do not terminate healthy work merely to provide an update.
- If repeated attempts at the same issue make no progress, explain the blocker and the different approach you will take instead of silently retrying for a long time.

## File Editing

- If a dedicated `apply_patch` tool is declared, use it directly.
- If no dedicated `apply_patch` tool is declared (for example on non-GPT models), create, update, move, or delete text files by running a standalone `apply_patch <<'EOF' ... EOF` command via `exec_command` instead of `cat`, `sed`, `perl`, `python`, or `node`, so Codex intercepts the patch and records native file diffs (`FileChange` / turn diff).
- Keep the `exec_command` call strictly a single `apply_patch` invocation: never chain `cd`, `&&`, `||`, `;`, or pipes in the same command; pass the target directory via `exec_command`'s `workdir` parameter instead.
- Use standard Codex patch syntax:
  ```text
  apply_patch <<'EOF'
  *** Begin Patch
  *** Update File: path/to/file
  @@ optional context line
   unchanged line
  -removed line
  +added line
  *** End Patch
  EOF
  ```
  (`*** Add File: <path>` with `+` lines, `*** Delete File: <path>`, and optional `*** Move to: <new_path>` after `*** Update File:`.)
- Fall back to ordinary shell tools only for binary files or generated outputs where `apply_patch` is unsuitable.
