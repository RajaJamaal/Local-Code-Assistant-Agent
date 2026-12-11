/** Expansion of `${env:NAME|fallback}` in setting values. */

const ENV_PATTERN = /\$\{env:([^|}]+)(\|([^}]+))?\}/g;

/**
 * Replace each `${env:NAME|fallback}` in `value` with the variable's value,
 * or the fallback when it is unset or blank. Returns `fallback` when
 * `value` is empty or a pattern has no value and no fallback.
 */
export function expandEnv(value: string, fallback: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!value) return fallback;
  let unresolved = false;
  const expanded = value.replace(ENV_PATTERN, (_match, name: string, _group, inlineFallback?: string) => {
    const found = env[name];
    if (found && found.trim()) return found;
    if (inlineFallback) return inlineFallback;
    unresolved = true;
    return '';
  });
  return unresolved || !expanded ? fallback : expanded;
}
