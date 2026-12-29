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

// UX-9, ADR-0027: Clear history and Stop sit in the view's title bar; the temperature is a setting.
test("Clear History and Stop are in the view's title bar, Stop only while a request runs", () => {
  const menu = manifest.contributes.menus['view/title'] as Array<{ command: string; when: string }>;
  const when = (command: string) => menu.find((item) => item.command === command)?.when;
  assert.equal(when('localCodeAssistant.clearHistory'), 'view == localCodeAssistant.history');
  assert.equal(when('localCodeAssistant.stop'), 'view == localCodeAssistant.history && localCodeAssistant.running');
  const commands = manifest.contributes.commands as Array<{ command: string; icon?: string; enablement?: string }>;
  const stop = commands.find((c) => c.command === 'localCodeAssistant.stop');
  assert.equal(stop?.enablement, 'localCodeAssistant.running');
  assert.ok(commands.every((c) => !['localCodeAssistant.clearHistory', 'localCodeAssistant.stop'].includes(c.command) || c.icon));
});

test('the temperature is an advanced setting whose default is the one the evaluation measures', () => {
  const temperature = settings['localCodeAssistant.temperature'];
  assert.equal(temperature.default, 0.1);
  assert.equal(temperature.minimum, 0);
  assert.equal(temperature.maximum, 1);
  assert.match(temperature.description, /^Advanced:/);
  assert.match(settings['localCodeAssistant.toolCalling'].description, /^Advanced:/);
});
