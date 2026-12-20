import { useSyncExternalStore } from "react";

export interface NoteSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly preview: string;
  readonly filePath: string;
}

export interface NoteDetail extends NoteSummary {
  readonly content: string;
}

type Listener = () => void;
const listeners = new Set<Listener>();
let notesVersion = 0;

export function notifyNotesChanged(): void {
  notesVersion += 1;
  for (const listener of listeners) {
    listener();
  }
}

function subscribeNotes(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getNotesVersion(): number {
  return notesVersion;
}

export function useNotesVersion(): number {
  return useSyncExternalStore(subscribeNotes, getNotesVersion, getNotesVersion);
}

async function fetchNotesJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
    ...init,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(text || `Notes request failed (${response.status})`);
  }
  return (await response.json()) as T;
}

export async function listNotes(): Promise<{ notes: NoteSummary[]; notesDir: string }> {
  return fetchNotesJson<{ notes: NoteSummary[]; notesDir: string }>("/api/notes");
}

export async function getNote(id: string): Promise<NoteDetail> {
  const data = await fetchNotesJson<{ note: NoteDetail }>(`/api/notes/${encodeURIComponent(id)}`);
  return data.note;
}

export async function createNote(input?: {
  title?: string;
  content?: string;
}): Promise<NoteDetail> {
  const data = await fetchNotesJson<{ note: NoteDetail }>("/api/notes", {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
  notifyNotesChanged();
  return data.note;
}

export async function updateNote(
  id: string,
  input: { title?: string; content?: string },
): Promise<NoteDetail> {
  const data = await fetchNotesJson<{ note: NoteDetail }>(`/api/notes/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  notifyNotesChanged();
  return data.note;
}

export async function deleteNote(id: string): Promise<void> {
  await fetchNotesJson<{ ok: boolean }>(`/api/notes/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  notifyNotesChanged();
}

export async function resolveOrCreateNoteId(
  preferredExcludeIds?: ReadonlySet<string>,
): Promise<string> {
  const { notes } = await listNotes();
  const candidate = notes.find((note) => !preferredExcludeIds?.has(note.id)) ?? notes[0] ?? null;
  if (candidate) return candidate.id;
  const created = await createNote({ title: "Untitled note", content: "" });
  return created.id;
}
