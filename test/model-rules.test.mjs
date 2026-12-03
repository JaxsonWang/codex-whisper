import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { install } from '../install.mjs';
import { evaluateEvent, resolvePersona } from '../plugins/codex-whisper/hooks/scripts/model-rules.mjs';
import { evaluateBridge } from '../plugins/codex-whisper-gpt-taste/hooks/scripts/gpt-taste-bridge.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const corePluginRoot = path.join(root, 'plugins/codex-whisper');
const bridgePluginRoot = path.join(root, 'plugins/codex-whisper-gpt-taste');
const coreScript = path.join(corePluginRoot, 'hooks/scripts/model-rules.mjs');
const bridgeScript = path.join(bridgePluginRoot, 'hooks/scripts/gpt-taste-bridge.mjs');

const emptyCodexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-whisper-empty-home-'));
test.after(() => fs.rmSync(emptyCodexHome, { recursive: true, force: true }));

const isolatedEnv = (extra = {}) => ({
  ...process.env,
  CODEX_HOME: emptyCodexHome,
  CODEX_WHISPER_PROMPTS_DIR: '',
  GPT_WITH_TASTE_DIR: '',
  ...extra,
});

const runCore = (payload, env = {}) => JSON.parse(
  execFileSync(process.execPath, [coreScript], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: isolatedEnv(env),
  })
);

const runBridge = (payload, env = {}) => JSON.parse(
  execFileSync(process.execPath, [bridgeScript], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: isolatedEnv(env),
  })
);

