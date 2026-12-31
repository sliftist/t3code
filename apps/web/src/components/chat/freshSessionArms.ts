import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";

/**
 * Threads that were cleared, so their next message starts a fresh provider session, keyed by
 * thread, valued by when. Stored, so that a reload does not bring the cleared conversation back.
 */
const STORAGE_KEY = "t3code:cleared-threads:v1";
const Arms = Schema.Record(Schema.String, Schema.Number);
const NO_ARMS: typeof Arms.Type = {};

export function armFreshSession(threadKey: string): void {
  writeLocalStorageValue(
    STORAGE_KEY,
    (current) => ({ ...current, [threadKey]: Date.now() }),
    NO_ARMS,
    Arms,
    { keepRejected: true },
  );
}

/** With `arm`, clears only that arm, so a send never consumes one made while it was in flight. */
export function disarmFreshSession(threadKey: string, arm?: number): void {
  const current = readFreshSessionArm(threadKey);
  if (current === undefined || (arm !== undefined && current !== arm)) return;
  writeLocalStorageValue(STORAGE_KEY, ({ [threadKey]: _removed, ...rest }) => rest, NO_ARMS, Arms, {
    keepRejected: true,
  });
}

export function readFreshSessionArm(threadKey: string): number | undefined {
  return readLocalStorageValue(STORAGE_KEY, NO_ARMS, Arms)[threadKey];
}

export function useFreshSessionArmed(threadKey: string): boolean {
  return useLocalStorage(STORAGE_KEY, NO_ARMS, Arms)[0][threadKey] !== undefined;
}
