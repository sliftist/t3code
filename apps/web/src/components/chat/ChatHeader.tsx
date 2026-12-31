import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveProjectDisplayTitle,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, Var } from "gt-react";
import {
  ArrowRightIcon,
  ChevronDownIcon,
  EraserIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  Rows3Icon,
  StickyNoteIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { toastManager } from "../ui/toast";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readLocalApi } from "~/localApi";
import { useProjects } from "../../state/entities";
import { useEnvironmentLabel, useEnvironmentMachine } from "../../state/environments";
import { useProjectIconFallbacks } from "../../state/projects";
import { threadEnvironment } from "../../state/threads";
import { canShareWithGuestAtom } from "./guestShareAvailability";
import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useAtomValue } from "@effect/atom-react";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { resolveOrCreateNoteId } from "../../lib/notesApi";
import {
  isNoteThreadRef,
  makeNoteThreadRef,
  pinSplitThread,
  setMainPaneCollapsed,
  setSplitPaneRows,
  useSplitPanes,
  useSplitPaneRows,
  type SplitPaneRows,
} from "../../splitPaneStore";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { MainPaneControl } from "../MainPaneControl";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useClientSettings } from "../../hooks/useSettings";
import { GuestShareIndicator } from "./GuestShareControls";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadPlansMenu } from "../plans/ThreadPlans";

interface ChatHeaderProps {
  activeThreadEnvironmentId: EnvironmentId;
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  activeThreadLinkOrigin?: string | null | undefined;
  isServerThread: boolean;
  activeProject: EnvironmentProject | null;
  parentThreadLink: { threadId: ThreadId; title: string } | null;
  onOpenThread: (threadId: ThreadId) => void;
  rightPanelOpen: boolean;
  /** Omitted where the project is a plain label: a thread pop-out starts no threads. */
  onNewThreadInProject?: (() => void) | undefined;
  onOpenProjectSettings?: (() => void) | undefined;
  onFindInThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
  isSplitPinned?: boolean | undefined;
  isSplitPane?: boolean | undefined;
  onToggleSplitPin?: (() => void) | undefined;
  /** Kills the agent and clears the thread; absent while there is nothing to clear. */
  onClearThread?: (() => void) | undefined;
}

function resolveRenameCommit(input: {
  readonly title: string;
  readonly originalTitle: string;
}): { action: "commit"; title: string } | { action: "reject-empty" } | { action: "noop" } {
  const trimmed = input.title.trim();
  if (trimmed.length === 0) return { action: "reject-empty" };
  if (trimmed === input.originalTitle) return { action: "noop" };
  return { action: "commit", title: trimmed };
}

/** The thread's machine. A click opens a new thread there without a project. */
function MachineBreadcrumb({
  environmentId,
  label,
  startsThreads,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly startsThreads: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { scratchWorkspaceRootFor, startScratchThread } = useScratchProject();
  // Null while the machine is not connected, or where threads without a project are off.
  if (!startsThreads || scratchWorkspaceRootFor(environmentId) === null) {
    return (
      <SharedTooltipTrigger
        render={
          <span className="inline-flex min-w-0 max-w-full items-center text-xs text-muted-foreground" />
        }
        label={label}
      >
        {children}
      </SharedTooltipTrigger>
    );
  }
  const newThreadLabel = gt`New thread on ${{ machine: label }}`;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={newThreadLabel}
          // The new thread opens in the main pane, which may be folded away beside split panes.
          onClick={() =>
            void startScratchThread(environmentId).then(() => setMainPaneCollapsed(false))
          }
          className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]"
        />
      }
      label={newThreadLabel}
    >
      {children}
    </SharedTooltipTrigger>
  );
}

