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
