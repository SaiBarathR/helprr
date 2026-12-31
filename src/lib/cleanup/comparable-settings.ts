/**
 * A cleaner's settings with its rules, ready to compare with another copy (src/lib/stale-save.ts).
 * The rules a page loads also carry timestamps, and one it has just added comes last instead of by priority.
 */
export function comparableSettings(settings: unknown): unknown {
  if (!settings || typeof settings !== 'object') return settings;
  return Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, Array.isArray(value) ? comparableRules(value) : value]));
}

function comparableRules(rules: unknown[]) {
  return rules
    .map((rule) => ({ ...(rule as object), createdAt: undefined, updatedAt: undefined }) as { id?: unknown })
    .sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
}