export const ChatHeader = memo(function ChatHeader({
  activeThreadEnvironmentId,
  activeThreadId,
  activeThreadTitle,
  activeThreadLinkOrigin,
  isServerThread,
  activeProject,
  parentThreadLink,
  onOpenThread,
  rightPanelOpen,
  onNewThreadInProject,
  onOpenProjectSettings,
  onFindInThread,
  isSplitPinned = false,
  isSplitPane = false,
  onToggleSplitPin,
  onClearThread,
}: ChatHeaderProps) {
  const gt = useGT();
  const projects = useProjects();
  const splitPaneRows = useSplitPaneRows();
  const splitPanes = useSplitPanes();
  const handleAddNotePane = () => {
    const pinnedNoteIds = new Set(
      splitPanes
        .filter((entry) => isNoteThreadRef(entry.threadRef))
        .map((entry) => entry.threadRef.threadId),
    );
    void resolveOrCreateNoteId(pinnedNoteIds).then((noteId) => {
      pinSplitThread(makeNoteThreadRef(noteId));
    });
  };
  const environmentLabel = useEnvironmentLabel(activeThreadEnvironmentId);
  const environmentMachine = useEnvironmentMachine(activeThreadEnvironmentId);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const iconFallbacks = useProjectIconFallbacks(activeProject, projectGroupingSettings);
  // A thread without a project shows nothing in its place.
  const activeProjectName =
    activeProject && !activeProject.isScratch
      ? resolveProjectDisplayTitle(activeProject, projects, projectGroupingSettings)
      : undefined;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const interfaceFont = useClientSettings((settings) => settings.fontFamilySans);
  const breadcrumbContainerRef = useRef<HTMLDivElement>(null);
  const [collapseParentTitle, setCollapseParentTitle] = useState(false);
  const activeThreadRef = scopeThreadRef(activeThreadEnvironmentId, activeThreadId);
  const canOperateThread = useEnvironmentScope(
    activeThreadEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const canShareWithGuest = useAtomValue(canShareWithGuestAtom(activeThreadEnvironmentId));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    environmentId: EnvironmentId;
    title: string;
  } | null>(null);
  if (
    renaming !== null &&
    (renaming.threadId !== activeThreadId ||
      renaming.environmentId !== activeThreadEnvironmentId ||
      !canOperateThread)
  ) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread &&
    renaming?.threadId === activeThreadId &&
    renaming.environmentId === activeThreadEnvironmentId
      ? renaming.title
      : null;
  const isRenamingTitle = renamingTitle !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the breadcrumb list DOM via ResizeObserver, a frame and font loads to collapse the parent title
  useEffect(() => {
    const list = breadcrumbContainerRef.current?.querySelector("ol");
    if (!list || !parentThreadLink) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const width = Array.from(list.children).reduce(
        (total, item) => {
          const label = item.querySelector('[data-slot="workspace-breadcrumb-text"]');
          const ellipsis = item.querySelector("[data-parent-breadcrumb-ellipsis]");
          return (
            total +
            (item.firstElementChild?.getBoundingClientRect().width ?? 0) +
            (label && getComputedStyle(label).maxWidth === "none"
              ? label.scrollWidth - label.clientWidth
              : 0) -
            (ellipsis?.getBoundingClientRect().width ?? 0)
          );
        },
        gap * (list.children.length - 1),
      );
      setCollapseParentTitle(width > list.clientWidth);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    document.fonts.addEventListener("loadingdone", measure);
    const stopObserving = observeResize(list, measure);
    return () => {
      cancelAnimationFrame(frame);
      document.fonts.removeEventListener("loadingdone", measure);
      stopObserving();
    };
  }, [
    // Title, font and rename changes resize the breadcrumb text without resizing the list, so it re-measures.
    activeProjectName,
    activeThreadTitle,
    parentThreadLink,
    interfaceFont,
    isRenamingTitle,
  ]);
  const renameCommittedRef = useRef(false);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const startRename = () => {
    if (
      !isServerThread ||
      !readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)
    )
      return;
    renameCommittedRef.current = false;
    setRenaming({
      environmentId: activeThreadEnvironmentId,
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const closeRename = () => {
    flushSync(() => setRenaming(null));
    titleButtonRef.current?.focus({ preventScroll: true });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({
      title,
      originalTitle: renamingTitle ?? activeThreadTitle,
    });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      environmentId: activeThreadEnvironmentId,
      input: { threadId: activeThreadId, title: resolution.title },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to rename thread`,
          description: error instanceof Error ? error.message : gt`An error occurred.`,
        });
      }
    });
  };
  const { openMenu, closeMenu } = useThreadActionMenu({
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: startRename,
    onFind: onFindInThread,
    canShareWithGuest,
    shortcutLabel: (command) => shortcutLabelForCommand(keybindings, command),
  });
  const openMenuFromTitle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (isTrailingDoubleClick(event.detail)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu({ x: rect.left, y: rect.bottom + 4 }, contextMenuSourceOf(event));
  };
  // A native menu takes the second click, so only the in-page menu lets a double-click reach here.
  const handleTitleDoubleClick = (event: ReactMouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("[data-thread-title-chevron]") !== null) return;
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null) return;
    if (!isServerThread && onOpenProjectSettings === undefined) return;
    event.preventDefault();
    if (!isServerThread) {
      const api = readLocalApi();
      if (!api) return;
      void api.contextMenu
        .show(
          [{ id: "project-settings", label: gt`Project settings`, icon: "settings" }],
          { x: event.clientX, y: event.clientY },
          contextMenuSourceOf(event),
        )
        .then((action) => {
          if (action === "project-settings") onOpenProjectSettings?.();
        });
      return;
    }
    openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      renameCommittedRef.current = true;
      commitRename(event.currentTarget.value);
      closeRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      renameCommittedRef.current = true;
      closeRename();
    }
  };
  const draftProjectFlashKey =
    !isServerThread && activeProject
      ? `${activeThreadEnvironmentId}:${activeProject.id}:${activeProjectName ?? ""}`
      : null;
  const draftMachineFlashKey =
    !isServerThread && environmentLabel
      ? `${activeThreadEnvironmentId}:${activeProject?.id ?? ""}:${environmentLabel}`
      : null;
  const projectParensContent =
    activeProject && activeProjectName !== undefined ? (
      draftProjectFlashKey !== null ? (
        <span
          key={draftProjectFlashKey}
          className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md px-1 -mx-1 animate-draft-project-flash"
        >
          <ProjectFavicon
            project={activeProject}
            fallbackProjects={iconFallbacks}
            className="size-3 shrink-0"
          />
          <span className="truncate">({activeProjectName ?? ""})</span>
        </span>
      ) : (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1">
          <span className="truncate">({activeProjectName ?? ""})</span>
        </span>
      )
    ) : null;
  const projectParensNode =
    activeProject && projectParensContent ? (
      onNewThreadInProject === undefined ? (
        <SharedTooltipTrigger
          render={
            <span className="inline-flex min-w-0 max-w-[12rem] shrink items-center text-sm text-foreground/60" />
          }
          label={activeProjectName}
        >
          {projectParensContent}
        </SharedTooltipTrigger>
      ) : (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={gt`New thread in ${{ project: activeProjectName }}`}
              onClick={onNewThreadInProject}
              className="inline-flex min-w-0 max-w-[12rem] shrink cursor-pointer items-center rounded-sm text-sm text-foreground/60 transition-colors hover:text-foreground/90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]"
            />
          }
          label={
            <>
              <T>
                New thread in <Var>{activeProjectName}</Var>
              </T>
            </>
          }
        >
          {projectParensContent}
        </SharedTooltipTrigger>
      )
    ) : null;
  const machineLabelContent = environmentLabel ? (
    draftMachineFlashKey !== null ? (
      <span
        key={draftMachineFlashKey}
        className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md px-1 -mx-1 animate-draft-machine-flash"
      >
        <EnvironmentMachineIcon kind={environmentMachine} className="size-3 shrink-0" />
        <span className="truncate" dir={textDirection(environmentLabel)}>
          {environmentLabel}
        </span>
      </span>
    ) : (
      <span className="inline-flex min-w-0 max-w-full items-center gap-1">
        <EnvironmentMachineIcon kind={environmentMachine} className="size-3 shrink-0" />
        <span className="truncate" dir={textDirection(environmentLabel)}>
          {environmentLabel}
        </span>
      </span>
    )
  ) : null;
  const isLeftDuplicate = !isSplitPane && isSplitPinned;
  return (
    <div
      ref={breadcrumbContainerRef}
      className={cn(
        "pointer-events-none relative z-10 flex min-w-0 flex-1 items-center gap-2 pr-10 sm:gap-2.5 [&_a]:pointer-events-auto [&_button]:pointer-events-auto [&_input]:pointer-events-auto [&_[role=group]]:pointer-events-auto",
        rightPanelOpen && "pr-10",
      )}
      onContextMenu={handleHeaderContextMenu}
    >
      {/* A pop-out, which starts no threads, has no panes beside it. */}
      {!isSplitPane && onNewThreadInProject !== undefined ? (
        <MainPaneControl className="-ml-1.5" />
      ) : null}
      <WorkspaceBreadcrumb
        ariaLabel={gt`Thread breadcrumb`}
        className="flex-1 overflow-clip [overflow-clip-margin:10px]"
      >
        {environmentLabel && machineLabelContent ? (
          <>
            <WorkspaceBreadcrumbItem className="max-w-[11rem] shrink">
              <MachineBreadcrumb
                environmentId={activeThreadEnvironmentId}
                label={environmentLabel}
                // As with the project, a pop-out starts no threads.
                startsThreads={onNewThreadInProject !== undefined}
              >
                {machineLabelContent}
              </MachineBreadcrumb>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
          </>
        ) : null}
        {parentThreadLink ? (
          <>
            <WorkspaceBreadcrumbItem>
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Open parent thread: ${{ title: parentThreadLink.title }}`}
                    onClick={() => onOpenThread(parentThreadLink.threadId)}
                    className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
                label={parentThreadLink.title}
              >
                <WorkspaceBreadcrumbText
                  aria-hidden
                  className={collapseParentTitle ? "w-0" : undefined}
                >
                  {parentThreadLink.title}
                </WorkspaceBreadcrumbText>
                {collapseParentTitle ? (
                  <span aria-hidden data-parent-breadcrumb-ellipsis>
                    ...
                  </span>
                ) : null}
              </SharedTooltipTrigger>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
          </>
        ) : null}
        <WorkspaceBreadcrumbItem current className="min-w-10 flex-1">
          {renamingTitle !== null ? (
            <input
              autoFocus
              dir="auto"
              aria-label={gt`Thread title`}
              className="min-w-0 flex-1 rounded-sm bg-transparent text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
              defaultValue={renamingTitle}
              onBlur={(event) => {
                if (renameCommittedRef.current) return;
                if (
                  event.relatedTarget instanceof HTMLElement &&
                  event.relatedTarget.closest("button")
                ) {
                  setRenaming(null);
                  return;
                }
                commitRename(event.currentTarget.value);
              }}
              onFocus={(event) => event.currentTarget.select()}
              onKeyDown={handleRenameKeyDown}
            />
          ) : (
            <div className="flex min-w-0 max-w-full items-center gap-1.5">
              {isServerThread ? (
                <SharedTooltipTrigger
                  render={
                    <button
                      ref={titleButtonRef}
                      type="button"
                      aria-label={gt`Thread actions for ${{ title: activeThreadTitle }}`}
                      aria-haspopup="menu"
                      onClick={openMenuFromTitle}
                      onDoubleClick={canOperateThread ? handleTitleDoubleClick : undefined}
                      className="group/thread-title inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                  label={<div dir={textDirection(activeThreadTitle)}>{activeThreadTitle}</div>}
                >
                  <h2 className="min-w-0" dir={textDirection(activeThreadTitle)}>
                    <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
                  </h2>
                  <ChevronDownIcon
                    aria-hidden
                    data-thread-title-chevron
                    className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/thread-title:opacity-100 group-focus-visible/thread-title:opacity-100"
                  />
                </SharedTooltipTrigger>
              ) : (
                <SharedTooltipTrigger
                  render={
                    <h2
                      aria-label={activeThreadTitle}
                      className="min-w-0"
                      dir={textDirection(activeThreadTitle)}
                    />
                  }
                  label={<div dir={textDirection(activeThreadTitle)}>{activeThreadTitle}</div>}
                >
                  <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
                </SharedTooltipTrigger>
              )}
              {isServerThread && canOperateThread ? (
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={gt`Rename thread`}
                      onClick={(event) => {
                        event.stopPropagation();
                        startRename();
                      }}
                      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [-webkit-app-region:no-drag]"
                    >
                      <PencilIcon className="size-3" aria-hidden />
                    </button>
                  }
                  label={gt`Rename thread`}
                  side="bottom"
                />
              ) : null}
              {projectParensNode}
            </div>
          )}
          {renamingTitle === null && activeThreadLinkOrigin ? (
            <SharedTooltipTrigger
              render={<Badge variant="info" size="sm" />}
              label={
                <>
                  <T>
                    Started by an agent on <Var>{activeThreadLinkOrigin}</Var> through a linked
                    environment.
                  </T>
                </>
              }
            >
              <T>
                From <Var>{activeThreadLinkOrigin}</Var>
              </T>
            </SharedTooltipTrigger>
          ) : null}
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      {onClearThread === undefined ? null : (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              onClick={onClearThread}
              aria-label={gt`Clear thread`}
              className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-secondary/60 px-1.5 text-xs text-foreground transition-colors hover:border-destructive/60 hover:bg-destructive/15 [-webkit-app-region:no-drag]"
            />
          }
          label={<T>Kill the agent and start over with an empty thread</T>}
          side="bottom"
        >
          <EraserIcon className="size-3.5 shrink-0" aria-hidden />
          <T>Clear</T>
        </SharedTooltipTrigger>
      )}
      {isServerThread ? (
        <ThreadPlansMenu
          environmentId={activeThreadEnvironmentId}
          threadId={activeThreadId}
          title={activeThreadTitle}
        />
      ) : null}
      {!isSplitPane ? (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              onClick={handleAddNotePane}
              aria-label={gt`Add note pane`}
              className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md border border-border/80 bg-secondary/60 text-amber-300 transition-colors hover:border-amber-300/60 hover:bg-secondary hover:text-amber-200 [-webkit-app-region:no-drag]"
            >
              <StickyNoteIcon className="size-3.5 shrink-0" aria-hidden />
            </button>
          }
          label={<T>Pin note pane</T>}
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
      {isServerThread && onToggleSplitPin ? (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              onClick={onToggleSplitPin}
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
      ) : null}
      {isServerThread ? <GuestShareIndicator threadRef={activeThreadRef} /> : null}
    </div>
  );
});
