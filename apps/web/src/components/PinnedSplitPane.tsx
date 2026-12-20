import { useAtomValue } from "@effect/atom-react";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PinOffIcon } from "lucide-react";

import { ComposerHandleContext } from "../composerHandleContext";
import { isNoteThreadRef, isPlanThreadRef, unpinSplitThread } from "../splitPaneStore";
import { NoteThreadPane } from "./NoteThreadPane";
import { PlanPane } from "./plans/PlanPane";
import { useQuietThreadShell } from "../state/entities";
import { environmentUnreachableAtom } from "../state/presentation";
import { useEnvironmentShellStatus } from "../state/shell";
import { useEnvironmentThread } from "../state/threads";
import { useThreadPopout } from "../threadPopoutStore";
import { isThreadRouteSnapshotAuthoritative, resolveThreadRouteRenderState } from "../threadRoutes";
import ChatView from "./ChatView";
import { PoppedOutThreadState } from "./ThreadPopoutHost";
import { useOpenThreadFamily, useThreadLoadFailure } from "./ThreadRouteView";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { Spinner } from "./ui/spinner";

export function PinnedSplitPane({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  if (isNoteThreadRef(threadRef)) {
    return <NoteThreadPane noteId={threadRef.threadId} isSplitPane />;
  }
  if (isPlanThreadRef(threadRef)) {
    return <PlanPane planId={threadRef.threadId} isSplitPane />;
  }
  return <PinnedServerThreadPane threadRef={threadRef} />;
}

function PinnedServerThreadPane({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const messages = useMessages();
  const shell = useQuietThreadShell(threadRef);
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  const shellStatus = useEnvironmentShellStatus(threadRef.environmentId);
  const environmentUnreachable = useAtomValue(environmentUnreachableAtom(threadRef.environmentId));
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);

  const unlistedThreadRef = shell === null ? threadRef : null;
  const unlistedThreadDetail = useEnvironmentThread(
    unlistedThreadRef?.environmentId ?? null,
    unlistedThreadRef?.threadId ?? null,
  );
  useOpenThreadFamily(threadRef, bootstrapComplete && unlistedThreadRef !== null);

  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete,
    serverThreadExists: shell !== null,
    serverThreadDeleted: shell?.deletedAt != null,
    unlistedThreadDetail,
    draftThreadExists: false,
    environmentUnreachable,
  });
  const loadFailure = useThreadLoadFailure(
    unlistedThreadRef,
    renderState,
    unlistedThreadDetail.error,
  );

  const handleUnpin = () => unpinSplitThread(threadRef);

  const unpinBar = (
    <div className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center justify-end border-b border-border/60 px-3">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={handleUnpin}
        aria-label={gt`Unpin from split view`}
      >
        <PinOffIcon className="size-3.5" />
        <T>Unpin</T>
      </Button>
    </div>
  );

  if (renderState === "unreachable") {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {unpinBar}
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>Thread unavailable</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>This thread is on an environment this app is not connected to.</T>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" size="sm" onClick={handleUnpin}>
              <T>Unpin</T>
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  if (renderState === "missing") {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {unpinBar}
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>Thread not found</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>This pinned thread was deleted or is no longer available.</T>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" size="sm" onClick={handleUnpin}>
              <T>Unpin</T>
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  if (loadFailure !== null && shell === null) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {unpinBar}
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>Could not load this thread</T>
            </EmptyTitle>
            <EmptyDescription>{threadErrorText(loadFailure, messages)}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" size="sm" onClick={handleUnpin}>
              <T>Unpin</T>
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  if (poppedOut) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {unpinBar}
        <PoppedOutThreadState threadRef={threadRef} />
      </div>
    );
  }

  if (renderState !== "ready" && shell === null) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {unpinBar}
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      </div>
    );
  }

  return (
    <BackgroundThreadContext value>
      <ComposerHandleContext value={null}>
        <ChatView
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          routeKind="server"
          splitPane
          containedTitlebarControls
        />
      </ComposerHandleContext>
    </BackgroundThreadContext>
  );
}
