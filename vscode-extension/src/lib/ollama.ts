/**
 * Ollama's status for the status bar and the model picker.
 *
 * Reads three endpoints of the local Ollama server: `/api/version` (is it
 * running), `/api/tags` (installed models) and `/api/ps` (models loaded in
 * memory). Nothing here imports `vscode`, and the HTTP call is passed in, so
 * the tests run without Ollama.
 */

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const DEFAULT_PORT = '11434';

/** A model installed in Ollama. */
export interface InstalledModel {
  name: string;
  sizeBytes?: number;
  parameterSize?: string;
  quantization?: string;
}

export type OllamaStatus =
  | { state: 'offline'; url: string; error: string }
  | { state: 'online'; url: string; version?: string; models: InstalledModel[]; loaded: string[] };

/** Fetches a URL and returns its parsed JSON body; rejects on a network error or a non-2xx status. */
export type FetchJson = (url: string, signal: AbortSignal) => Promise<unknown>;

/**
 * The Ollama server to use, as the agent chooses it (src/lca/agent/models.py):
 * the setting, then `OLLAMA_HOST`, then the default. `OLLAMA_HOST` may omit
 * the scheme and the port, as Ollama allows. Undefined if the value is not
 * an http or https URL.
 */
export function resolveOllamaUrl(setting: string | undefined, envHost: string | undefined): string | undefined {
  const raw = setting?.trim() || envHost?.trim() || DEFAULT_OLLAMA_URL;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  let url: URL;
  try {
    url = new URL(hasScheme ? raw : `http://${raw}`);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username || url.password) return undefined;
  if (!hasScheme && !url.port) url.port = DEFAULT_PORT;
  if (url.hostname === '0.0.0.0') url.hostname = '127.0.0.1';
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function modelsIn(body: unknown): Record<string, unknown>[] {
  return isObject(body) && Array.isArray(body.models) ? body.models.filter(isObject) : [];
}

function nameOf(entry: Record<string, unknown>): string | undefined {
  const name = typeof entry.name === 'string' ? entry.name : entry.model;
  return typeof name === 'string' && name ? name : undefined;
}

/** The installed models in a `/api/tags` reply, sorted by name; malformed entries are skipped. */
export function parseTags(body: unknown): InstalledModel[] {
  const models: InstalledModel[] = [];
  for (const entry of modelsIn(body)) {
    const name = nameOf(entry);
    if (!name) continue;
    const details = isObject(entry.details) ? entry.details : {};
    models.push({
      name,
      sizeBytes: typeof entry.size === 'number' ? entry.size : undefined,
      parameterSize: typeof details.parameter_size === 'string' ? details.parameter_size : undefined,
      quantization: typeof details.quantization_level === 'string' ? details.quantization_level : undefined,
    });
  }
  return models.sort((a, b) => a.name.localeCompare(b.name));
}

/** The names of the loaded models in a `/api/ps` reply. */
export function parseLoaded(body: unknown): string[] {
  return modelsIn(body)
    .map(nameOf)
    .filter((name): name is string => name !== undefined);
}

async function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Why a request failed: fetch hides the network error, such as ECONNREFUSED, in its cause. */
function errorText(error: unknown): string {
  const cause = isObject(error) && isObject(error.cause) ? error.cause : undefined;
  if (typeof cause?.code === 'string') return cause.code;
  if (typeof cause?.message === 'string' && cause.message) return cause.message;
  return error instanceof Error ? error.message : String(error);
}

/** Asks the Ollama server at `url` whether it runs and which models it has. Never rejects. */
export async function checkOllama(url: string, fetchJson: FetchJson, timeoutMs = 3000): Promise<OllamaStatus> {
  const get = (path: string) => withTimeout((signal) => fetchJson(`${url}${path}`, signal), timeoutMs);
  let version: unknown;
  try {
    version = await get('/api/version');
  } catch (error) {
    return { state: 'offline', url, error: errorText(error) };
  }
  // A server that answers /api/version but fails the others is still online.
  const [tags, ps] = await Promise.all([get('/api/tags').catch(() => undefined), get('/api/ps').catch(() => undefined)]);
  return {
    state: 'online',
    url,
    version: isObject(version) && typeof version.version === 'string' ? version.version : undefined,
    models: parseTags(tags),
    loaded: parseLoaded(ps),
  };
}

/** True if two Ollama model names refer to the same model: `phi4-mini` is `phi4-mini:latest`. */
export function sameModel(a: string, b: string): boolean {
  const full = (name: string) => (name.includes(':') ? name : `${name}:latest`).toLowerCase();
  return full(a) === full(b);
}

/** A size such as `2.5 GB`. */
export function formatSize(bytes: number | undefined): string | undefined {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return undefined;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** What the status bar item shows. */
export interface StatusView {
  text: string;
  tooltip: string;
  /** Show it with the warning background. */
  warning: boolean;
}

/** The status bar item for `status` and the model the next request will use. */
export function describeStatus(status: OllamaStatus | undefined, model: string, busy = false): StatusView {
  if (!status) return { text: `$(sync~spin) ${model}`, tooltip: 'Checking Ollama…', warning: false };
  if (status.state === 'offline') {
    return {
      text: '$(circle-slash) Ollama offline',
      tooltip: `Cannot reach Ollama at ${status.url} (${status.error}). Start it, for example with \`sudo systemctl start ollama\`. Click to check again.`,
      warning: true,
    };
  }
  const version = status.version ? `Ollama ${status.version}` : 'Ollama';
  const installed = status.models.some((m) => sameModel(m.name, model));
  if (!installed) {
    return {
      text: `$(warning) ${model}`,
      tooltip: `${version} at ${status.url} does not have ${model}. Install it with \`ollama pull ${model}\`, or click to choose an installed model.`,
      warning: true,
    };
  }
  const loaded = status.loaded.some((name) => sameModel(name, model));
  if (busy) return { text: `$(sync~spin) ${model}`, tooltip: `${version}: ${model} is answering. Click to choose a model.`, warning: false };
  return {
    text: `${loaded ? '$(pass-filled)' : '$(circle-large-outline)'} ${model}`,
    tooltip: `${version}: ${model} is ${loaded ? 'loaded in memory' : 'installed; it loads on the next request'}. Click to choose a model.`,
    warning: false,
  };
}

/** A model picker entry. */
export interface ModelPick {
  label: string;
  description?: string;
  detail?: string;
  name: string;
}

/** The model picker's entries: the current model first, then the others by name. */
export function modelPicks(models: InstalledModel[], loaded: string[], current: string): ModelPick[] {
  const picks = models.map((model) => {
    const isCurrent = sameModel(model.name, current);
    const facts = [model.parameterSize, model.quantization, formatSize(model.sizeBytes)].filter(Boolean);
    const notes = [isCurrent ? 'in use' : '', loaded.some((n) => sameModel(n, model.name)) ? 'loaded in memory' : ''].filter(Boolean);
    return {
      label: `${isCurrent ? '$(check) ' : ''}${model.name}`,
      description: facts.join(' · ') || undefined,
      detail: notes.join(', ') || undefined,
      name: model.name,
    };
  });
  return picks.sort((a, b) => Number(sameModel(b.name, current)) - Number(sameModel(a.name, current)));
}
