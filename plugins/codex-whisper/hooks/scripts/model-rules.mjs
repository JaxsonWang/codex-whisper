#!/usr/bin/env node
// Injects shared non-GPT rules and dynamic <prefix>-persona.md prompts matched by model prefix.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isNonGptModel, modelSlug, normalizeModel } from './lib/model-match.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PERSONA_SUFFIX = '-persona.md';

function toArray(value) {
  return Array.isArray(value) ? value : [value];
}

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return metaUrl === pathToFileURL(path.resolve(process.argv[1])).href;
  }
}

function isReadableFile(dirPath, entry) {
  if (entry.isFile()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return fs.statSync(path.join(dirPath, entry.name)).isFile();
  } catch {
    return false;
  }
}

function readTrimmed(filePath) {
  try {
    if (!fs.statSync(filePath).isFile()) return '';
  } catch {
    return '';
  }
  return fs.readFileSync(filePath, 'utf8').trim();
}

export function getDefaultPromptsRoots() {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const userRoot = process.env.CODEX_WHISPER_PROMPTS_DIR?.trim()
    || path.join(codexHome, 'codex-whisper');
  return [userRoot, path.join(PLUGIN_ROOT, 'prompts')];
}

function readSharedNonGpt(promptsRoots) {
  for (const root of toArray(promptsRoots)) {
    const filePath = path.join(root, 'shared/non-gpt.md');
    try {
      if (fs.statSync(filePath).isFile()) return fs.readFileSync(filePath, 'utf8').trim();
    } catch {
      // Fall through to the next prompts root.
    }
  }
  return '';
}

// Resolves the most specific <prefix>-persona.md across persona directories (earlier dirs win on ties).
// An empty matching override file explicitly disables the persona for that prefix.
export function resolvePersona(
  model,
  personasDirs = getDefaultPromptsRoots().map((root) => path.join(root, 'personas')),
) {
  const normalized = normalizeModel(model);
  const slug = modelSlug(normalized);
  if (!slug) return null;

  const byPrefix = new Map();
  for (const dir of toArray(personasDirs)) {
    if (!dir || !fs.existsSync(dir)) continue;
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.name.toLowerCase().endsWith(PERSONA_SUFFIX)) continue;
      if (!isReadableFile(dir, entry)) continue;
      const prefix = entry.name.slice(0, -PERSONA_SUFFIX.length).trim().toLowerCase();
      if (!prefix || byPrefix.has(prefix)) continue;
      byPrefix.set(prefix, { name: entry.name, prefix, filePath: path.join(dir, entry.name) });
    }
  }

  const candidates = [...byPrefix.values()]
    .filter(({ prefix }) => normalized.startsWith(prefix) || slug.startsWith(prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length || a.name.localeCompare(b.name));

  const best = candidates[0];
  if (!best) return null;
  const text = readTrimmed(best.filePath);
  return text ? { ...best, text } : null;
}

export function evaluateEvent(event, promptsRoots = getDefaultPromptsRoots()) {
  const eventName = event?.hook_event_name;
  const model = normalizeModel(event?.model);
  const isNonGpt = isNonGptModel(model);
  const roots = toArray(promptsRoots);
  const nonGptRules = () => readSharedNonGpt(roots);
  const persona = () => resolvePersona(model, roots.map((root) => path.join(root, 'personas')))?.text ?? '';

  const parts = [];
  if (eventName === 'SessionStart' && !event.agent_id) {
    if (isNonGpt) {
      const shared = nonGptRules();
      if (shared) parts.push(shared);
    }
    const matchedPersona = persona();
    if (matchedPersona) parts.push(matchedPersona);
  } else if (eventName === 'UserPromptSubmit' && !event.agent_id) {
    const matchedPersona = persona();
    if (matchedPersona) parts.push(matchedPersona);
  } else if (eventName === 'SubagentStart') {
    if (isNonGpt) {
      const shared = nonGptRules();
      if (shared) parts.push(shared);
    }
  }

  return parts.length > 0
    ? { continue: true, hookSpecificOutput: { hookEventName: eventName, additionalContext: parts.join('\n\n') } }
    : { continue: true };
}

if (isMainModule(import.meta.url)) {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const event = raw.trim() ? JSON.parse(raw) : {};
  process.stdout.write(JSON.stringify(evaluateEvent(event)) + '\n');
}