function createMockUpstreamGptTaste() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-gpt-with-taste-'));
  fs.mkdirSync(path.join(dir, 'prompts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'prompts/main.md'), '# Mock Upstream Main Prompt');
  fs.writeFileSync(path.join(dir, 'prompts/sub.md'), '# Mock Upstream Sub Prompt');
  fs.writeFileSync(path.join(dir, 'prompts/user-steer.md'), 'Mock user steer');
  fs.writeFileSync(path.join(dir, 'prompts/sub-steer.md'), 'Mock sub steer');
  fs.writeFileSync(path.join(dir, 'prompts/agent-steer.md'), 'Mock agent steer');
  fs.writeFileSync(path.join(dir, 'hooks/steer.mjs'), [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    'export function handleHook(event, promptsDir, dataDir) {',
    '  const name = event.hook_event_name;',
    "  if (name === 'SubagentStart') {",
    '    if (dataDir && event.agent_id && event.turn_id) {',
    '      fs.mkdirSync(dataDir, { recursive: true });',
    "      fs.writeFileSync(path.join(dataDir, event.agent_id + '.json'), JSON.stringify({ turnId: event.turn_id }));",
    '    }',
    "    const text = fs.readFileSync(path.join(promptsDir, 'sub-steer.md'), 'utf8').trim();",
    "    return { continue: true, hookSpecificOutput: { hookEventName: name, additionalContext: '<mock-sub-steer>\\n' + text + '\\n</mock-sub-steer>' } };",
    '  }',
    "  if (name === 'UserPromptSubmit') {",
    '    if (event.agent_id) {',
    "      const stateFile = dataDir ? path.join(dataDir, event.agent_id + '.json') : null;",
    '      if (stateFile && fs.existsSync(stateFile)) {',
    "        const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));",
    '        fs.rmSync(stateFile, { force: true });',
    '        if (saved.turnId === event.turn_id) return { continue: true };',
    '      }',
    "      const text = fs.readFileSync(path.join(promptsDir, 'sub-steer.md'), 'utf8').trim();",
    "      return { continue: true, hookSpecificOutput: { hookEventName: name, additionalContext: '<mock-sub-steer>\\n' + text + '\\n</mock-sub-steer>' } };",
    '    }',
    "    const text = fs.readFileSync(path.join(promptsDir, 'user-steer.md'), 'utf8').trim();",
    "    return { continue: true, hookSpecificOutput: { hookEventName: name, additionalContext: '<mock-user-steer>\\n' + text + '\\n</mock-user-steer>' } };",
    '  }',
    "  if (name === 'PostToolUse') {",
    '    if (event.tool_response?.timed_out !== false) return { continue: true };',
    "    const text = fs.readFileSync(path.join(promptsDir, 'agent-steer.md'), 'utf8').trim();",
    "    return { continue: true, hookSpecificOutput: { hookEventName: name, additionalContext: '<mock-agent-steer>\\n' + text + '\\n</mock-agent-steer>' } };",
    '  }',
    '  return { continue: true };',
    '}',
  ].join('\n'));
  return dir;
}

test('excludes OpenAI GPT, Codex, o-series, provider-prefixed GPT, and missing models', () => {
  const excluded = [
    'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna',
    'openai/gpt-6.1-sol', 'gpt-image-2', 'GPT-6.2', 'codex-auto-review', 'o3-mini', 'o4-mini', '',
  ];
  for (const model of excluded) {
    for (const hook_event_name of ['SessionStart', 'UserPromptSubmit', 'SubagentStart']) {
      assert.deepEqual(runCore({ hook_event_name, model }), { continue: true }, `${hook_event_name}:${model}`);
    }
  }
});

test('injects merged non-gpt.md and buddy persona for Gemini main threads including provider prefixes', () => {
  for (const model of ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'google/gemini-2.5-pro']) {
    const ss = runCore({ hook_event_name: 'SessionStart', model });
    assert.equal(ss.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.match(ss.hookSpecificOutput.additionalContext, /## Language and Output/);
    assert.match(ss.hookSpecificOutput.additionalContext, /## Long-Running Task Progress/);
    assert.match(ss.hookSpecificOutput.additionalContext, /## File Editing/);
    assert.match(ss.hookSpecificOutput.additionalContext, /轻松搭子风/);

    const ups = runCore({ hook_event_name: 'UserPromptSubmit', model });
    assert.equal(ups.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(ups.hookSpecificOutput.additionalContext, /轻松搭子风/);
    assert.doesNotMatch(ups.hookSpecificOutput.additionalContext, /## File Editing/);
  }
});

test('injects non-gpt.md only once on SessionStart for Claude and DeepSeek without personas', () => {
  for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'deepseek-v4.1-flash', 'deepseek/deepseek-r1']) {
    const ss = runCore({ hook_event_name: 'SessionStart', model });
    assert.equal(ss.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.match(ss.hookSpecificOutput.additionalContext, /## Language and Output/);
    assert.match(ss.hookSpecificOutput.additionalContext, /## Long-Running Task Progress/);
    assert.match(ss.hookSpecificOutput.additionalContext, /## File Editing/);
    assert.doesNotMatch(ss.hookSpecificOutput.additionalContext, /轻松搭子风/);
    assert.deepEqual(runCore({ hook_event_name: 'UserPromptSubmit', model }), { continue: true });
  }
});

test('gives non-GPT subagents merged non-gpt.md without main persona', () => {
  for (const model of ['gemini-4-neon', 'gemini-4-hydrogen', 'claude-opus-5-5', 'deepseek-v4.1-flash']) {
    const sub = runCore({ hook_event_name: 'SubagentStart', model });
    assert.equal(sub.hookSpecificOutput.hookEventName, 'SubagentStart');
    assert.match(sub.hookSpecificOutput.additionalContext, /## File Editing/);
    assert.doesNotMatch(sub.hookSpecificOutput.additionalContext, /轻松搭子风/);
  }
  assert.deepEqual(runCore({ hook_event_name: 'UserPromptSubmit', model: 'gemini-4-neon', agent_id: 'sub_1' }), { continue: true });
  assert.deepEqual(runCore({ hook_event_name: 'SessionStart', model: 'gemini-4-neon', agent_id: 'sub_1' }), { continue: true });
});

test('dynamically matches <prefix>-persona.md, prefers longest prefix, and supports user overlays & empty opt-out', () => {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-whisper-overlay-'));
  const userPersonas = path.join(tempHome, 'codex-whisper/personas');
  try {
    fs.mkdirSync(userPersonas, { recursive: true });
    fs.writeFileSync(path.join(userPersonas, 'deepseek-persona.md'), 'DeepSeek buddy persona');
    fs.writeFileSync(path.join(userPersonas, 'gemini-4-neon-persona.md'), 'Neon special persona');
    fs.writeFileSync(path.join(userPersonas, 'gemini-4-carbon-persona.md'), '   \n  ');

    // DeepSeek picks up user-defined deepseek-persona.md seamlessly in plugin mode.
    const dsPrompt = runCore({ hook_event_name: 'UserPromptSubmit', model: 'deepseek-v4.1-flash' }, { CODEX_HOME: tempHome });
    assert.equal(dsPrompt.hookSpecificOutput.additionalContext, 'DeepSeek buddy persona');

    // Longest prefix wins for gemini-4-neon, while gemini-4-hydrogen still uses built-in gemini-persona.md.
    const neonPrompt = runCore({ hook_event_name: 'UserPromptSubmit', model: 'gemini-4-neon' }, { CODEX_HOME: tempHome });
    assert.equal(neonPrompt.hookSpecificOutput.additionalContext, 'Neon special persona');

    const hydrogenPrompt = runCore({ hook_event_name: 'UserPromptSubmit', model: 'gemini-4-hydrogen' }, { CODEX_HOME: tempHome });
    assert.match(hydrogenPrompt.hookSpecificOutput.additionalContext, /轻松搭子风/);

    // Empty gemini-4-carbon-persona.md explicitly opts gemini-4-carbon out of built-in gemini-persona.md.
    const carbonPrompt = runCore({ hook_event_name: 'UserPromptSubmit', model: 'gemini-4-carbon' }, { CODEX_HOME: tempHome });
    assert.deepEqual(carbonPrompt, { continue: true });

    // Unit-level resolvePersona + evaluateEvent check with explicit prompt dirs.
    assert.equal(resolvePersona('deepseek/deepseek-r1', userPersonas)?.text, 'DeepSeek buddy persona');
    const dsSession = evaluateEvent(
      { hook_event_name: 'SessionStart', model: 'deepseek-v4.1-flash' },
      [path.join(tempHome, 'codex-whisper'), path.join(corePluginRoot, 'prompts')]
    );
    assert.match(dsSession.hookSpecificOutput.additionalContext, /## File Editing/);
    assert.match(dsSession.hookSpecificOutput.additionalContext, /DeepSeek buddy persona/);
  } finally {
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
});

test('zero-copy gpt-taste bridge no-ops without upstream, skips non-GPT, and delegates to local upstream for GPT only', async () => {
  assert.deepEqual(runBridge({ hook_event_name: 'SessionStart', model: 'gpt-6.1-sol' }), { continue: true });

  const mockUpstream = createMockUpstreamGptTaste();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-whisper-bridge-state-'));
  try {
    for (const model of ['gemini-4-neon', 'claude-opus-5-5', 'deepseek-v4.1-flash', '']) {
      for (const hook_event_name of ['SessionStart', 'UserPromptSubmit', 'SubagentStart', 'PostToolUse']) {
        assert.deepEqual(
          runBridge({ hook_event_name, model, tool_name: 'wait_agent', tool_response: { timed_out: false } }, {
            GPT_WITH_TASTE_DIR: mockUpstream,
            PLUGIN_DATA: stateDir,
          }),
          { continue: true }
        );
      }
    }

    const env = { GPT_WITH_TASTE_DIR: mockUpstream, PLUGIN_DATA: stateDir };
    const mainStart = runBridge({ hook_event_name: 'SessionStart', model: 'gpt-6.1-sol' }, env);
    assert.equal(mainStart.hookSpecificOutput.additionalContext, '# Mock Upstream Main Prompt');

    const mainPrompt = runBridge({ hook_event_name: 'UserPromptSubmit', model: 'gpt-6-astra', session_id: 's1', turn_id: 't1' }, env);
    assert.match(mainPrompt.hookSpecificOutput.additionalContext, /<mock-user-steer>/);

    const subStart = runBridge({ hook_event_name: 'SubagentStart', model: 'gpt-6-luna', session_id: 's1', agent_id: 'a1', turn_id: 't2' }, env);
    assert.match(subStart.hookSpecificOutput.additionalContext, /# Mock Upstream Sub Prompt/);
    assert.match(subStart.hookSpecificOutput.additionalContext, /<mock-sub-steer>/);

    const subDup = runBridge({ hook_event_name: 'UserPromptSubmit', model: 'gpt-6-luna', session_id: 's1', agent_id: 'a1', turn_id: 't2' }, env);
    assert.deepEqual(subDup, { continue: true });

    const subNext = runBridge({ hook_event_name: 'UserPromptSubmit', model: 'gpt-6-luna', session_id: 's1', agent_id: 'a1', turn_id: 't3' }, env);
    assert.match(subNext.hookSpecificOutput.additionalContext, /<mock-sub-steer>/);

    const waitDone = await evaluateBridge({
      hook_event_name: 'PostToolUse',
      model: 'gpt-6.1-terra',
      tool_name: 'collaboration.wait_agent',
      tool_response: { timed_out: false, message: 'Wait completed.' },
    }, { upstreamDir: mockUpstream, dataDir: stateDir });
    assert.match(waitDone.hookSpecificOutput.additionalContext, /<mock-agent-steer>/);

    const waitTimeout = await evaluateBridge({
      hook_event_name: 'PostToolUse',
      model: 'gpt-6.1-terra',
      tool_name: 'wait_agent',
      tool_response: { timed_out: true },
    }, { upstreamDir: mockUpstream, dataDir: stateDir });
    assert.deepEqual(waitTimeout, { continue: true });
  } finally {
    fs.rmSync(mockUpstream, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('install.mjs uses layered dirs, wires optional upstream bridge without copying prompts, and works through symlinks', () => {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-whisper-install-'));
  const mockUpstream = createMockUpstreamGptTaste();
  try {
    const hooksJson = path.join(tempHome, 'hooks.json');
    fs.writeFileSync(hooksJson, JSON.stringify({
      hooks: {
        SessionStart: [
          { matcher: 'startup', hooks: [{ type: 'command', command: 'echo keep-me' }] },
          { hooks: [{ type: 'command', command: "node '/old/flat/hooks/model-rules.mjs'", timeout: 15 }] },
        ],
      },
    }, null, 2));

    const first = install({ codexHome: tempHome });
    assert.equal(first.gptTasteCommand, null);
    assert.ok(fs.existsSync(path.join(first.coreDir, 'prompts/shared/non-gpt.md')));
    assert.ok(fs.existsSync(path.join(first.coreDir, 'prompts/personas/gemini-persona.md')));
    assert.ok(!fs.existsSync(first.bridgeDir));

    // Add a user custom persona and ensure upgrading preserves it.
    const customPersona = path.join(first.coreDir, 'prompts/personas/deepseek-persona.md');
    fs.writeFileSync(customPersona, 'Custom DeepSeek vibe');

    const withBridge = install({ codexHome: tempHome, withGptTaste: true, gptTasteDir: mockUpstream });
    assert.ok(withBridge.gptTasteCommand);
    assert.equal(fs.readFileSync(customPersona, 'utf8'), 'Custom DeepSeek vibe');
    assert.ok(!fs.existsSync(path.join(withBridge.bridgeDir, 'prompts')), 'bridge must not vendor prompts');

    const parsed = JSON.parse(fs.readFileSync(hooksJson, 'utf8'));
    assert.equal(parsed.hooks.SessionStart.length, 3);
    assert.equal(parsed.hooks.SessionStart[0].hooks[0].command, 'echo keep-me');
    assert.equal(parsed.hooks.SessionStart[1].hooks[0].command, withBridge.command);
    assert.equal(parsed.hooks.SessionStart[2].hooks[0].additionalContextLimit, 10000);
    assert.equal(parsed.hooks.PostToolUse.length, 1);

    const outDeepSeek = JSON.parse(execSync(withBridge.command, {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', model: 'deepseek-v4.1-flash' }),
      encoding: 'utf8',
      env: isolatedEnv({ CODEX_HOME: tempHome }),
    }));
    assert.equal(outDeepSeek.hookSpecificOutput.additionalContext, 'Custom DeepSeek vibe');

    const outGpt = JSON.parse(execSync(withBridge.gptTasteCommand, {
      input: JSON.stringify({ hook_event_name: 'SessionStart', model: 'gpt-6.1-sol' }),
      encoding: 'utf8',
      env: isolatedEnv({ CODEX_HOME: tempHome }),
    }));
    assert.equal(outGpt.hookSpecificOutput.additionalContext, '# Mock Upstream Main Prompt');

    install({ codexHome: tempHome, removeGptTaste: true });
    const afterRemove = JSON.parse(fs.readFileSync(hooksJson, 'utf8'));
    assert.equal(afterRemove.hooks.SessionStart.length, 2);
    assert.equal(afterRemove.hooks.PostToolUse, undefined);
    assert.ok(!fs.existsSync(first.bridgeDir));
    assert.ok(fs.existsSync(mockUpstream), 'removing bridge must preserve user upstream clone');
  } finally {
    fs.rmSync(tempHome, { recursive: true, force: true });
    fs.rmSync(mockUpstream, { recursive: true, force: true });
  }
});

test('Codex marketplace lists core & zero-copy bridge plugins with valid assets and hooks', () => {
  const marketplace = JSON.parse(fs.readFileSync(path.join(root, '.agents/plugins/marketplace.json'), 'utf8'));
  assert.equal(marketplace.name, 'codex-whisper');
  assert.deepEqual(
    marketplace.plugins.map((entry) => ({ name: entry.name, path: entry.source.path })),
    [
      { name: 'codex-whisper', path: './plugins/codex-whisper' },
      { name: 'codex-whisper-gpt-taste', path: './plugins/codex-whisper-gpt-taste' },
    ]
  );

  // Guardrail: verify zero third-party prompt files are bundled in the bridge plugin.
  assert.ok(!fs.existsSync(path.join(bridgePluginRoot, 'prompts')));

  const mockUpstream = createMockUpstreamGptTaste();
  try {
    for (const entry of marketplace.plugins) {
      const pluginDir = path.join(root, entry.source.path);
      const plugin = JSON.parse(fs.readFileSync(path.join(pluginDir, '.codex-plugin/plugin.json'), 'utf8'));
      assert.equal(plugin.name, entry.name);

      for (const rel of [plugin.hooks, plugin.interface.logo, plugin.interface.logoDark, plugin.interface.composerIcon]) {
        assert.ok(rel.startsWith('./'), `Expected ./-prefixed path: ${rel}`);
        assert.ok(fs.existsSync(path.join(pluginDir, rel)), `Missing referenced file: ${rel}`);
      }

      const hooksConfig = JSON.parse(fs.readFileSync(path.join(pluginDir, plugin.hooks), 'utf8'));
      const startCmd = hooksConfig.hooks.SessionStart[0].hooks[0].command;
      assert.match(startCmd, /\$\{PLUGIN_ROOT\}\/hooks\/scripts\//);

      const sampleModel = entry.name === 'codex-whisper' ? 'gemini-4-neon' : 'gpt-6.1-sol';
      const out = JSON.parse(execSync(startCmd, {
        env: isolatedEnv({ PLUGIN_ROOT: pluginDir, GPT_WITH_TASTE_DIR: mockUpstream }),
        input: JSON.stringify({ hook_event_name: 'SessionStart', model: sampleModel }),
        encoding: 'utf8',
      }));
      assert.ok(out.hookSpecificOutput.additionalContext.length > 0);
    }
  } finally {
    fs.rmSync(mockUpstream, { recursive: true, force: true });
  }

  const bridgeHooks = JSON.parse(fs.readFileSync(path.join(bridgePluginRoot, 'hooks/hooks.json'), 'utf8'));
  assert.equal(bridgeHooks.hooks.SessionStart[0].hooks[0].additionalContextLimit, 10000);
  assert.equal(bridgeHooks.hooks.SubagentStart[0].hooks[0].additionalContextLimit, 10000);
});
