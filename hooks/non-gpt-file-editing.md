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
