import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { install } from '../install.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'hooks', 'model-rules.mjs');
const run = (payload) => JSON.parse(
  execFileSync(process.execPath, [script], { input: JSON.stringify(payload), encoding: 'utf8' })
);

test('excludes OpenAI GPT, Codex, o-series, and missing models across all events', () => {
  const excluded = [
    'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna',
    'gpt-image-2', 'GPT-6.2', 'codex-auto-review', 'o3-mini', 'o4-mini', '',
  ];
  for (const model of excluded) {
    for (const hook_event_name of ['SessionStart', 'UserPromptSubmit', 'SubagentStart']) {
      assert.deepEqual(run({ hook_event_name, model }), { continue: true }, `${hook_event_name}:${model}`);
    }
  }
});

test('injects non-GPT rules and buddy persona for Gemini main threads', () => {
  for (const model of ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'Gemini-2.5-Flash']) {
    const ss = run({ hook_event_name: 'SessionStart', model });
    assert.equal(ss.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.match(ss.hookSpecificOutput.additionalContext, /## Language and Output/);
    assert.match(ss.hookSpecificOutput.additionalContext, /## Long-Running Task Progress/);
    assert.match(ss.hookSpecificOutput.additionalContext, /## File Editing/);
    assert.match(ss.hookSpecificOutput.additionalContext, /轻松搭子风/);

    const ups = run({ hook_event_name: 'UserPromptSubmit', model });
    assert.equal(ups.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(ups.hookSpecificOutput.additionalContext, /轻松搭子风/);
    assert.doesNotMatch(ups.hookSpecificOutput.additionalContext, /## File Editing/);
    assert.doesNotMatch(ups.hookSpecificOutput.additionalContext, /## Long-Running Task Progress/);
  }
});

test('injects non-GPT rules only once on SessionStart for Claude and DeepSeek main threads', () => {
  for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'deepseek-v4.1-flash']) {
    const ss = run({ hook_event_name: 'SessionStart', model });
    assert.equal(ss.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.match(ss.hookSpecificOutput.additionalContext, /## Language and Output/);
    assert.match(ss.hookSpecificOutput.additionalContext, /## Long-Running Task Progress/);
    assert.match(ss.hookSpecificOutput.additionalContext, /## File Editing/);
    assert.doesNotMatch(ss.hookSpecificOutput.additionalContext, /轻松搭子风/);
    assert.deepEqual(run({ hook_event_name: 'UserPromptSubmit', model }), { continue: true });
  }
});

test('gives non-GPT subagents File Editing only and keeps them out of main persona', () => {
  for (const model of ['gemini-4-neon', 'gemini-4-hydrogen', 'claude-opus-5-5', 'deepseek-v4.1-flash']) {
    const sub = run({ hook_event_name: 'SubagentStart', model });
    assert.equal(sub.hookSpecificOutput.hookEventName, 'SubagentStart');
    assert.match(sub.hookSpecificOutput.additionalContext, /## File Editing/);
    assert.doesNotMatch(sub.hookSpecificOutput.additionalContext, /## Long-Running Task Progress/);
    assert.doesNotMatch(sub.hookSpecificOutput.additionalContext, /轻松搭子风/);
  }
  assert.deepEqual(run({ hook_event_name: 'UserPromptSubmit', model: 'gemini-4-neon', agent_id: 'sub_1' }), { continue: true });
  assert.deepEqual(run({ hook_event_name: 'SessionStart', model: 'gemini-4-neon', agent_id: 'sub_1' }), { continue: true });
  assert.deepEqual(run({ hook_event_name: 'PostToolUse', model: 'gemini-4-neon' }), { continue: true });
});

test('install.mjs merges hooks.json idempotently while preserving unrelated hooks', () => {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-whisper-test-'));
  try {
    const hooksJson = path.join(tempHome, 'hooks.json');
    fs.writeFileSync(hooksJson, JSON.stringify({
      hooks: {
        SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'echo keep-me' }] }],
      },
    }, null, 2));

    const first = install({ codexHome: tempHome });
    const second = install({ codexHome: tempHome });
    assert.equal(first.command, second.command);

    const parsed = JSON.parse(fs.readFileSync(hooksJson, 'utf8'));
    assert.equal(parsed.hooks.SessionStart.length, 2);
    assert.equal(parsed.hooks.SessionStart[0].hooks[0].command, 'echo keep-me');
    assert.equal(parsed.hooks.UserPromptSubmit.length, 1);
    assert.equal(parsed.hooks.SubagentStart.length, 1);

    const out = JSON.parse(execSync(second.command, {
      input: JSON.stringify({ hook_event_name: 'SessionStart', model: 'gemini-4-neon' }),
      encoding: 'utf8',
    }));
    assert.match(out.hookSpecificOutput.additionalContext, /轻松搭子风/);
    assert.match(out.hookSpecificOutput.additionalContext, /## File Editing/);
  } finally {
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
});

test('Codex plugin and marketplace manifests reference valid local assets and hooks', () => {
  const marketplace = JSON.parse(fs.readFileSync(path.join(root, '.agents/plugins/marketplace.json'), 'utf8'));
  const plugin = JSON.parse(fs.readFileSync(path.join(root, '.codex-plugin/plugin.json'), 'utf8'));
  const hooksConfig = JSON.parse(fs.readFileSync(path.join(root, plugin.hooks), 'utf8'));

  assert.equal(marketplace.name, 'codex-whisper');
  assert.equal(marketplace.plugins[0].name, plugin.name);
  assert.equal(marketplace.plugins[0].source.source, 'local');
  assert.equal(marketplace.plugins[0].source.path, './');

  for (const rel of [plugin.hooks, plugin.interface.logo, plugin.interface.logoDark, plugin.interface.composerIcon]) {
    assert.ok(rel.startsWith('./'), `Expected ./-prefixed path: ${rel}`);
    assert.ok(fs.existsSync(path.join(root, rel)), `Missing referenced file: ${rel}`);
  }

  for (const eventName of ['SessionStart', 'UserPromptSubmit', 'SubagentStart']) {
    const cmd = hooksConfig.hooks[eventName][0].hooks[0].command;
    assert.match(cmd, /\$\{PLUGIN_ROOT\}\/hooks\/model-rules\.mjs/);
  }

  const cmd = hooksConfig.hooks.SessionStart[0].hooks[0].command;
  const out = JSON.parse(execSync(cmd, {
    env: { ...process.env, PLUGIN_ROOT: root },
    input: JSON.stringify({ hook_event_name: 'SessionStart', model: 'gemini-4-neon' }),
    encoding: 'utf8',
  }));
  assert.match(out.hookSpecificOutput.additionalContext, /轻松搭子风/);
  assert.match(out.hookSpecificOutput.additionalContext, /## File Editing/);
});
