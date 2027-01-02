import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

export const SPLIT_PANE_SEARCH_PARAM = "pin";
export const SPLIT_PANE_ROWS_SEARCH_PARAM = "rows";
export const SPLIT_PANE_MAIN_COLLAPSED_PARAM = "main";
export const NOTE_PANE_ENV_ID = "note" as EnvironmentId;

export function isNoteThreadRef(ref: ScopedThreadRef | null | undefined): boolean {
  return ref?.environmentId === NOTE_PANE_ENV_ID;
}

export function makeNoteThreadRef(noteId: string): ScopedThreadRef {
  return {
    environmentId: NOTE_PANE_ENV_ID,
    threadId: noteId as ThreadId,
  };
}

const PLAN_PANE_ENV_ID = "plan" as EnvironmentId;
/** The pane id of the list of all plans. */
export const PLAN_LIST_PANE_ID = "list";

export function isPlanThreadRef(ref: ScopedThreadRef | null | undefined): boolean {
  return ref?.environmentId === PLAN_PANE_ENV_ID;
}

export function makePlanThreadRef(planId: string): ScopedThreadRef {
  return { environmentId: PLAN_PANE_ENV_ID, threadId: planId as ThreadId };
}

/** Shows a plan beside the threads, in the plan pane already open if there is one. */
export function openPlanPane(planId: string): void {
  const ref = makePlanThreadRef(planId);
  const open = state.panes.find((entry) => isPlanThreadRef(entry.threadRef));
  if (open === undefined) pinSplitThread(ref);
  else if (!isSplitThreadPinned(ref)) replaceSplitThread(open.threadRef, ref);
}

export type SplitPaneRows = 1 | 2 | 3;

export interface SplitPaneEntry {
  readonly key: string;
  readonly threadRef: ScopedThreadRef;
}

export interface SplitPaneState {
  readonly panes: readonly SplitPaneEntry[];
  readonly rows: SplitPaneRows;
  readonly mainCollapsed: boolean;
}

type Listener = () => void;

const listeners = new Set<Listener>();
let attachedRouter: AnyRouter | null = null;
let detachRouterSubscription: (() => void) | null = null;
let popstateBound = false;

export function parseSplitPanesParam(raw: string | null | undefined): readonly SplitPaneEntry[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const entries: SplitPaneEntry[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    const separatorIndex = trimmed.indexOf(":");
    if (separatorIndex <= 0 || separatorIndex === trimmed.length - 1) continue;
    const environmentId = trimmed.slice(0, separatorIndex) as EnvironmentId;
    const threadId = trimmed.slice(separatorIndex + 1) as ThreadId;
    const threadRef: ScopedThreadRef = { environmentId, threadId };
    const key = scopedThreadKey(threadRef);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ key, threadRef });
  }
  return entries;
}

export function parseSplitPaneRowsParam(raw: unknown): SplitPaneRows {
  if (raw === 2 || raw === "2") return 2;
  if (raw === 3 || raw === "3") return 3;
  return 1;
}

export function serializeSplitPanesParam(entries: readonly SplitPaneEntry[]): string | undefined {
  if (entries.length === 0) return undefined;
  return entries
    .map((entry) => `${entry.threadRef.environmentId}:${entry.threadRef.threadId}`)
    .join(",");
}

export function serializeSplitPaneRowsParam(rows: SplitPaneRows): string | undefined {
  return rows === 1 ? undefined : String(rows);
}

export function parseMainCollapsedParam(raw: unknown): boolean {
  return raw === "0" || raw === 0 || raw === "false" || raw === false;
}

export function serializeMainCollapsedParam(collapsed: boolean): string | undefined {
  return collapsed ? "0" : undefined;
}

