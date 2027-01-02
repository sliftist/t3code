// Writes to the console what takes the keyboard focus away, and which code did it. Here to find out
// why the message box loses the focus about a second after the browser tab is shown again.

const WATCH_AFTER_RETURN_MS = 10_000;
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
  console.warn(`[focus ${(performance.now() / 1000).toFixed(3)}s] ${text}`);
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

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") watch("TAB SHOWN");
    else log("TAB HIDDEN");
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
