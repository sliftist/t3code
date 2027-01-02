import { readSplitPanes, subscribeSplitPanes } from "../splitPaneStore";

/** The pane of the open thread. A pinned pane's id is its key in the split pane store. */
export const MAIN_PANE_ID = "main";

// Per browser tab, and it outlives a reload: a browser unloads a tab left in the background and loads
// it again on the return.
const STORAGE_KEY = "t3code:last-used-pane:v1";

function readStored(): string {
  try {
    return sessionStorage.getItem(STORAGE_KEY) ?? MAIN_PANE_ID;
  } catch {
    return MAIN_PANE_ID;
  }
}

let lastUsed = readStored();
let userActed = false;
// Panes that were shown before. Showing one again, as after a lost connection, is no reason to type there.
let shownPanes = new Set(readSplitPanes().panes.map((entry) => entry.key));

subscribeSplitPanes(() => {
  const pinned = new Set(readSplitPanes().panes.map((entry) => entry.key));
  shownPanes = new Set([...shownPanes].filter((key) => pinned.has(key)));
});

for (const type of ["pointerdown", "keydown"]) {
  window.addEventListener(type, () => (userActed = true), { capture: true, once: true });
}

/** The pane the keyboard belongs to: the last one used, or the first one shown when that one is gone. */
function keyboardPane(): string {
  const { panes, mainCollapsed } = readSplitPanes();
  if (panes.some((entry) => entry.key === lastUsed)) return lastUsed;
  return mainCollapsed ? (panes[0]?.key ?? MAIN_PANE_ID) : MAIN_PANE_ID;
}

export function isLastUsedPane(pane: string): boolean {
  return keyboardPane() === pane;
}

/** Whether a pane that has just come up takes the focus, rather than leave it where the user was. */
export function takesFocusOnOpen(pane: string): boolean {
  // Before anything was pressed the page is only loading; after that, opening a thread is the user's doing.
  if (pane === MAIN_PANE_ID) return userActed || isLastUsedPane(pane);
  const isNew = !shownPanes.has(pane);
  shownPanes.add(pane);
  return isNew || isLastUsedPane(pane);
}

/** Notes every click and every focus in the pane's element. */
export function trackPaneUse(pane: string, element: HTMLElement): () => void {
  const onUse = () => {
    if (lastUsed === pane) return;
    lastUsed = pane;
    try {
      sessionStorage.setItem(STORAGE_KEY, pane);
    } catch {
      // Without storage it is known until the page is loaded again.
    }
  };
  element.addEventListener("pointerdown", onUse, true);
  element.addEventListener("focusin", onUse);
  return () => {
    element.removeEventListener("pointerdown", onUse, true);
    element.removeEventListener("focusin", onUse);
  };
}
