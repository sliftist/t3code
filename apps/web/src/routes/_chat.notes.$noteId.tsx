import { createFileRoute } from "@tanstack/react-router";

import { NoteThreadPane } from "../components/NoteThreadPane";
import { SidebarInset } from "../components/ui/sidebar";

function NoteDetailRoute() {
  const { noteId } = Route.useParams();
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      <NoteThreadPane noteId={noteId} />
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/notes/$noteId")({
  component: NoteDetailRoute,
});
