import type { MouseEvent } from "react";

const CONTROLS =
  'button, a, input, textarea, select, label, audio, video, [role="button"], [role^="menu"]';
const EDITOR = '[data-testid="composer-editor"]';

/** On something in the box that does its own thing, or in a menu that only opened from it. */
export function isComposerControl({ target, currentTarget }: MouseEvent): boolean {
  return (
    !(target instanceof Element) ||
    !currentTarget.contains(target) ||
    target.closest(CONTROLS) !== null
  );
}

/** On the part of the box that is neither a control nor the text, which finds its own caret. */
export function isComposerBlankArea(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    !isComposerControl(event) &&
    (event.target as Element).closest(EDITOR) === null
  );
}
