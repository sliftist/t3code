// Writes to the console what takes the keyboard focus away, and which code did it. Here to find out
// why the message box loses the focus about a second after the browser tab is shown again.

const WATCH_AFTER_RETURN_MS = 10_000;
const LONG_TASK_MS = 200;
const WATCHED_ATTRIBUTES = ["contenteditable", "inert", "hidden", "disabled", "aria-hidden"];

function describe(target: EventTarget | null): string {
  if (target === null) return "nothing";
  if (!(target instanceof Element)) return target === window ? "the window" : "the document";
  const attributes = ["id", "data-testid", "role", "aria-label", "contenteditable", "class"]
    .map((name) => [name, target.getAttribute(name)] as const)
    .filter(([, value]) => value !== null)
    .map(([name, value]) => ` ${name}="${value!.slice(0, 60)}"`);
  return `<${target.tagName.toLowerCase()}${attributes.join("")}>`;
}

/** Why an element could not keep the focus, as the page is now. */
function state(element: Element): string {
  if (!element.isConnected) {
    let top: Node = element;
    while (top.parentNode) top = top.parentNode;
    return `REMOVED from the page, together with ${describe(top as Element)}`;
  }
  const inert = element.closest("[inert]");
  if (inert) return `inside an INERT element: ${describe(inert)}`;
  if (element.getClientRects().length === 0) return "HIDDEN";
  if (element.getAttribute("contenteditable") === "false") return "NOT EDITABLE";
  if (element.matches(":disabled")) return "DISABLED";
  return "still there and usable";
}

function log(text: string): void {
  // The time of day, so that the logs of two browser tabs can be laid side by side.
  console.warn(`[focus ${clock(performance.now())} "${document.title}"] ${text}`);
}

/** The time of day of a moment on the page's own clock. */
function clock(moment: number): string {
  return new Date(performance.timeOrigin + moment).toISOString().slice(11, 23);
}

function stack(): string {
  return (new Error("stack").stack ?? "").split("\n").slice(3).join("\n") || "  (the browser)";
}

export function startFocusLog(): void {
  // React's own calls fill the ten lines Chrome gives by itself.
  Object.assign(Error, { stackTraceLimit: 50 });
  let watchedUntil = 0;
  let frame = 0;
  let last = document.activeElement;

  const observer = new MutationObserver((records) => {
    if (last === null || last === document.body) return;
    for (const record of records) {
      if (record.type === "attributes" && record.target.contains(last)) {
        const name = record.attributeName!;
        const now = (record.target as Element).getAttribute(name);
        log(`${name} went from ${record.oldValue} to ${now} on ${describe(record.target)}`);
      }
      for (const removed of record.removedNodes) {
        if (removed.contains(last)) {
          log(`removed: ${describe(removed)} out of ${describe(record.target)}`);
        }
      }
    }
  });

  // A removed element loses the focus without any event in some browsers, so it is also looked at.
  const look = () => {
    const now = document.activeElement;
    if (now !== last) {
      log(
        `the focus is now on ${describe(now)}. Before: ${describe(last)}, ${last ? state(last) : ""}`,
      );
      last = now;
    }
    if (performance.now() < watchedUntil) frame = requestAnimationFrame(look);
    else observer.disconnect();
  };
  const watch = (what: string) => {
    log(`${what}. The focus is on ${describe(document.activeElement)}`);
    last = document.activeElement;
    watchedUntil = performance.now() + WATCH_AFTER_RETURN_MS;
    observer.observe(document, {
      subtree: true,
      childList: true,
      attributeFilter: WATCHED_ATTRIBUTES,
      attributeOldValue: true,
    });
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(look);
  };

  // While the page is busy nothing reaches it, and the picture on the screen is an old one.
  if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
    new PerformanceObserver((list) => {
      for (const { startTime, duration } of list.getEntries()) {
        if (duration < LONG_TASK_MS) continue;
        log(`PAGE WAS BUSY for ${Math.round(duration)} ms, from ${clock(startTime)}`);
      }
    }).observe({ type: "longtask", buffered: true });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") {
      log("TAB HIDDEN");
      return;
    }
    watch(`TAB SHOWN, page has the focus: ${document.hasFocus()}`);
    window.setTimeout(() => {
      if (document.visibilityState !== "visible") return;
      log(`one second after the tab was shown, page has the focus: ${document.hasFocus()}`);
    }, 1000);
  });
  window.addEventListener("focus", (event) => {
    if (event.target === window) watch("WINDOW GOT THE FOCUS");
  });
  window.addEventListener("blur", (event) => {
    if (event.target === window) log("WINDOW LOST THE FOCUS");
  });
  document.addEventListener(
    "focusin",
    (event) => log(`FOCUS on ${describe(event.target)}\n${stack()}`),
    true,
  );
  document.addEventListener(
    "focusout",
    (event) => {
      const lost = event.target;
      log(
        `BLUR of ${describe(lost)}, goes to ${describe(event.relatedTarget)}, page has the focus: ${document.hasFocus()}, element is ${lost instanceof Element ? state(lost) : ""}\n${stack()}`,
      );
    },
    true,
  );
}
