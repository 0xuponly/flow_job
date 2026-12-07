import { describe, it, expect, beforeAll } from 'vitest';
import { countries, isRecognizedCountry } from './countries';
import { ensureLocationData } from './locations';

beforeAll(async () => {
  // The dataset loads on demand (locations.ts); these tests need it.
  await ensureLocationData();
});

describe('isRecognizedCountry', () => {
  it('matches exact names', () => {
    expect(isRecognizedCountry('United States')).toBe(true);
  });

  it('is case-insensitive and trims whitespace', () => {
    expect(isRecognizedCountry('  united KINGDOM ')).toBe(true);
  });

  it('rejects unknown values', () => {
    expect(isRecognizedCountry('Atlantis')).toBe(false);
  });

  it('rejects empty input', () => {
    expect(isRecognizedCountry('')).toBe(false);
  });

  it('exports a non-empty list', () => {
    expect(countries().length).toBeGreaterThan(0);
  });
});
