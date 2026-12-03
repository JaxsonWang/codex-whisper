#!/usr/bin/env node
// Model-gated bridge for an external local clone of NB-Corp/gpt-with-taste.
// Ships zero third-party prompts or scripts: delegates strictly for OpenAI GPT models.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isGptModel } from './lib/model-match.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const steerModuleCache = new Map();

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return metaUrl === pathToFileURL(path.resolve(process.argv[1])).href;
  }
}

function isDir(targetPath) {
  try { return Boolean(targetPath) && fs.statSync(targetPath).isDirectory(); }
  catch { return false; }
}

function isFile(targetPath) {
  try { return Boolean(targetPath) && fs.statSync(targetPath).isFile(); }
  catch { return false; }
}

function readTrimmed(filePath) {
  if (!isFile(filePath)) return '';
  return fs.readFileSync(filePath, 'utf8').trim();
}

function readConfiguredUpstreamDir() {
  const configPath = path.join(PLUGIN_ROOT, 'upstream.json');
  if (!isFile(configPath)) return '';
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return typeof parsed?.upstreamDir === 'string' ? parsed.upstreamDir.trim() : '';
  } catch {
    return '';
  }
}

export function resolveUpstreamDir(explicitDir) {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const candidates = [
    explicitDir,
    process.env.GPT_WITH_TASTE_DIR?.trim(),
    readConfiguredUpstreamDir(),
    path.join(codexHome, 'gpt-with-taste'),
  ];
  for (const candidate of candidates) {
    if (isDir(candidate)) return candidate;
  }
  return null;
}

function resolvePromptsDir(upstreamDir) {
  for (const rel of ['prompts', 'dist/codex']) {
    const dir = path.join(upstreamDir, rel);
    if (isFile(path.join(dir, 'main.md'))) return dir;
  }
  return null;
}

async function loadUpstreamSteer(upstreamDir) {
  const steerPath = path.join(upstreamDir, 'hooks/steer.mjs');
  if (!isFile(steerPath)) return null;
  const realPath = fs.realpathSync(steerPath);
  if (!steerModuleCache.has(realPath)) {
    const mod = await import(pathToFileURL(realPath).href);
    steerModuleCache.set(realPath, typeof mod.handleHook === 'function' ? mod : null);
  }
  return steerModuleCache.get(realPath);
}

export async function evaluateBridge(event, {
  upstreamDir,
  dataDir = process.env.PLUGIN_DATA?.trim() || path.join(os.tmpdir(), 'codex-whisper-gpt-taste'),
} = {}) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return { continue: true };
  if (!isGptModel(event.model)) return { continue: true };

  const dir = resolveUpstreamDir(upstreamDir);
  if (!dir) return { continue: true };

  const promptsDir = resolvePromptsDir(dir);
  const eventName = event.hook_event_name;

  if (eventName === 'SessionStart') {
    if (event.agent_id || !promptsDir) return { continue: true };
    const mainPrompt = readTrimmed(path.join(promptsDir, 'main.md'));
    return mainPrompt
      ? { continue: true, hookSpecificOutput: { hookEventName: eventName, additionalContext: mainPrompt } }
      : { continue: true };
  }

  const hasChildMeta = typeof event.session_id === 'string' && event.session_id.length > 0
    && typeof event.turn_id === 'string' && event.turn_id.length > 0;
  const steerDataDir = hasChildMeta ? dataDir : null;

  if (eventName === 'SubagentStart') {
    const parts = [];
    if (promptsDir) {
      const subPrompt = readTrimmed(path.join(promptsDir, 'sub.md'));
      if (subPrompt) parts.push(subPrompt);
    }
    const steer = await loadUpstreamSteer(dir);
    if (steer && promptsDir) {
      const steerResult = steer.handleHook(event, promptsDir, steerDataDir);
      const steerText = steerResult?.hookSpecificOutput?.additionalContext?.trim();
      if (steerText) parts.push(steerText);
    }
    return parts.length > 0
      ? { continue: true, hookSpecificOutput: { hookEventName: eventName, additionalContext: parts.join('\n\n') } }
      : { continue: true };
  }

  if (eventName === 'UserPromptSubmit' || eventName === 'PostToolUse') {
    const steer = await loadUpstreamSteer(dir);
    if (!steer || !promptsDir) return { continue: true };
    return steer.handleHook(event, promptsDir, eventName === 'PostToolUse' ? dataDir : steerDataDir);
  }

  return { continue: true };
}

if (isMainModule(import.meta.url)) {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const event = raw.trim() ? JSON.parse(raw) : {};
  const result = await evaluateBridge(event);
  process.stdout.write(JSON.stringify(result) + '\n');
}