function readParamsFromLocation(): {
  pin: string | undefined;
  rows: SplitPaneRows;
  mainCollapsed: boolean;
} {
  if (attachedRouter) {
    const search = attachedRouter.state.location.search as Record<string, unknown> | undefined;
    if (search) {
      const pin =
        typeof search[SPLIT_PANE_SEARCH_PARAM] === "string"
          ? search[SPLIT_PANE_SEARCH_PARAM]
          : undefined;
      const rows = parseSplitPaneRowsParam(search[SPLIT_PANE_ROWS_SEARCH_PARAM]);
      const mainCollapsed = parseMainCollapsedParam(search[SPLIT_PANE_MAIN_COLLAPSED_PARAM]);
      return { pin, rows, mainCollapsed };
    }
  }
  if (typeof window === "undefined") return { pin: undefined, rows: 1, mainCollapsed: false };
  const params = new URLSearchParams(window.location.search);
  return {
    pin: params.get(SPLIT_PANE_SEARCH_PARAM) ?? undefined,
    rows: parseSplitPaneRowsParam(params.get(SPLIT_PANE_ROWS_SEARCH_PARAM)),
    mainCollapsed: parseMainCollapsedParam(params.get(SPLIT_PANE_MAIN_COLLAPSED_PARAM)),
  };
}

function samePanes(left: readonly SplitPaneEntry[], right: readonly SplitPaneEntry[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index]?.key !== right[index]?.key) return false;
  }
  return true;
}

function readInitialState(): SplitPaneState {
  const { pin, rows, mainCollapsed } = readParamsFromLocation();
  const parsedPanes = parseSplitPanesParam(pin);
  return {
    panes: parsedPanes,
    rows,
    mainCollapsed: parsedPanes.length > 0 && mainCollapsed,
  };
}

let state: SplitPaneState = readInitialState();

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function syncFromLocation() {
  const { pin, rows, mainCollapsed } = readParamsFromLocation();
  const nextPanes = parseSplitPanesParam(pin);
  const nextCollapsed = nextPanes.length > 0 && mainCollapsed;
  if (
    state.rows === rows &&
    state.mainCollapsed === nextCollapsed &&
    samePanes(state.panes, nextPanes)
  ) {
    return;
  }
  state = { panes: nextPanes, rows, mainCollapsed: nextCollapsed };
  notifyListeners();
}

export function attachSplitPaneRouter(router: AnyRouter): void {
  if (attachedRouter === router) return;
  detachRouterSubscription?.();
  attachedRouter = router;
  detachRouterSubscription = router.subscribe("onResolved", syncFromLocation);
  if (typeof window !== "undefined" && !popstateBound) {
    popstateBound = true;
    window.addEventListener("popstate", syncFromLocation);
  }
  syncFromLocation();
}

function writeStateToUrl(next: SplitPaneState) {
  const normalized: SplitPaneState = {
    ...next,
    mainCollapsed: next.panes.length > 0 && next.mainCollapsed,
  };
  state = normalized;
  notifyListeners();
  const nextPin = serializeSplitPanesParam(normalized.panes);
  const nextRows = serializeSplitPaneRowsParam(normalized.rows);
  const nextMain = serializeMainCollapsedParam(normalized.mainCollapsed);
  if (attachedRouter) {
    void attachedRouter.navigate({
      to: ".",
      search: ((prev: Record<string, unknown>) => ({
        ...prev,
        [SPLIT_PANE_SEARCH_PARAM]: nextPin,
        [SPLIT_PANE_ROWS_SEARCH_PARAM]: nextRows,
        [SPLIT_PANE_MAIN_COLLAPSED_PARAM]: nextMain,
      })) as never,
      replace: true,
    });
    return;
  }
  if (typeof window !== "undefined") {
    const url = new URL(window.location.href);
    if (nextPin) {
      url.searchParams.set(SPLIT_PANE_SEARCH_PARAM, nextPin);
    } else {
      url.searchParams.delete(SPLIT_PANE_SEARCH_PARAM);
    }
    if (nextRows) {
      url.searchParams.set(SPLIT_PANE_ROWS_SEARCH_PARAM, nextRows);
    } else {
      url.searchParams.delete(SPLIT_PANE_ROWS_SEARCH_PARAM);
    }
    if (nextMain) {
      url.searchParams.set(SPLIT_PANE_MAIN_COLLAPSED_PARAM, nextMain);
    } else {
      url.searchParams.delete(SPLIT_PANE_MAIN_COLLAPSED_PARAM);
    }
    window.history.replaceState(window.history.state, "", url);
  }
}

