#!/usr/bin/env node
// Installs codex-whisper hooks into a layered directory under $CODEX_HOME/hooks/codex-whisper,
// seeds editable user prompts in $CODEX_HOME/codex-whisper, and merges $CODEX_HOME/hooks.json safely.
// Pass --with-gpt-taste to optionally wire the GPT-only bridge to upstream NB-Corp/gpt-with-taste.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureUserPromptsRoot } from './plugins/codex-whisper/hooks/scripts/model-rules.mjs';

const REPO_ROOT = path.dirname(fileURLToPath(import.meta.url));
const CORE_SRC = path.join(REPO_ROOT, 'plugins/codex-whisper');
const BRIDGE_SRC = path.join(REPO_ROOT, 'plugins/codex-whisper-gpt-taste');
const UPSTREAM_GPT_TASTE_REPO = 'https://github.com/NB-Corp/gpt-with-taste.git';
const WAIT_TOOL_MATCHER = '^(?:(?:multi_agent_v1|collaboration)\\.?)?wait_agent$';

const CORE_EVENTS = ['SessionStart', 'UserPromptSubmit', 'SubagentStart'];
const BRIDGE_EVENTS = [
  { eventName: 'SessionStart', additionalContextLimit: 10000, timeout: 30 },
  { eventName: 'UserPromptSubmit', timeout: 30 },
  { eventName: 'SubagentStart', additionalContextLimit: 10000, timeout: 30 },
  { eventName: 'PostToolUse', matcher: WAIT_TOOL_MATCHER, timeout: 15 },
];

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return metaUrl === pathToFileURL(path.resolve(process.argv[1])).href;
  }
}

