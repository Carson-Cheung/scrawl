/**
 * Turbo used to be called `scrawl.autoInsert`. An explicit `scrawl.turbo` wins;
 * otherwise an old `autoInsert` value is still honored.
 */
export function resolveTurbo(turbo: boolean | undefined, legacyAutoInsert: boolean | undefined): boolean {
  return turbo ?? legacyAutoInsert ?? false;
}

/** How many alternatives Turbo offers after inserting the top candidate. */
export const TURBO_ALTERNATIVES = 3;
