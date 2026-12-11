// SEC-6: a workspace cannot choose which program the extension runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'));
const settings = manifest.contributes.configuration.properties;

for (const key of ['pythonPath', 'cliPath', 'workingDirectory']) {
  test(`localCodeAssistant.${key} is machine-scoped`, () => {
    assert.equal(settings[`localCodeAssistant.${key}`].scope, 'machine');
  });
}

test('the extension is disabled in untrusted workspaces', () => {
  assert.equal(manifest.capabilities?.untrustedWorkspaces?.supported, false);
});
