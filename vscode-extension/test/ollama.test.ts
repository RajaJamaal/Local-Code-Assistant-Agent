// Phase 5: the status bar and the model picker read Ollama's status.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkOllama,
  describeStatus,
  FetchJson,
  formatSize,
  modelPicks,
  OllamaStatus,
  resolveOllamaUrl,
  sameModel,
} from '../src/lib/ollama';

const TAGS = {
  models: [
    { name: 'qwen2.5-coder:3b', size: 1_929_912_432, details: { parameter_size: '3.1B', quantization_level: 'Q4_K_M' } },
    { name: 'phi4-mini:3.8b', size: 2_491_876_774, details: { parameter_size: '3.8B', quantization_level: 'Q4_K_M' } },
    { evil: '<img>' },
    { model: 'llama3.2' },
  ],
};

function server(replies: Record<string, unknown>): { fetchJson: FetchJson; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetchJson: async (url) => {
      urls.push(url);
      const path = new URL(url).pathname;
      if (!(path in replies)) throw new Error('HTTP 404');
      const reply = replies[path];
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
}

test('the Ollama URL follows the agent: setting, then OLLAMA_HOST, then the default', () => {
  assert.equal(resolveOllamaUrl('', undefined), 'http://127.0.0.1:11434');
  assert.equal(resolveOllamaUrl('http://gpu-box:8080/', 'ignored:1'), 'http://gpu-box:8080');
  assert.equal(resolveOllamaUrl(undefined, '0.0.0.0'), 'http://127.0.0.1:11434');
  assert.equal(resolveOllamaUrl(undefined, 'localhost:9999'), 'http://localhost:9999');
  assert.equal(resolveOllamaUrl('https://ollama.example/proxy/', undefined), 'https://ollama.example/proxy');
});

test('only plain http and https URLs are used', () => {
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://host', 'http://user:pw@host:1', 'http://[bad']) {
    assert.equal(resolveOllamaUrl(bad, undefined), undefined, bad);
  }
});

test('a running server reports its version, models and loaded models', async () => {
  const { fetchJson, urls } = server({
    '/api/version': { version: '0.13.1' },
    '/api/tags': TAGS,
    '/api/ps': { models: [{ name: 'phi4-mini:3.8b' }] },
  });
  const status = await checkOllama('http://127.0.0.1:11434', fetchJson);
  assert.equal(status.state, 'online');
  assert.ok(status.state === 'online');
  assert.equal(status.version, '0.13.1');
  assert.deepEqual(
    status.models.map((m) => m.name),
    ['llama3.2', 'phi4-mini:3.8b', 'qwen2.5-coder:3b'],
    'sorted, and malformed entries skipped'
  );
  assert.equal(status.models[1].parameterSize, '3.8B');
  assert.deepEqual(status.loaded, ['phi4-mini:3.8b']);
  assert.deepEqual(urls.sort(), [
    'http://127.0.0.1:11434/api/ps',
    'http://127.0.0.1:11434/api/tags',
    'http://127.0.0.1:11434/api/version',
  ]);
});

test('an unreachable server is offline, and a partial one still online', async () => {
  const down = await checkOllama('http://127.0.0.1:1', server({ '/api/version': new Error('ECONNREFUSED') }).fetchJson);
  assert.deepEqual(down, { state: 'offline', url: 'http://127.0.0.1:1', error: 'ECONNREFUSED' });
  const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const viaFetch = await checkOllama('http://h', server({ '/api/version': refused }).fetchJson);
  assert.ok(viaFetch.state === 'offline');
  assert.equal(viaFetch.error, 'ECONNREFUSED', "fetch's hidden cause is shown");
  const partial = await checkOllama('http://h', server({ '/api/version': 'odd', '/api/tags': TAGS }).fetchJson);
  assert.ok(partial.state === 'online');
  assert.equal(partial.version, undefined);
  assert.deepEqual(partial.loaded, []);
});

test('a server that never answers times out', async () => {
  const hang: FetchJson = (_url, signal) =>
    new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const status = await checkOllama('http://h', hang, 20);
  assert.equal(status.state, 'offline');
});

test('model names match with or without the latest tag', () => {
  assert.ok(sameModel('llama3.2', 'llama3.2:latest'));
  assert.ok(sameModel('Phi4-Mini:3.8b', 'phi4-mini:3.8b'));
  assert.equal(sameModel('phi4-mini', 'phi4-mini:3.8b'), false);
});

test('the status bar says what is wrong and what to do', () => {
  const online: OllamaStatus = {
    state: 'online',
    url: 'http://127.0.0.1:11434',
    version: '0.13.1',
    models: [{ name: 'phi4-mini:3.8b' }],
    loaded: [],
  };
  const offline: OllamaStatus = { state: 'offline', url: 'http://127.0.0.1:11434', error: 'ECONNREFUSED' };

  assert.match(describeStatus(undefined, 'phi4-mini:3.8b').text, /sync~spin/);
  const down = describeStatus(offline, 'phi4-mini:3.8b');
  assert.equal(down.text, '$(circle-slash) Ollama offline');
  assert.ok(down.warning);
  assert.match(down.tooltip, /systemctl start ollama/);

  const missing = describeStatus(online, 'qwen2.5-coder:3b');
  assert.ok(missing.warning);
  assert.match(missing.tooltip, /ollama pull qwen2\.5-coder:3b/);

  assert.equal(describeStatus(online, 'phi4-mini:3.8b').text, '$(circle-large-outline) phi4-mini:3.8b');
  assert.equal(describeStatus({ ...online, loaded: ['phi4-mini:3.8b'] }, 'phi4-mini:3.8b').text, '$(pass-filled) phi4-mini:3.8b');
  assert.match(describeStatus(online, 'phi4-mini:3.8b', true).text, /sync~spin/);
});

test('the picker lists the current model first with its facts', () => {
  const picks = modelPicks(
    [
      { name: 'llama3.2:latest', sizeBytes: 2_019_393_189 },
      { name: 'phi4-mini:3.8b', sizeBytes: 2_491_876_774, parameterSize: '3.8B', quantization: 'Q4_K_M' },
    ],
    ['llama3.2:latest'],
    'phi4-mini:3.8b'
  );
  assert.deepEqual(
    picks.map((p) => p.name),
    ['phi4-mini:3.8b', 'llama3.2:latest']
  );
  assert.equal(picks[0].label, '$(check) phi4-mini:3.8b');
  assert.equal(picks[0].description, '3.8B · Q4_K_M · 2.5 GB');
  assert.equal(picks[0].detail, 'in use');
  assert.equal(picks[1].detail, 'loaded in memory');
});

test('sizes read like Ollama lists them', () => {
  assert.equal(formatSize(2_491_876_774), '2.5 GB');
  assert.equal(formatSize(512), '512 B');
  assert.equal(formatSize(45_000_000), '45 MB');
  assert.equal(formatSize(undefined), undefined);
});
