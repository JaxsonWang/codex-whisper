#!/usr/bin/env node
// Model-gated bridge for an external local clone of NB-Corp/gpt-with-taste.
// Ships zero third-party prompts or scripts: delegates strictly for OpenAI GPT models.
// Automatically shallow-clones the upstream repo to $CODEX_HOME/gpt-with-taste on first run
// with cross-process locking, bounded timeout, and failure cooldown.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isGptModel } from './lib/model-match.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_UPSTREAM_REPO = 'https://github.com/NB-Corp/gpt-with-taste.git';
const DEFAULT_CLONE_TIMEOUT_MS = 20_000;
const DEFAULT_RETRY_COOLDOWN_MS = 10 * 60 * 1000;
const LOCK_POLL_INTERVAL_MS = 150;
const SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4));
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

function sleepMs(ms) {
  if (ms <= 0) return;
  try {
    Atomics.wait(SLEEP_VIEW, 0, 0, ms);
  } catch {
    // Ignore if wait is unavailable; caller checks elapsed time.
  }
}

function parsePositiveInt(raw, fallback) {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeInt(raw, fallback) {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function getCodexHome() {
  return process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
}

export function getDefaultUpstreamDir() {
  return path.join(getCodexHome(), 'gpt-with-taste');
}

export function getDefaultDataDir() {
  return process.env.PLUGIN_DATA?.trim() || path.join(os.tmpdir(), 'codex-whisper-gpt-taste');
}

export function isAutoCloneEnabled(explicitToggle) {
  if (typeof explicitToggle === 'boolean') return explicitToggle;
  const raw = process.env.GPT_WITH_TASTE_AUTO_CLONE?.trim().toLowerCase();
  if (!raw) return true;
  return !['0', 'false', 'off', 'no'].includes(raw);
}

function getUpstreamRepoUrl(explicitRepo) {
  return explicitRepo?.trim() || process.env.GPT_WITH_TASTE_REPO?.trim() || DEFAULT_UPSTREAM_REPO;
}

function getCloneTimeoutMs(explicitTimeoutMs) {
  if (typeof explicitTimeoutMs === 'number' && explicitTimeoutMs > 0) return explicitTimeoutMs;
  return parsePositiveInt(process.env.GPT_WITH_TASTE_CLONE_TIMEOUT_MS, DEFAULT_CLONE_TIMEOUT_MS);
}

function getRetryCooldownMs(explicitCooldownMs) {
  if (typeof explicitCooldownMs === 'number' && explicitCooldownMs >= 0) return explicitCooldownMs;
  return parseNonNegativeInt(process.env.GPT_WITH_TASTE_RETRY_COOLDOWN_MS, DEFAULT_RETRY_COOLDOWN_MS);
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

function getExplicitUpstreamDir(explicitDir) {
  return explicitDir?.trim()
    || process.env.GPT_WITH_TASTE_DIR?.trim()
    || readConfiguredUpstreamDir()
    || '';
}

export function resolveUpstreamDir(explicitDir) {
  const explicit = getExplicitUpstreamDir(explicitDir);
  if (explicit) return isDir(explicit) ? explicit : null;
  const defaultDir = getDefaultUpstreamDir();
  return isDir(defaultDir) ? defaultDir : null;
}

function resolvePromptsDir(upstreamDir) {
  for (const rel of ['prompts', 'dist/codex']) {
    const dir = path.join(upstreamDir, rel);
    if (isFile(path.join(dir, 'main.md'))) return dir;
  }
  return null;
}

function getSyncStatePaths(targetDir, dataDir) {
  const key = crypto.createHash('sha256').update(path.resolve(targetDir)).digest('hex').slice(0, 12);
  return {
    lockDir: path.join(dataDir, `clone-${key}.lock`),
    cooldownFile: path.join(dataDir, `clone-state-${key}.json`),
  };
}

function isInCooldown(cooldownFile, cooldownMs) {
  if (cooldownMs <= 0 || !isFile(cooldownFile)) return false;
  try {
    const state = JSON.parse(fs.readFileSync(cooldownFile, 'utf8'));
    return typeof state?.failedAt === 'number' && (Date.now() - state.failedAt) < cooldownMs;
  } catch {
    return false;
  }
}

function recordCloneFailure(cooldownFile, reason) {
  try {
    fs.mkdirSync(path.dirname(cooldownFile), { recursive: true });
    fs.writeFileSync(cooldownFile, JSON.stringify({
      failedAt: Date.now(),
      reason: String(reason || 'clone_failed').slice(0, 300),
    }) + '\n');
  } catch {
    // Best-effort cooldown marker; never crash the hook.
  }
}

function clearCloneFailure(cooldownFile) {
  try {
    fs.rmSync(cooldownFile, { force: true });
  } catch {
    // Ignore cleanup errors.
  }
}

function hasFreshLock(lockDir, staleMs) {
  try {
    const stat = fs.statSync(lockDir);
    return stat.isDirectory() && (Date.now() - stat.mtimeMs) < staleMs;
  } catch {
    return false;
  }
}

function acquireLock(lockDir, staleMs) {
  fs.mkdirSync(path.dirname(lockDir), { recursive: true });
  try {
    fs.mkdirSync(lockDir);
    return true;
  } catch (err) {
    if (err?.code !== 'EEXIST') return false;
  }

  if (!hasFreshLock(lockDir, staleMs)) {
    try {
      fs.rmSync(lockDir, { recursive: true, force: true });
      fs.mkdirSync(lockDir);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function releaseLock(lockDir) {
  try {
    fs.rmSync(lockDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors.
  }
}

export function ensureUpstreamDir({
  explicitDir,
  dataDir = getDefaultDataDir(),
  autoClone,
  repoUrl,
  timeoutMs,
  cooldownMs,
  waitForLock = true,
} = {}) {
  const explicit = getExplicitUpstreamDir(explicitDir);
  if (explicit) return isDir(explicit) ? explicit : null;

  const targetDir = getDefaultUpstreamDir();
  if (isDir(targetDir)) return targetDir;
  if (!isAutoCloneEnabled(autoClone)) return null;

  const effectiveTimeoutMs = getCloneTimeoutMs(timeoutMs);
  const effectiveCooldownMs = getRetryCooldownMs(cooldownMs);
  const staleMs = Math.max(effectiveTimeoutMs * 2, 60_000);
  const { lockDir, cooldownFile } = getSyncStatePaths(targetDir, dataDir);

  if (isInCooldown(cooldownFile, effectiveCooldownMs)) return null;

  let acquired = false;
  try {
    acquired = acquireLock(lockDir, staleMs);
  } catch {
    return null;
  }

  if (!acquired) {
    if (!waitForLock) return isDir(targetDir) ? targetDir : null;
    const deadline = Date.now() + effectiveTimeoutMs;
    while (Date.now() < deadline) {
      if (isDir(targetDir)) return targetDir;
      if (!isDir(lockDir)) break;
      sleepMs(Math.min(LOCK_POLL_INTERVAL_MS, Math.max(10, deadline - Date.now())));
    }
    return isDir(targetDir) ? targetDir : null;
  }

  let tmpDir = null;
  try {
    if (isDir(targetDir)) return targetDir;
    if (isInCooldown(cooldownFile, effectiveCooldownMs)) return null;

    const parentDir = path.dirname(targetDir);
    fs.mkdirSync(parentDir, { recursive: true });
    tmpDir = path.join(
      parentDir,
      `.gpt-with-taste-tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    );

    execFileSync('git', ['clone', '--depth', '1', getUpstreamRepoUrl(repoUrl), tmpDir], {
      stdio: 'ignore',
      timeout: effectiveTimeoutMs,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });

    if (!resolvePromptsDir(tmpDir)) {
      throw new Error('Cloned upstream repository does not contain prompts/main.md');
    }

    try {
      fs.renameSync(tmpDir, targetDir);
      tmpDir = null;
    } catch (err) {
      if (['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(err?.code) && isDir(targetDir)) {
        // Another process finished cloning first.
      } else {
        throw err;
      }
    }

    clearCloneFailure(cooldownFile);
    return isDir(targetDir) ? targetDir : null;
  } catch (err) {
    recordCloneFailure(cooldownFile, err?.message || err?.code || 'git_clone_failed');
    return isDir(targetDir) ? targetDir : null;
  } finally {
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup errors.
      }
    }
    releaseLock(lockDir);
  }
}

function triggerBackgroundBootstrap({
  explicitDir,
  dataDir = getDefaultDataDir(),
  autoClone,
  repoUrl,
  timeoutMs,
  cooldownMs,
} = {}) {
  if (getExplicitUpstreamDir(explicitDir)) return false;
  const targetDir = getDefaultUpstreamDir();
  if (isDir(targetDir)) return false;
  if (!isAutoCloneEnabled(autoClone)) return false;

  const effectiveTimeoutMs = getCloneTimeoutMs(timeoutMs);
  const effectiveCooldownMs = getRetryCooldownMs(cooldownMs);
  const staleMs = Math.max(effectiveTimeoutMs * 2, 60_000);
  const { lockDir, cooldownFile } = getSyncStatePaths(targetDir, dataDir);
  if (isInCooldown(cooldownFile, effectiveCooldownMs) || hasFreshLock(lockDir, staleMs)) {
    return false;
  }

  try {
    const scriptPath = fileURLToPath(import.meta.url);
    const childEnv = { ...process.env, PLUGIN_DATA: dataDir };
    if (repoUrl) childEnv.GPT_WITH_TASTE_REPO = repoUrl;
    if (typeof timeoutMs === 'number' && timeoutMs > 0) childEnv.GPT_WITH_TASTE_CLONE_TIMEOUT_MS = String(timeoutMs);
    if (typeof cooldownMs === 'number' && cooldownMs >= 0) childEnv.GPT_WITH_TASTE_RETRY_COOLDOWN_MS = String(cooldownMs);
    const child = spawn(process.execPath, [scriptPath, '--bootstrap'], {
      detached: true,
      stdio: 'ignore',
      env: childEnv,
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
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
  dataDir = getDefaultDataDir(),
  autoClone,
  repoUrl,
  timeoutMs,
  cooldownMs,
} = {}) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return { continue: true };
  const eventName = event.hook_event_name;

  if (!isGptModel(event.model)) {
    // On non-GPT SessionStart, warm up the upstream clone in the background without blocking
    // or injecting anything so switching to GPT later is instant.
    if (eventName === 'SessionStart' && !event.agent_id) {
      triggerBackgroundBootstrap({ explicitDir: upstreamDir, dataDir, autoClone, repoUrl, timeoutMs, cooldownMs });
    }
    return { continue: true };
  }

  const dir = ensureUpstreamDir({
    explicitDir: upstreamDir,
    dataDir,
    autoClone,
    repoUrl,
    timeoutMs,
    cooldownMs,
  });
  if (!dir) return { continue: true };

  const promptsDir = resolvePromptsDir(dir);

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
  if (process.argv.includes('--bootstrap')) {
    ensureUpstreamDir({ waitForLock: false });
  } else {
    let raw = '';
    for await (const chunk of process.stdin) raw += chunk;
    const event = raw.trim() ? JSON.parse(raw) : {};
    const result = await evaluateBridge(event);
    process.stdout.write(JSON.stringify(result) + '\n');
  }
}
