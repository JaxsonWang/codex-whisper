#!/usr/bin/env node
// Injects shared non-GPT rules and dynamic <prefix>-persona.md prompts matched by model prefix.
// Automatically seeds ~/.codex/codex-whisper/{shared,personas} on first run so users can see,
// edit, add, or delete prompts directly without touching plugin cache files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isNonGptModel, modelSlug, normalizeModel } from './lib/model-match.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BUILTIN_PROMPTS_ROOT = path.join(PLUGIN_ROOT, 'prompts');
const PERSONA_SUFFIX = '-persona.md';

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

function copyDirectory(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectory(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export function getUserPromptsRoot() {
  const explicit = process.env.CODEX_WHISPER_PROMPTS_DIR?.trim();
  if (explicit) return explicit;
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return path.join(codexHome, 'codex-whisper');
}

// Seeds userRoot from built-in defaults once on first run via atomic staging rename.
// Existing directories are never overwritten so user edits, additions, and deletions persist.
export function ensureUserPromptsRoot(
  userRoot = getUserPromptsRoot(),
  builtinRoot = BUILTIN_PROMPTS_ROOT,
) {
  if (fs.existsSync(userRoot)) return userRoot;
  try {
    const parentDir = path.dirname(userRoot);
    fs.mkdirSync(parentDir, { recursive: true });
    const stagingDir = fs.mkdtempSync(path.join(parentDir, '.codex-whisper-init-'));
    try {
      copyDirectory(builtinRoot, stagingDir);
      fs.renameSync(stagingDir, userRoot);
    } catch (error) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      if (fs.existsSync(userRoot)) return userRoot;
      throw error;
    }
    return userRoot;
  } catch {
    // Fall back to read-only built-in prompts if the user directory is unwritable.
    return builtinRoot;
  }
}

// Resolves the most specific <prefix>-persona.md in personasDir whose prefix matches model.
export function resolvePersona(model, personasDir = path.join(ensureUserPromptsRoot(), 'personas')) {
  const normalized = normalizeModel(model);
  const slug = modelSlug(normalized);
  if (!slug || !personasDir || !fs.existsSync(personasDir)) return null;

  const candidates = fs.readdirSync(personasDir, { withFileTypes: true })
    .filter((entry) => entry.name.toLowerCase().endsWith(PERSONA_SUFFIX) && isReadableFile(personasDir, entry))
    .map((entry) => ({
      name: entry.name,
      prefix: entry.name.slice(0, -PERSONA_SUFFIX.length).trim().toLowerCase(),
      filePath: path.join(personasDir, entry.name),
    }))
    .filter(({ prefix }) => Boolean(prefix) && (normalized.startsWith(prefix) || slug.startsWith(prefix)))
    .sort((a, b) => b.prefix.length - a.prefix.length || a.name.localeCompare(b.name));

  const best = candidates[0];
  if (!best) return null;
  const text = readTrimmed(best.filePath);
  return text ? { ...best, text } : null;
}

export function evaluateEvent(event, promptsRoot) {
  const activeRoot = promptsRoot || ensureUserPromptsRoot();
  const eventName = event?.hook_event_name;
  const model = normalizeModel(event?.model);
  const isNonGpt = isNonGptModel(model);
  const nonGptRules = () => readTrimmed(path.join(activeRoot, 'shared/non-gpt.md'));
  const persona = () => resolvePersona(model, path.join(activeRoot, 'personas'))?.text ?? '';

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
