#!/usr/bin/env node
// Injects model-scoped prompt fragments read from sibling Markdown files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const readPrompt = (name) => fs.readFileSync(path.join(dir, name), 'utf8').trim();

// Exclude OpenAI native families (gpt-*, codex-*, o1/o3/o4...).
const isGptModel = (model) => model.startsWith('gpt') || model.startsWith('codex-') || /^o\d/.test(model);

let raw = '';
for await (const chunk of process.stdin) raw += chunk;

const event = raw.trim() ? JSON.parse(raw) : {};
const eventName = event?.hook_event_name;
const model = typeof event?.model === 'string' ? event.model.trim().toLowerCase() : '';
const isNonGpt = Boolean(model) && !isGptModel(model);
const isGemini = model.startsWith('gemini');

const parts = [];
// shortcut: non-GPT rules inject on SessionStart/SubagentStart only (stateless, avoids per-turn token bloat); add session_id tracking if switching GPT -> non-GPT mid-thread matters.
// shortcut: skips subagent persona only when agent_id is present; add SubagentStart state tracking if follow-up subagent turns ever omit agent_id.
if (eventName === 'SessionStart' && !event.agent_id) {
  if (isNonGpt) parts.push(readPrompt('non-gpt-main.md'), readPrompt('non-gpt-file-editing.md'));
  if (isGemini) parts.push(readPrompt('gemini-persona.md'));
} else if (eventName === 'UserPromptSubmit' && !event.agent_id) {
  if (isGemini) parts.push(readPrompt('gemini-persona.md'));
} else if (eventName === 'SubagentStart') {
  if (isNonGpt) parts.push(readPrompt('non-gpt-file-editing.md'));
}

const out = parts.length > 0
  ? { continue: true, hookSpecificOutput: { hookEventName: eventName, additionalContext: parts.join('\n\n') } }
  : { continue: true };
process.stdout.write(JSON.stringify(out) + '\n');