export function subscribeSplitPanes(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readSplitPanes(): SplitPaneState {
  return state;
}

export function isSplitThreadPinned(threadRef: ScopedThreadRef | null | undefined): boolean {
  if (!threadRef) return false;
  const key = scopedThreadKey(threadRef);
  return state.panes.some((entry) => entry.key === key);
}

export function pinSplitThread(threadRef: ScopedThreadRef): void {
  const key = scopedThreadKey(threadRef);
  if (state.panes.some((entry) => entry.key === key)) return;
  writeStateToUrl({ ...state, panes: [...state.panes, { key, threadRef }] });
}

export function unpinSplitThread(threadRef: ScopedThreadRef): void {
  const key = scopedThreadKey(threadRef);
  const nextPanes = state.panes.filter((entry) => entry.key !== key);
  if (nextPanes.length === state.panes.length) return;
  writeStateToUrl({ ...state, panes: nextPanes });
}

export function toggleSplitThread(threadRef: ScopedThreadRef): void {
  if (isSplitThreadPinned(threadRef)) {
    unpinSplitThread(threadRef);
  } else {
    pinSplitThread(threadRef);
  }
}

export function replaceSplitThread(previousRef: ScopedThreadRef, nextRef: ScopedThreadRef): void {
  const prevKey = scopedThreadKey(previousRef);
  const nextKey = scopedThreadKey(nextRef);
  if (prevKey === nextKey) return;
  const index = state.panes.findIndex((entry) => entry.key === prevKey);
  if (index < 0) return;
  // Avoid duplicating if the target note/thread is already pinned in another slot.
  const withoutDuplicate = state.panes.filter(
    (entry, entryIndex) => entryIndex === index || entry.key !== nextKey,
  );
  const adjustedIndex = withoutDuplicate.findIndex((entry) => entry.key === prevKey);
  if (adjustedIndex < 0) return;
  const nextPanes = [...withoutDuplicate];
  nextPanes[adjustedIndex] = { key: nextKey, threadRef: nextRef };
  writeStateToUrl({ ...state, panes: nextPanes });
}

export function setSplitPaneRows(rows: SplitPaneRows): void {
  if (state.rows === rows) return;
  writeStateToUrl({ ...state, rows });
}

export function isMainPaneCollapsed(): boolean {
  return state.mainCollapsed;
}

export function setMainPaneCollapsed(collapsed: boolean): void {
  const effective = state.panes.length > 0 && collapsed;
  if (state.mainCollapsed === effective) return;
  writeStateToUrl({ ...state, mainCollapsed: effective });
}

export function toggleMainPaneCollapsed(): void {
  setMainPaneCollapsed(!state.mainCollapsed);
}

export function moveSplitThread(threadRef: ScopedThreadRef, direction: "prev" | "next"): void {
  const key = scopedThreadKey(threadRef);
  const index = state.panes.findIndex((entry) => entry.key === key);
  if (index < 0) return;
  const targetIndex = direction === "prev" ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= state.panes.length) return;
  const nextPanes = [...state.panes];
  const current = nextPanes[index];
  const target = nextPanes[targetIndex];
  if (!current || !target) return;
  nextPanes[index] = target;
  nextPanes[targetIndex] = current;
  writeStateToUrl({ ...state, panes: nextPanes });
}

export function clearSplitThreads(): void {
  if (state.panes.length === 0) return;
  writeStateToUrl({ ...state, panes: [] });
}

export function useSplitPaneState(): SplitPaneState {
  return useSyncExternalStore(subscribeSplitPanes, readSplitPanes, readSplitPanes);
}

export function useSplitPanes(): readonly SplitPaneEntry[] {
  return useSplitPaneState().panes;
}

export function useSplitPaneRows(): SplitPaneRows {
  return useSplitPaneState().rows;
}

export function useMainPaneCollapsed(): boolean {
  return useSplitPaneState().mainCollapsed;
}

export function useIsSplitThreadPinned(threadRef: ScopedThreadRef | null | undefined): boolean {
  const { panes } = useSplitPaneState();
  if (!threadRef) return false;
  const key = scopedThreadKey(threadRef);
  return panes.some((entry) => entry.key === key);
}

export function useSplitPaneSlot(
  threadRef: ScopedThreadRef | null | undefined,
): { readonly index: number; readonly total: number } | null {
  const { panes } = useSplitPaneState();
  if (!threadRef) return null;
  const key = scopedThreadKey(threadRef);
  const index = panes.findIndex((entry) => entry.key === key);
  if (index < 0) return null;
  return { index, total: panes.length };
}