function quoteArg(value) {
  if (process.platform === 'win32') return `"${value.replaceAll('"', '\\"')}"`;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function copyDirectory(srcDir, destDir) {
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

function isMatchingHandler(handler, scriptNames) {
  const names = Array.isArray(scriptNames) ? scriptNames : [scriptNames];
  return handler?.type === 'command'
    && typeof handler.command === 'string'
    && names.some((name) => handler.command.includes(name));
}

function upsertHandler(config, { eventName, matcher, command, additionalContextLimit, timeout = 15 }, scriptNames) {
  if (!Array.isArray(config.hooks[eventName])) config.hooks[eventName] = [];
  const handlerPayload = { type: 'command', command, timeout };
  if (typeof additionalContextLimit === 'number') {
    handlerPayload.additionalContextLimit = additionalContextLimit;
  }

  let updated = false;
  for (const group of config.hooks[eventName]) {
    if (!Array.isArray(group?.hooks)) continue;
    for (let i = 0; i < group.hooks.length; i += 1) {
      if (isMatchingHandler(group.hooks[i], scriptNames)) {
        group.hooks[i] = { ...handlerPayload };
        if (matcher) group.matcher = matcher;
        updated = true;
      }
    }
  }

  if (!updated) {
    const group = matcher ? { matcher, hooks: [handlerPayload] } : { hooks: [handlerPayload] };
    config.hooks[eventName].push(group);
  }
}

function removeHandler(config, scriptNames) {
  for (const eventName of Object.keys(config.hooks)) {
    if (!Array.isArray(config.hooks[eventName])) continue;
    const nextGroups = [];
    for (const group of config.hooks[eventName]) {
      if (!Array.isArray(group?.hooks)) {
        nextGroups.push(group);
        continue;
      }
      const remaining = group.hooks.filter((handler) => !isMatchingHandler(handler, scriptNames));
      if (remaining.length > 0) nextGroups.push({ ...group, hooks: remaining });
    }
    if (nextGroups.length > 0) config.hooks[eventName] = nextGroups;
    else delete config.hooks[eventName];
  }
}

function ensureUpstreamGptTaste(codexHome, explicitDir) {
  if (explicitDir) {
    const resolved = path.resolve(explicitDir);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Upstream gpt-with-taste directory not found: ${resolved}`);
    }
    return { dir: resolved, cloned: false, custom: true };
  }
  const defaultDir = path.join(codexHome, 'gpt-with-taste');
  if (fs.existsSync(defaultDir) && fs.statSync(defaultDir).isDirectory()) {
    return { dir: defaultDir, cloned: false, custom: false };
  }
  fs.mkdirSync(codexHome, { recursive: true });
  execFileSync('git', ['clone', '--depth', '1', UPSTREAM_GPT_TASTE_REPO, defaultDir], { stdio: 'inherit' });
  return { dir: defaultDir, cloned: true, custom: false };
}

export function install({
  codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  nodePath = process.execPath,
  withGptTaste = false,
  removeGptTaste = false,
  gptTasteDir = null,
} = {}) {
  const installRoot = path.join(codexHome, 'hooks', 'codex-whisper');
  const coreDir = path.join(installRoot, 'core');
  copyDirectory(path.join(CORE_SRC, 'hooks/scripts'), path.join(coreDir, 'hooks/scripts'));
  copyDirectory(path.join(CORE_SRC, 'prompts'), path.join(coreDir, 'prompts'));

  // Seed visible, user-editable prompts in $CODEX_HOME/codex-whisper without overwriting existing edits.
  const userPromptsDir = ensureUserPromptsRoot(
    path.join(codexHome, 'codex-whisper'),
    path.join(CORE_SRC, 'prompts'),
  );

  const coreScript = path.join(coreDir, 'hooks/scripts/model-rules.mjs');
  const command = `${quoteArg(nodePath)} ${quoteArg(coreScript)}`;
  const hooksJsonPath = path.join(codexHome, 'hooks.json');

  let config = {};
  if (fs.existsSync(hooksJsonPath)) {
    config = JSON.parse(fs.readFileSync(hooksJsonPath, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error(`Invalid hooks.json object at ${hooksJsonPath}`);
    }
  } else {
    config.description = 'Codex Whisper model-scoped hooks.';
  }
  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) {
    config.hooks = {};
  }

  for (const eventName of CORE_EVENTS) {
    upsertHandler(config, { eventName, command }, 'model-rules.mjs');
  }

  const bridgeDir = path.join(installRoot, 'gpt-taste-bridge');
  const legacyTasteDir = path.join(installRoot, 'gpt-taste');
  let gptTasteCommand = null;
  let upstreamInfo = null;

  if (withGptTaste) {
    upstreamInfo = ensureUpstreamGptTaste(codexHome, gptTasteDir);
    copyDirectory(path.join(BRIDGE_SRC, 'hooks/scripts'), path.join(bridgeDir, 'hooks/scripts'));
    const upstreamConfigPath = path.join(bridgeDir, 'upstream.json');
    if (upstreamInfo.custom) {
      fs.writeFileSync(upstreamConfigPath, JSON.stringify({ upstreamDir: upstreamInfo.dir }, null, 2) + '\n');
    } else if (fs.existsSync(upstreamConfigPath)) {
      fs.rmSync(upstreamConfigPath, { force: true });
    }
    if (fs.existsSync(legacyTasteDir)) fs.rmSync(legacyTasteDir, { recursive: true, force: true });

    const bridgeScript = path.join(bridgeDir, 'hooks/scripts/gpt-taste-bridge.mjs');
    gptTasteCommand = `${quoteArg(nodePath)} ${quoteArg(bridgeScript)}`;
    for (const spec of BRIDGE_EVENTS) {
      upsertHandler(config, { ...spec, command: gptTasteCommand }, ['gpt-taste-bridge.mjs', 'gpt-taste.mjs']);
    }
  } else if (removeGptTaste) {
    removeHandler(config, ['gpt-taste-bridge.mjs', 'gpt-taste.mjs']);
    fs.rmSync(bridgeDir, { recursive: true, force: true });
    fs.rmSync(legacyTasteDir, { recursive: true, force: true });
  }

  fs.writeFileSync(hooksJsonPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  return { installRoot, coreDir, bridgeDir, userPromptsDir, hooksJsonPath, command, gptTasteCommand, upstreamInfo };
}

function parseCliArgs(argv) {
  let help = false;
  let withGptTaste = false;
  let removeGptTaste = false;
  let gptTasteDir = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--with-gpt-taste') withGptTaste = true;
    else if (arg === '--without-gpt-taste') removeGptTaste = true;
    else if (arg === '--gpt-taste-dir') {
      gptTasteDir = argv[i + 1];
      if (!gptTasteDir || gptTasteDir.startsWith('--')) {
        throw new Error('Missing path after --gpt-taste-dir');
      }
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (withGptTaste && removeGptTaste) {
    throw new Error('Cannot combine --with-gpt-taste and --without-gpt-taste');
  }
  if (gptTasteDir && !withGptTaste) {
    throw new Error('--gpt-taste-dir requires --with-gpt-taste');
  }
  return { help, withGptTaste, removeGptTaste, gptTasteDir };
}

if (isMainModule(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node install.mjs [--with-gpt-taste [--gpt-taste-dir <path>] | --without-gpt-taste]');
    process.exit(0);
  }
  const result = install(args);
  console.log(`Installed codex-whisper core into ${result.coreDir}`);
  console.log(`User prompts ready at ${result.userPromptsDir}`);
  if (result.gptTasteCommand) {
    const action = result.upstreamInfo?.cloned ? 'Cloned' : 'Linked';
    console.log(`${action} upstream NB-Corp/gpt-with-taste at ${result.upstreamInfo?.dir}`);
    console.log(`Installed optional GPT-only bridge into ${result.bridgeDir}`);
  } else if (args.removeGptTaste) {
    console.log('Removed optional GPT-only bridge (your upstream gpt-with-taste checkout was kept)');
  }
  console.log(`Updated ${result.hooksJsonPath}`);
  console.log('Next step: open Settings -> Hooks (or run /hooks in Codex CLI) and trust the installed hooks.');
}
