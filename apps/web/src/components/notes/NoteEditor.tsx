import { editor, KeyCode, KeyMod, languages } from "monaco-editor/editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import { conf, language } from "monaco-editor/languages/definitions/markdown/markdown";
import "monaco-editor/basic-languages/monaco.contribution";
import "monaco-editor/features/register.all";
import { useEffect, useEffectEvent, useRef } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";

// This module holds all of Monaco, so it is only imported when a note is opened.

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

const NOTE_LANGUAGE = "t3-note";

/** Markdown, but indented text stays text instead of turning into a code block. */
function noteLanguage(): languages.IMonarchLanguage {
  const { root = [], ...states } = language.tokenizer;
  return {
    ...language,
    tokenizer: {
      // Tokenizing starts in the first state, so this one leads.
      root: [
        [/^\s{0,3}#{1,6}\s.*$/, "heading"],
        [/^\s*(?:[-*+]|\d+\.)\s\[[xX]\]\s.*$/, "done"],
        ...root.filter(
          (rule) =>
            !(
              Array.isArray(rule) &&
              rule[0] instanceof RegExp &&
              rule[0].source.startsWith("^(\\t|[ ]{4})")
            ),
        ),
      ],
      ...states,
    },
  };
}

languages.register({ id: NOTE_LANGUAGE });
languages.setLanguageConfiguration(NOTE_LANGUAGE, { ...conf, colorizedBracketPairs: [] });
languages.setMonarchTokensProvider(NOTE_LANGUAGE, noteLanguage());

const defineNoteTheme = (
  name: string,
  base: editor.BuiltinTheme,
  colors: { heading: string; marker: string; code: string; link: string; quiet: string },
) =>
  editor.defineTheme(name, {
    base,
    inherit: true,
    rules: [
      { token: "heading", foreground: colors.heading, fontStyle: "bold" },
      { token: "strong", fontStyle: "bold" },
      { token: "emphasis", fontStyle: "italic" },
      { token: "keyword.md", foreground: colors.marker },
      { token: "keyword.table", foreground: colors.marker },
      { token: "variable.md", foreground: colors.code },
      { token: "variable.source.md", foreground: colors.code },
      { token: "string.md", foreground: colors.quiet },
      { token: "string.link", foreground: colors.link },
      { token: "comment.md", foreground: colors.quiet, fontStyle: "italic" },
      { token: "done", foreground: colors.quiet, fontStyle: "strikethrough" },
    ],
    // The pane's own background shows through.
    colors: {
      "editor.background": "#00000000",
      "editorGutter.background": "#00000000",
      "editorStickyScroll.background": base === "vs-dark" ? "#101010" : "#ffffff",
      // Prose has brackets that never close, which Monaco would paint red.
      "editorBracketHighlight.unexpectedBracket.foreground":
        base === "vs-dark" ? "#d4d4d4" : "#000000",
      focusBorder: "#00000000",
    },
  });

defineNoteTheme("t3-note-dark", "vs-dark", {
  heading: "7cb7ff",
  marker: "f5b83d",
  code: "e5a07b",
  link: "6cb6ff",
  quiet: "8b949e",
});
defineNoteTheme("t3-note-light", "vs", {
  heading: "0550ae",
  marker: "b35900",
  code: "a13d00",
  link: "0969da",
  quiet: "6e7781",
});

export default function NoteEditor({
  initialText,
  label,
  placeholder,
  onChange,
  onBlur,
  onSave,
}: {
  /** The text it opens with. Mount it anew for another note. */
  readonly initialText: string;
  readonly label: string;
  readonly placeholder: string;
  readonly onChange: (text: string) => void;
  readonly onBlur: () => void;
  readonly onSave: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const theme = useRenderedAppearance() === "dark" ? "t3-note-dark" : "t3-note-light";
  const changed = useEffectEvent(onChange);
  const blurred = useEffectEvent(onBlur);
  const saved = useEffectEvent(onSave);
  const createEditor = useEffectEvent((host: HTMLDivElement) => {
    const font = getComputedStyle(host);
    return editor.create(host, {
      value: initialText,
      language: NOTE_LANGUAGE,
      theme,
      ariaLabel: label,
      placeholder,
      fontFamily: font.fontFamily,
      fontSize: Number.parseFloat(font.fontSize),
      lineHeight: 24,
      padding: { top: 12, bottom: 12 },
      tabSize: 2,
      wordWrap: "on",
      wrappingIndent: "same",
      automaticLayout: true,
      scrollBeyondLastLine: false,
      fixedOverflowWidgets: true,
      lineNumbers: "off",
      glyphMargin: false,
      lineDecorationsWidth: 16,
      showFoldingControls: "mouseover",
      renderLineHighlight: "none",
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      minimap: { enabled: false },
      stickyScroll: { enabled: false },
      guides: { indentation: false },
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
      // Notes are prose: nothing completes words or adds closing brackets.
      quickSuggestions: false,
      suggestOnTriggerCharacters: false,
      wordBasedSuggestions: "off",
      occurrencesHighlight: "off",
      bracketPairColorization: { enabled: false },
      matchBrackets: "never",
      autoClosingBrackets: "never",
      autoClosingQuotes: "never",
      // The app's shortcuts tell typing by the focused element, which must be a text field.
      editContext: false,
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the Monaco instance in this element
  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const created = createEditor(host);
    created.onDidChangeModelContent(() => changed(created.getValue()));
    created.onDidBlurEditorWidget(() => blurred());
    created.addAction({
      id: "t3-note-save",
      label: "Save",
      keybindings: [KeyMod.CtrlCmd | KeyCode.KeyS],
      run: () => saved(),
    });
    // Without a binding the browser takes this key as Cut, which overwrites the clipboard.
    created.addAction({
      id: "t3-note-delete-without-copying",
      label: "Delete Line or Selection",
      keybindings: [KeyMod.Shift | KeyCode.Delete],
      run: (note) => {
        const nothingSelected = note.getSelections()?.every((selection) => selection.isEmpty());
        note.trigger(
          "keyboard",
          nothingSelected ? "editor.action.deleteLines" : "deleteRight",
          null,
        );
      },
    });
    // Monaco places the caret by measured widths, which are wrong until the font is there.
    void document.fonts.ready.then(() => editor.remeasureFonts());
    return () => {
      created.getModel()?.dispose();
      created.dispose();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Monaco's theme is global and set through its API
  useEffect(() => {
    editor.setTheme(theme);
  }, [theme]);

  return <div ref={hostRef} className="min-h-0 w-full flex-1 overflow-hidden font-mono text-sm" />;
}
