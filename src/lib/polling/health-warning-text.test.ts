import { describe, expect, it } from 'vitest';
import { healthWarningText } from './health-transition';

const LONG = `Allowed Hosts is not set, ${'so any host name can reach this app '.repeat(12)}`;

describe('healthWarningText', () => {
  it('leaves problems that fit as they are, in their order', () => {
    expect(healthWarningText(['No indexers available', 'Update available'])).toBe('No indexers available; Update available');
    expect(healthWarningText(['x'.repeat(200)])).toBe('x'.repeat(200));
  });

  it('shows a short problem in full beside a long one', () => {
    const text = healthWarningText([LONG, 'No indexers available']);
    expect(text).toMatch(/^Allowed Hosts is not set, .+…; No indexers available$/);
    expect(text.length).toBeGreaterThan(190);
    expect(text.length).toBeLessThanOrEqual(200);
  });

  it('shares the room between several long ones', () => {
    const parts = healthWarningText([LONG, `Indexers ${LONG}`, `Root folder ${LONG}`]).split('; ');
    expect(parts.map((part) => part.slice(0, 8))).toEqual(['Allowed ', 'Indexers', 'Root fol']);
    for (const part of parts) expect(part.length).toBeGreaterThan(55);
  });

  it('stays within the limit however many there are', () => {
    expect(healthWarningText(Array(150).fill(LONG)).length).toBeLessThanOrEqual(200);
    expect(healthWarningText([])).toBe('');
  });
});
