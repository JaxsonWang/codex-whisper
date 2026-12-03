#!/usr/bin/env node
// Copies codex-whisper hooks into $CODEX_HOME/hooks and merges $CODEX_HOME/hooks.json safely.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EVENTS = ['SessionStart', 'UserPromptSubmit', 'SubagentStart'];
const FILES = [
  'model-rules.mjs',
  'gemini-persona.md',
  'non-gpt-main.md',
  'non-gpt-file-editing.md',
];
const SOURCE_HOOKS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'hooks');

function quoteArg(value) {
  if (process.platform === 'win32') return `"${value.replaceAll('"', '\\"')}"`;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function install({
  codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  nodePath = process.execPath,
} = {}) {
  const targetHooksDir = path.join(codexHome, 'hooks');
  fs.mkdirSync(targetHooksDir, { recursive: true });
  for (const file of FILES) {
    fs.copyFileSync(path.join(SOURCE_HOOKS_DIR, file), path.join(targetHooksDir, file));
  }

  const scriptPath = path.join(targetHooksDir, 'model-rules.mjs');
  const command = `${quoteArg(nodePath)} ${quoteArg(scriptPath)}`;
  const hooksJsonPath = path.join(codexHome, 'hooks.json');

  let config = {};
  if (fs.existsSync(hooksJsonPath)) {
    config = JSON.parse(fs.readFileSync(hooksJsonPath, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error(`Invalid hooks.json object at ${hooksJsonPath}`);
    }
  } else {
    config.description = 'Apply model-scoped rules for non-GPT models and relaxed persona for Gemini.';
  }
  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) {
    config.hooks = {};
  }

  for (const eventName of EVENTS) {
    if (!Array.isArray(config.hooks[eventName])) config.hooks[eventName] = [];
    let updated = false;
    for (const group of config.hooks[eventName]) {
      if (!Array.isArray(group?.hooks)) continue;
      for (const handler of group.hooks) {
        if (handler?.type === 'command' && typeof handler.command === 'string' && handler.command.includes('model-rules.mjs')) {
          handler.command = command;
          handler.timeout = 15;
          updated = true;
        }
      }
    }
    if (!updated) {
      config.hooks[eventName].push({
        hooks: [{ type: 'command', command, timeout: 15 }],
      });
    }
  }

  fs.writeFileSync(hooksJsonPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  return { targetHooksDir, hooksJsonPath, command };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = install();
  console.log(`Installed codex-whisper into ${result.targetHooksDir}`);
  console.log(`Updated ${result.hooksJsonPath}`);
  console.log('Next step: open Settings -> Hooks (or run /hooks in Codex CLI) and trust the 3 model-rules.mjs hooks.');
}
