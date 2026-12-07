import { getCountries, isRecognizedCountry } from './locations';

/**
 * Country names from the location dataset.
 *
 * A function, not a constant: the dataset is loaded on demand (see
 * locations.ts), so a module-level snapshot would capture an empty list
 * at import time. Call `ensureLocationData()` first when the result
 * matters.
 */
export function countries(): string[] {
  return getCountries();
}

export { isRecognizedCountry };
