import type { MouseEvent } from "react";

const CONTROLS =
  'button, a, input, textarea, select, label, audio, video, [role="button"], [role^="menu"]';
const EDITOR = '[data-testid="composer-editor"]';

/** On something in the box that does its own thing, or in a menu that only opened from it. */
export function isComposerControl({ target, currentTarget }: MouseEvent): boolean {
  // No `instanceof`: a thread in a window of its own has that window's `Element`.
  const element = target as Element;
  return !currentTarget.contains(element) || element.closest(CONTROLS) !== null;
}

/** On the part of the box that is neither a control nor the text, which finds its own caret. */
export function isComposerBlankArea(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    !isComposerControl(event) &&
    (event.target as Element).closest(EDITOR) === null
  );
}

/** The text has the focus already, with a caret or selection that a click beside it must not move. */
export function isComposerEditorFocused({ currentTarget }: MouseEvent): boolean {
  const editor = currentTarget.querySelector(EDITOR);
  return editor !== null && editor.contains(currentTarget.ownerDocument.activeElement);
}
