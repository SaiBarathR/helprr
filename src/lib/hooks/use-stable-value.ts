import { useState } from 'react';

/**
 * The same object as long as its content (plain JSON data) stays the same. For
 * a prop the parent builds inline, whose identity changes with every render.
 */
export function useStableValue<T>(value: T): T {
  const [stable, setStable] = useState(value);
  if (stable === value || JSON.stringify(stable) === JSON.stringify(value)) return stable;
  setStable(value);
  return value;
}
