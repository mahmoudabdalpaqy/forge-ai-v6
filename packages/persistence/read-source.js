// @ts-check
// Where the project is read from. The import writes into the store; this decides whether the app reads it back from there, and it
// is the only place that decision is made, so the fallbacks are in one function instead of scattered through a boot path.
//
// The rule the whole slice is built on: the app must never render an empty or partial project. So every uncertainty resolves to the
// raw side, which is where the project is today and where it stays until the store has proved it can answer:
//
//   switch off            -> raw
//   store not available   -> raw
//   no commit record      -> raw   (a write that was staged but never committed is not a project)
//   store throws on read  -> raw
//   store returns nothing -> raw   (for that key: a store missing a key has not finished, and raw still has it)
//
// The store is only chosen when all of that holds. `reason` is carried out so a panel or a log can say which side was used and why,
// in words that are true, instead of implying the switch always wins.

export const READ_SIDE = Object.freeze({ RAW: 'localStorage', STORE: 'store' });

/**
 * @param {{ switchOn?: boolean, storeAvailable?: boolean, commitRecord?: any }} input
 * @returns {{ side: string, reason: string }}
 */
export function chooseReadSide(input = {}) {
  if (input.switchOn !== true) return { side: READ_SIDE.RAW, reason: 'switch-off' };
  if (input.storeAvailable !== true) return { side: READ_SIDE.RAW, reason: 'store-unavailable' };
  if (input.commitRecord === null || input.commitRecord === undefined || input.commitRecord === '') {
    return { side: READ_SIDE.RAW, reason: 'no-commit-record' };
  }
  return { side: READ_SIDE.STORE, reason: 'store-ready' };
}

/**
 * Read one key from the side that was chosen, falling back to the raw value when the store cannot answer. A store that throws and a
 * store that has nothing are the same thing here: the project keeps working on the copy that already exists.
 * @param {{ side: string, key: string, raw: { getItem: (key: string) => string | null }, store?: { get: (key: string) => Promise<string | null> } }} options
 * @returns {Promise<{ value: string | null, side: string, fellBack: boolean, reason?: string }>}
 */
export async function readKey(options) {
  const { side, key, raw, store } = options;
  const rawValue = () => {
    try { return raw && typeof raw.getItem === 'function' ? raw.getItem(key) : null; } catch { return null; }
  };
  if (side !== READ_SIDE.STORE || !store) return { value: rawValue(), side: READ_SIDE.RAW, fellBack: side === READ_SIDE.STORE };
  let value;
  try {
    value = await store.get(key);
  } catch {
    return { value: rawValue(), side: READ_SIDE.RAW, fellBack: true, reason: 'store-threw' };
  }
  if (value === null || value === undefined) return { value: rawValue(), side: READ_SIDE.RAW, fellBack: true, reason: 'store-empty' };
  return { value: String(value), side: READ_SIDE.STORE, fellBack: false };
}
