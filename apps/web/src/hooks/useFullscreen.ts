import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  document.addEventListener("fullscreenchange", onChange);
  return () => document.removeEventListener("fullscreenchange", onChange);
}

const isFullscreen = () => document.fullscreenElement !== null;

/** The page in full screen and back. Null where the browser cannot, as on an iPhone. */
export function useFullscreen(): { readonly active: boolean; readonly toggle: () => void } | null {
  const active = useSyncExternalStore(subscribe, isFullscreen);
  if (!document.fullscreenEnabled) return null;
  return {
    active,
    toggle: () => {
      // The browser can refuse; the page then stays as it is.
      void (
        active ? document.exitFullscreen() : document.documentElement.requestFullscreen()
      ).catch(() => {});
    },
  };
}
