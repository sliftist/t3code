import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CodeIcon,
  EyeIcon,
  PanelLeftCloseIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  Rows3Icon,
  SquareMenuIcon,
  StickyNoteIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import {
  createNote,
  deleteNote,
  getNote,
  listNotes,
  updateNote,
  useNotesVersion,
  type NoteDetail,
  type NoteSummary,
} from "../lib/notesApi";
import { cn } from "../lib/utils";
import {
  makeNoteThreadRef,
  moveSplitThread,
  replaceSplitThread,
  setMainPaneCollapsed,
  setSplitPaneRows,
  toggleSplitThread,
  unpinSplitThread,
  useIsSplitThreadPinned,
  useSplitPanes,
  useSplitPaneRows,
  useSplitPaneSlot,
  type SplitPaneRows,
} from "../splitPaneStore";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../workspaceTitlebar";
import ChatMarkdown from "./ChatMarkdown";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "./ui/menu";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { Spinner } from "./ui/spinner";

function formatShortTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function NoteThreadPane({
  noteId,
  isSplitPane = false,
}: {
  readonly noteId: string;
  readonly isSplitPane?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const notesVersion = useNotesVersion();
  const splitPanes = useSplitPanes();
  const splitPaneRows = useSplitPaneRows();
  const noteThreadRef = makeNoteThreadRef(noteId);
  const isSplitPinned = useIsSplitThreadPinned(noteThreadRef);
  const splitPaneSlot = useSplitPaneSlot(noteThreadRef);

  const [notes, setNotes] = useState<readonly NoteSummary[]>([]);
  const [activeNote, setActiveNote] = useState<NoteDetail | null>(null);
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "dirty" | "error">("saved");
  const [previewMode, setPreviewMode] = useState(false);
  const [renamingTitle, setRenamingTitle] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const pendingSaveTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const latestContentRef = useRef(content);
  const latestNoteIdRef = useRef(noteId);
  latestContentRef.current = content;
  latestNoteIdRef.current = noteId;

  const flushSave = async (
    targetNoteId = latestNoteIdRef.current,
    targetContent = latestContentRef.current,
  ) => {
    if (pendingSaveTimerRef.current !== null) {
      window.clearTimeout(pendingSaveTimerRef.current);
      pendingSaveTimerRef.current = null;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    setSaveState("saving");
    try {
      const updated = await updateNote(targetNoteId, { content: targetContent });
      if (latestNoteIdRef.current === targetNoteId) {
        setActiveNote(updated);
        setSaveState(dirtyRef.current ? "dirty" : "saved");
      }
    } catch {
      if (latestNoteIdRef.current === targetNoteId) {
        dirtyRef.current = true;
        setSaveState("error");
      }
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the note list from the local server whenever notes change
  useEffect(() => {
    let cancelled = false;
    void listNotes()
      .then((result) => {
        if (!cancelled) setNotes(result.notes);
      })
      .catch(() => {
        // Ignore transient list errors.
      });
    return () => {
      cancelled = true;
    };
  }, [notesVersion, noteId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected note file from disk and flushes pending edits on switch/unmount
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setErrorMessage(null);
    setRenamingTitle(null);
    setConfirmingDelete(false);
    dirtyRef.current = false;
    setSaveState("saved");

    void getNote(noteId)
      .then((note) => {
        if (cancelled) return;
        setActiveNote(note);
        setContent(note.content);
        latestContentRef.current = note.content;
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setActiveNote(null);
        setLoading(false);
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.includes("404") || msg.toLowerCase().includes("not found")) {
          setNotFound(true);
        } else {
          setErrorMessage(msg);
        }
      });

    return () => {
      cancelled = true;
      if (pendingSaveTimerRef.current !== null) {
        window.clearTimeout(pendingSaveTimerRef.current);
        pendingSaveTimerRef.current = null;
      }
      if (dirtyRef.current) {
        const idToSave = noteId;
        const contentToSave = latestContentRef.current;
        dirtyRef.current = false;
        void updateNote(idToSave, { content: contentToSave }).catch(() => {});
      }
    };
  }, [noteId]);

  const switchToNote = async (nextId: string) => {
    if (nextId === noteId) return;
    await flushSave();
    if (isSplitPane) {
      replaceSplitThread(noteThreadRef, makeNoteThreadRef(nextId));
    } else {
      void navigate({
        to: "/notes/$noteId",
        params: { noteId: nextId },
      });
    }
  };

  const handleCreateNote = async () => {
    await flushSave();
    const created = await createNote({ title: gt`Untitled note`, content: "" });
    if (isSplitPane) {
      replaceSplitThread(noteThreadRef, makeNoteThreadRef(created.id));
    } else {
      void navigate({
        to: "/notes/$noteId",
        params: { noteId: created.id },
      });
    }
  };

  const handleDeleteNote = async () => {
    if (pendingSaveTimerRef.current !== null) {
      window.clearTimeout(pendingSaveTimerRef.current);
      pendingSaveTimerRef.current = null;
    }
    dirtyRef.current = false;
    await deleteNote(noteId);
    setConfirmingDelete(false);
    const remaining = notes.filter((item) => item.id !== noteId);
    const fallback = remaining[0];
    if (isSplitPane) {
      if (fallback) {
        replaceSplitThread(noteThreadRef, makeNoteThreadRef(fallback.id));
      } else {
        unpinSplitThread(noteThreadRef);
      }
    } else if (fallback) {
      void navigate({
        to: "/notes/$noteId",
        params: { noteId: fallback.id },
        replace: true,
      });
    } else {
      const created = await createNote({ title: gt`Untitled note`, content: "" });
      void navigate({
        to: "/notes/$noteId",
        params: { noteId: created.id },
        replace: true,
      });
    }
  };

  const handleContentChange = (nextContent: string) => {
    setContent(nextContent);
    latestContentRef.current = nextContent;
    dirtyRef.current = true;
    setSaveState("dirty");
    if (pendingSaveTimerRef.current !== null) {
      window.clearTimeout(pendingSaveTimerRef.current);
    }
    pendingSaveTimerRef.current = window.setTimeout(() => {
      void flushSave();
    }, 350);
  };

  const handleCommitRename = async (nextTitleRaw: string) => {
    const trimmed = nextTitleRaw.trim();
    setRenamingTitle(null);
    if (!trimmed || trimmed === activeNote?.title) return;
    try {
      const updated = await updateNote(noteId, { title: trimmed });
      setActiveNote(updated);
    } catch {
      // Ignore transient rename errors.
    }
  };

  const handleEditorKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void flushSave();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      if (event.shiftKey) {
        const lineStart = content.lastIndexOf("\n", start - 1) + 1;
        if (content.slice(lineStart, lineStart + 2) === "  ") {
          const next = content.slice(0, lineStart) + content.slice(lineStart + 2);
          handleContentChange(next);
          window.requestAnimationFrame(() => {
            target.selectionStart = Math.max(lineStart, start - 2);
            target.selectionEnd = Math.max(lineStart, end - 2);
          });
        }
      } else {
        const next = `${content.slice(0, start)}  ${content.slice(end)}`;
        handleContentChange(next);
        window.requestAnimationFrame(() => {
          target.selectionStart = start + 2;
          target.selectionEnd = start + 2;
        });
      }
    }
  };

  const isLeftDuplicate = !isSplitPane && isSplitPinned;
  const displayTitle = activeNote?.title ?? gt`Note`;
  const lineCount = content.length === 0 ? 0 : content.split("\n").length;

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <header
        className={cn(
          "relative flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1.5 border-b border-border/60 bg-background pr-3 pl-(--workspace-gutter-start)",
          !isSplitPane && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {renamingTitle !== null ? (
            <input
              autoFocus
              aria-label={gt`Note title`}
              value={renamingTitle}
              onChange={(event) => setRenamingTitle(event.target.value)}
              onBlur={() => void handleCommitRename(renamingTitle)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleCommitRename(renamingTitle);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setRenamingTitle(null);
                }
              }}
              className="h-6 min-w-0 flex-1 rounded-sm bg-transparent px-1 text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring"
            />
          ) : (
            <>
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      className="inline-flex h-6 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-accent [-webkit-app-region:no-drag]"
                    />
                  }
                >
                  <StickyNoteIcon className="size-3.5 shrink-0 text-amber-300" aria-hidden />
                  <span className="min-w-0 truncate">{displayTitle}</span>
                  <ChevronDownIcon
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                </MenuTrigger>
                <MenuPopup align="start" side="bottom" className="w-72 max-h-96 overflow-y-auto">
                  <MenuItem onClick={() => void handleCreateNote()}>
                    <PlusIcon className="size-3.5 shrink-0" />
                    <span className="font-medium">
                      <T>New note</T>
                    </span>
                  </MenuItem>
                  <MenuSeparator />
                  <MenuGroup>
                    <MenuGroupLabel>
                      <T>Notes</T>
                    </MenuGroupLabel>
                    {notes.length === 0 ? (
                      <div className="px-2 py-2 text-xs text-muted-foreground">
                        <T>No saved notes yet.</T>
                      </div>
                    ) : (
                      notes.map((item) => {
                        const isCurrent = item.id === noteId;
                        return (
                          <MenuItem key={item.id} onClick={() => void switchToNote(item.id)}>
                            <div className="flex w-full min-w-0 flex-col gap-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                                  {item.title}
                                </span>
                                {isCurrent ? (
                                  <CheckIcon className="size-3 shrink-0 text-primary" />
                                ) : null}
                                <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                                  {formatShortTimestamp(item.updatedAt)}
                                </span>
                              </div>
                              {item.preview ? (
                                <span className="truncate text-2xs text-muted-foreground">
                                  {item.preview}
                                </span>
                              ) : null}
                            </div>
                          </MenuItem>
                        );
                      })
                    )}
                  </MenuGroup>
                </MenuPopup>
              </Menu>

              {activeNote ? (
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={gt`Rename note`}
                      onClick={() => setRenamingTitle(activeNote.title)}
                      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [-webkit-app-region:no-drag]"
                    >
                      <PencilIcon className="size-3" aria-hidden />
                    </button>
                  }
                  label={gt`Rename note`}
                  side="bottom"
                />
              ) : null}

              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`New note`}
                    onClick={() => void handleCreateNote()}
                    className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [-webkit-app-region:no-drag]"
                  >
                    <PlusIcon className="size-3.5" aria-hidden />
                  </button>
                }
                label={gt`New note`}
                side="bottom"
              />
            </>
          )}
        </div>

        <span className="hidden shrink-0 text-2xs text-muted-foreground sm:inline">
          {saveState === "saving" ? (
            <T>Saving…</T>
          ) : saveState === "dirty" ? (
            <T>Unsaved</T>
          ) : saveState === "error" ? (
            <span className="text-destructive">
              <T>Save failed</T>
            </span>
          ) : (
            <T>Saved</T>
          )}
        </span>

        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-pressed={previewMode}
              aria-label={previewMode ? gt`Edit markdown` : gt`Preview markdown`}
              onClick={() => setPreviewMode((current) => !current)}
              className={cn(
                "grid size-6 shrink-0 cursor-pointer place-items-center rounded-md border transition-colors [-webkit-app-region:no-drag]",
                previewMode
                  ? "border-primary/60 bg-primary/15 text-primary"
                  : "border-border/80 bg-secondary/50 text-foreground hover:bg-secondary",
              )}
            >
              {previewMode ? (
                <CodeIcon className="size-3.5" aria-hidden />
              ) : (
                <EyeIcon className="size-3.5" aria-hidden />
              )}
            </button>
          }
          label={previewMode ? <T>Edit</T> : <T>Preview</T>}
          side="bottom"
        />

        {!isSplitPane && splitPanes.length > 0 ? (
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                onClick={() => setMainPaneCollapsed(true)}
                aria-label={gt`Collapse main pane`}
                className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md border border-border/80 bg-secondary/60 text-foreground transition-colors hover:border-foreground/40 hover:bg-secondary [-webkit-app-region:no-drag]"
              >
                <PanelLeftCloseIcon className="size-3.5 shrink-0" aria-hidden />
              </button>
            }
            label={<T>Collapse main pane</T>}
            side="bottom"
          />
        ) : null}

        {!isSplitPane ? (
          <SharedTooltipTrigger
            render={
              <div
                role="group"
                aria-label={gt`Pinned rows`}
                className="inline-flex h-6 shrink-0 items-center rounded-md border border-border/80 bg-secondary/40 p-0.5 [-webkit-app-region:no-drag]"
              >
                <Rows3Icon className="mx-1 size-3 shrink-0 text-muted-foreground" aria-hidden />
                {([1, 2, 3] as const satisfies readonly SplitPaneRows[]).map((rowCount) => {
                  const active = splitPaneRows === rowCount;
                  return (
                    <button
                      key={rowCount}
                      type="button"
                      aria-pressed={active}
                      aria-label={gt`${{ count: rowCount }} rows`}
                      onClick={() => setSplitPaneRows(rowCount)}
                      className={cn(
                        "grid h-5 min-w-5 cursor-pointer place-items-center rounded px-1 text-2xs font-medium tabular-nums transition-colors",
                        active
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      {rowCount}
                    </button>
                  );
                })}
              </div>
            }
            label={gt`Pinned rows per column`}
            side="bottom"
          />
        ) : null}

        <SharedTooltipTrigger
          render={
            <button
              type="button"
              onClick={() => toggleSplitThread(noteThreadRef)}
              aria-pressed={isSplitPinned || isSplitPane}
              aria-label={isSplitPane ? gt`Unpin` : isLeftDuplicate ? gt`Duplicate` : gt`Pin`}
              className={cn(
                "grid size-6 shrink-0 cursor-pointer place-items-center rounded-md border transition-colors [-webkit-app-region:no-drag]",
                isLeftDuplicate
                  ? "border-yellow-400/80 bg-yellow-400/25 text-yellow-300 hover:bg-yellow-400/35 hover:text-yellow-100"
                  : isSplitPane
                    ? "border-primary/60 bg-primary/15 text-primary hover:bg-primary/25 hover:text-foreground"
                    : "border-border/80 bg-secondary/60 text-foreground hover:border-foreground/40 hover:bg-secondary",
              )}
            >
              {isSplitPane ? (
                <PinOffIcon className="size-3.5 shrink-0" aria-hidden />
              ) : isLeftDuplicate ? (
                <ArrowRightIcon className="size-3.5 shrink-0" aria-hidden />
              ) : (
                <PinIcon className="size-3.5 shrink-0" aria-hidden />
              )}
            </button>
          }
          label={isSplitPane ? <T>Unpin</T> : isLeftDuplicate ? <T>Duplicate</T> : <T>Pin</T>}
          side="bottom"
        />

        <Menu onOpenChange={(open) => !open && setConfirmingDelete(false)}>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Details`}
                    className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [-webkit-app-region:no-drag]"
                  />
                }
              >
                <SquareMenuIcon className="size-4" aria-hidden />
              </MenuTrigger>
            }
            label={gt`Details`}
            side="bottom"
          />
          <MenuPopup align="end" side="bottom" className="w-64">
            {splitPaneSlot !== null ? (
              <>
                <div className="flex h-8 items-center gap-1 px-2 text-xs text-foreground">
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {gt`Split slot ${{ current: splitPaneSlot.index + 1 }}/${{ total: splitPaneSlot.total }}`}
                  </span>
                  <button
                    type="button"
                    disabled={splitPaneSlot.index <= 0}
                    aria-label={gt`Move to previous slot`}
                    onClick={() => moveSplitThread(noteThreadRef, "prev")}
                    className="inline-flex h-6 cursor-pointer items-center gap-0.5 rounded border border-border/80 bg-secondary/60 px-1.5 text-2xs font-medium text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ArrowLeftIcon className="size-3" aria-hidden />
                    <T>Prev</T>
                  </button>
                  <button
                    type="button"
                    disabled={splitPaneSlot.index >= splitPaneSlot.total - 1}
                    aria-label={gt`Move to next slot`}
                    onClick={() => moveSplitThread(noteThreadRef, "next")}
                    className="inline-flex h-6 cursor-pointer items-center gap-0.5 rounded border border-border/80 bg-secondary/60 px-1.5 text-2xs font-medium text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <T>Next</T>
                    <ArrowRightIcon className="size-3" aria-hidden />
                  </button>
                </div>
                <MenuSeparator />
              </>
            ) : null}
            {activeNote ? (
              <>
                <div className="px-2 py-1.5 text-2xs text-muted-foreground">
                  <div className="font-medium text-foreground">
                    <T>Saved file</T>
                  </div>
                  <div className="mt-0.5 break-all font-mono">{activeNote.filePath}</div>
                </div>
                <MenuSeparator />
              </>
            ) : null}
            {confirmingDelete ? (
              <div className="flex items-center justify-between gap-2 px-2 py-1.5">
                <span className="text-xs text-destructive">
                  <T>Remove note?</T>
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setConfirmingDelete(false)}
                  >
                    <T>Cancel</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    onClick={() => void handleDeleteNote()}
                  >
                    <T>Delete</T>
                  </Button>
                </div>
              </div>
            ) : (
              <MenuItem
                closeOnClick={false}
                onClick={() => setConfirmingDelete(true)}
                className="text-destructive focus:text-destructive"
              >
                <Trash2Icon className="size-3.5 shrink-0" />
                <T>Delete note</T>
              </MenuItem>
            )}
          </MenuPopup>
        </Menu>
      </header>

      {loading ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      ) : notFound ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>Note not found</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>This note was removed from the list or does not exist.</T>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row gap-2">
            <Button type="button" size="sm" onClick={() => void handleCreateNote()}>
              <T>New note</T>
            </Button>
            {isSplitPane ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => unpinSplitThread(noteThreadRef)}
              >
                <T>Unpin</T>
              </Button>
            ) : null}
          </EmptyContent>
        </Empty>
      ) : errorMessage ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>Could not load note</T>
            </EmptyTitle>
            <EmptyDescription>{errorMessage}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : previewMode ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-sm text-foreground">
          {content.trim().length > 0 ? (
            <ChatMarkdown text={content} cwd={undefined} />
          ) : (
            <p className="text-muted-foreground">
              <T>Empty note.</T>
            </p>
          )}
        </div>
      ) : (
        <textarea
          aria-label={gt`Note content`}
          value={content}
          onChange={(event) => handleContentChange(event.target.value)}
          onBlur={() => void flushSave()}
          onKeyDown={handleEditorKeyDown}
          placeholder={gt`Write notes here…`}
          spellCheck
          className="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-3 font-mono text-sm leading-6 text-foreground placeholder:text-placeholder focus:outline-none"
        />
      )}

      {!loading && !notFound && !errorMessage ? (
        <div className="flex h-6 shrink-0 items-center justify-between border-t border-border/50 px-3 text-2xs text-muted-foreground">
          <span className="truncate font-mono">{activeNote?.filePath ?? ""}</span>
          <span className="shrink-0 tabular-nums">
            {gt`${{ lines: lineCount }} lines · ${{ chars: content.length }} chars`}
          </span>
        </div>
      ) : null}
    </div>
  );
}
