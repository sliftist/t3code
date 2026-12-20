import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { SidebarInset } from "../components/ui/sidebar";
import { Spinner } from "../components/ui/spinner";
import { resolveOrCreateNoteId } from "../lib/notesApi";

function NotesIndexRoute() {
  const navigate = useNavigate();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the most recent note or creates one on entering /notes
  useEffect(() => {
    let cancelled = false;
    void resolveOrCreateNoteId().then((noteId) => {
      if (cancelled) return;
      void navigate({
        to: "/notes/$noteId",
        params: { noteId },
        replace: true,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  return (
    <SidebarInset className="flex h-svh min-h-0 items-center justify-center overflow-hidden md:h-dvh">
      <Spinner />
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/notes/")({
  component: NotesIndexRoute,
});
