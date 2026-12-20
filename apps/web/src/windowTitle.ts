import type { AnyRouter } from "@tanstack/react-router";

/** The user's own name for this window, kept in its address so a bookmark or a reload keeps it. */
export const WINDOW_TITLE_SEARCH_PARAM = "title";

/** A name from the address bar; the router reads one made only of digits as a number. */
export function parseWindowTitleParam(raw: unknown): string | undefined {
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;
  return String(raw).trim() || undefined;
}

export const readWindowTitle = (router: AnyRouter): string | undefined =>
  parseWindowTitleParam(
    (router.state.location.search as Record<string, unknown>)[WINDOW_TITLE_SEARCH_PARAM],
  );

/** Names this window, or with an empty name gives it its usual title back. */
export function setWindowTitle(router: AnyRouter, name: string): void {
  void router.navigate({
    to: ".",
    search: ((previous: Record<string, unknown>) => ({
      ...previous,
      [WINDOW_TITLE_SEARCH_PARAM]: parseWindowTitleParam(name),
    })) as never,
    replace: true,
  });
}
