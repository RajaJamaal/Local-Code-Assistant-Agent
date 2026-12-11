// SEC-6: a workspace cannot choose which program the extension runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'));
const settings = manifest.contributes.configuration.properties;

for (const key of ['pythonPath', 'workingDirectory', 'allowCommands', 'ollamaUrl']) {
  test(`localCodeAssistant.${key} is machine-scoped`, () => {
    assert.equal(settings[`localCodeAssistant.${key}`].scope, 'machine');
  });
}

test('the agent is the lca package: there is no script path or backend to set', () => {
  assert.equal(settings['localCodeAssistant.cliPath'], undefined);
  assert.equal(settings['localCodeAssistant.backend'], undefined);
  assert.deepEqual(settings['localCodeAssistant.toolCalling'].enum, ['constrained', 'native']);
});

test('the extension is disabled in untrusted workspaces', () => {
  assert.equal(manifest.capabilities?.untrustedWorkspaces?.supported, false);
});

test('commands are off unless the user turns them on (ADR-0008)', () => {
  assert.equal(settings['localCodeAssistant.allowCommands'].default, false);
});

test('the extension starts only when it is used (PERF-4)', () => {
  assert.equal(manifest.activationEvents.includes('onStartupFinished'), false);
  assert.equal(manifest.activationEvents.includes('*'), false);
});
