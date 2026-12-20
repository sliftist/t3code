// oxlint-disable effecttsgo/node-builtin-import
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";

import { authenticateRawRouteWithScope } from "../http.ts";

const NOTES_API_MAX_BODY_BYTES = 10 * 1024 * 1024;
const NOTE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,120}$/;
const INDEX_FILE_NAME = ".index.json";

interface NotesIndex {
  titles: Record<string, string>;
  deleted: string[];
}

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

function resolveNotesDir(): string {
  const override = process.env.T3CODE_NOTES_DIR?.trim();
  if (override && override.length > 0) return override;
  return NodePath.join(NodeOs.homedir(), ".t3", "notes");
}

function isValidNoteId(id: string): boolean {
  return NOTE_ID_PATTERN.test(id);
}

function noteFilePath(notesDir: string, id: string): string {
  return NodePath.join(notesDir, `${id}.md`);
}

function indexFilePath(notesDir: string): string {
  return NodePath.join(notesDir, INDEX_FILE_NAME);
}

async function ensureNotesDir(): Promise<string> {
  const dir = resolveNotesDir();
  await NodeFs.mkdir(dir, { recursive: true });
  return dir;
}

async function readNotesIndex(notesDir: string): Promise<NotesIndex> {
  try {
    const raw = await NodeFs.readFile(indexFilePath(notesDir), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return { titles: {}, deleted: [] };
    }
    const record = parsed as Record<string, unknown>;
    const titles: Record<string, string> = {};
    if (typeof record.titles === "object" && record.titles !== null) {
      for (const [key, value] of Object.entries(record.titles as Record<string, unknown>)) {
        if (typeof value === "string") titles[key] = value;
      }
    }
    const deleted = Array.isArray(record.deleted)
      ? record.deleted.filter((item): item is string => typeof item === "string")
      : [];
    return { titles, deleted };
  } catch {
    return { titles: {}, deleted: [] };
  }
}

async function writeNotesIndex(notesDir: string, index: NotesIndex): Promise<void> {
  const target = indexFilePath(notesDir);
  const tmp = `${target}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  await NodeFs.writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`, "utf8");
  await NodeFs.rename(tmp, target);
}

function derivePreview(content: string): string {
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed.slice(0, 120);
  }
  return "";
}

function defaultTitleForId(id: string): string {
  return id.replace(/[_-]+/g, " ").trim() || "Untitled note";
}

function createNoteId(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = NodeCrypto.randomBytes(3).toString("hex");
  return `note-${stamp}-${suffix}`;
}

async function listNotesFromDisk(): Promise<{ notes: NoteSummary[]; notesDir: string }> {
  const notesDir = await ensureNotesDir();
  const index = await readNotesIndex(notesDir);
  const deletedSet = new Set(index.deleted);
  const entries = await NodeFs.readdir(notesDir, { withFileTypes: true });
  const notes: NoteSummary[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.startsWith(".")) continue;
    if (!entry.name.endsWith(".md")) continue;
    const id = entry.name.slice(0, -3);
    if (!isValidNoteId(id)) continue;
    if (deletedSet.has(id)) continue;

    const fullPath = NodePath.join(notesDir, entry.name);
    try {
      const [stat, content] = await Promise.all([
        NodeFs.stat(fullPath),
        NodeFs.readFile(fullPath, "utf8"),
      ]);
      notes.push({
        id,
        title: index.titles[id]?.trim() || defaultTitleForId(id),
        updatedAt: stat.mtime.toISOString(),
        preview: derivePreview(content),
        filePath: fullPath,
      });
    } catch {
      // Skip unreadable entries.
    }
  }

  notes.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return { notes, notesDir };
}

async function readNoteFromDisk(id: string): Promise<NoteDetail | null> {
  if (!isValidNoteId(id)) return null;
  const notesDir = await ensureNotesDir();
  const index = await readNotesIndex(notesDir);
  if (index.deleted.includes(id)) return null;
  const fullPath = noteFilePath(notesDir, id);
  try {
    const [stat, content] = await Promise.all([
      NodeFs.stat(fullPath),
      NodeFs.readFile(fullPath, "utf8"),
    ]);
    return {
      id,
      title: index.titles[id]?.trim() || defaultTitleForId(id),
      updatedAt: stat.mtime.toISOString(),
      preview: derivePreview(content),
      filePath: fullPath,
      content,
    };
  } catch {
    return null;
  }
}

async function createNoteOnDisk(input: {
  title?: string | undefined;
  content?: string | undefined;
}): Promise<NoteDetail> {
  const notesDir = await ensureNotesDir();
  const index = await readNotesIndex(notesDir);
  const id = createNoteId();
  const title = input.title?.trim() || "Untitled note";
  const content = input.content ?? "";
  const fullPath = noteFilePath(notesDir, id);
  await NodeFs.writeFile(fullPath, content, "utf8");
  index.titles[id] = title;
  await writeNotesIndex(notesDir, index);
  const stat = await NodeFs.stat(fullPath);
  return {
    id,
    title,
    updatedAt: stat.mtime.toISOString(),
    preview: derivePreview(content),
    filePath: fullPath,
    content,
  };
}

async function updateNoteOnDisk(
  id: string,
  input: { title?: string | undefined; content?: string | undefined },
): Promise<NoteDetail | null> {
  if (!isValidNoteId(id)) return null;
  const notesDir = await ensureNotesDir();
  const index = await readNotesIndex(notesDir);
  if (index.deleted.includes(id)) return null;
  const fullPath = noteFilePath(notesDir, id);
  try {
    await NodeFs.stat(fullPath);
  } catch {
    return null;
  }

  let content: string;
  if (typeof input.content === "string") {
    await NodeFs.writeFile(fullPath, input.content, "utf8");
    content = input.content;
  } else {
    content = await NodeFs.readFile(fullPath, "utf8");
  }

  if (typeof input.title === "string") {
    const trimmed = input.title.trim();
    if (trimmed.length > 0) {
      index.titles[id] = trimmed;
      await writeNotesIndex(notesDir, index);
    }
  }

  const stat = await NodeFs.stat(fullPath);
  return {
    id,
    title: index.titles[id]?.trim() || defaultTitleForId(id),
    updatedAt: stat.mtime.toISOString(),
    preview: derivePreview(content),
    filePath: fullPath,
    content,
  };
}

async function softDeleteNoteOnDisk(id: string): Promise<boolean> {
  if (!isValidNoteId(id)) return false;
  const notesDir = await ensureNotesDir();
  const index = await readNotesIndex(notesDir);
  // Soft delete only: keep the underlying .md file untouched on disk.
  if (!index.deleted.includes(id)) {
    index.deleted.push(id);
    await writeNotesIndex(notesDir, index);
  }
  return true;
}

const handleNotesAuthErrors = <E, R>(
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  effect.pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
    } as never),
    HttpMiddleware.decompression({ maxDecompressedSize: NOTES_API_MAX_BODY_BYTES }),
  );

function extractNoteIdFromRequest(request: HttpServerRequest.HttpServerRequest): string | null {
  const pathname = request.url.split("?", 1)[0] ?? "";
  const prefix = "/api/notes/";
  if (!pathname.startsWith(prefix)) return null;
  const raw = pathname.slice(prefix.length);
  if (raw.includes("/")) return null;
  try {
    const decoded = decodeURIComponent(raw);
    return isValidNoteId(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

const listRoute = HttpRouter.add(
  "GET",
  "/api/notes",
  handleNotesAuthErrors(
    Effect.gen(function* () {
      yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
      const result = yield* Effect.promise(() => listNotesFromDisk());
      return yield* HttpServerResponse.json(result);
    }),
  ),
);

const createRoute = HttpRouter.add(
  "POST",
  "/api/notes",
  handleNotesAuthErrors(
    Effect.gen(function* () {
      yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
      const record =
        typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
      const title = typeof record.title === "string" ? record.title : undefined;
      const content = typeof record.content === "string" ? record.content : undefined;
      const note = yield* Effect.promise(() => createNoteOnDisk({ title, content }));
      return yield* HttpServerResponse.json({ note }, { status: 201 });
    }),
  ),
);

const getRoute = HttpRouter.add(
  "GET",
  "/api/notes/:id",
  handleNotesAuthErrors(
    Effect.gen(function* () {
      yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const id = extractNoteIdFromRequest(request);
      if (!id) {
        return yield* HttpServerResponse.json({ error: "Invalid note id" }, { status: 400 });
      }
      const note = yield* Effect.promise(() => readNoteFromDisk(id));
      if (!note) {
        return yield* HttpServerResponse.json({ error: "Note not found" }, { status: 404 });
      }
      return yield* HttpServerResponse.json({ note });
    }),
  ),
);

const updateRoute = HttpRouter.add(
  "PUT",
  "/api/notes/:id",
  handleNotesAuthErrors(
    Effect.gen(function* () {
      yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const id = extractNoteIdFromRequest(request);
      if (!id) {
        return yield* HttpServerResponse.json({ error: "Invalid note id" }, { status: 400 });
      }
      const body = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
      const record =
        typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
      const title = typeof record.title === "string" ? record.title : undefined;
      const content = typeof record.content === "string" ? record.content : undefined;
      const note = yield* Effect.promise(() => updateNoteOnDisk(id, { title, content }));
      if (!note) {
        return yield* HttpServerResponse.json({ error: "Note not found" }, { status: 404 });
      }
      return yield* HttpServerResponse.json({ note });
    }),
  ),
);

const deleteRoute = HttpRouter.add(
  "DELETE",
  "/api/notes/:id",
  handleNotesAuthErrors(
    Effect.gen(function* () {
      yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const id = extractNoteIdFromRequest(request);
      if (!id) {
        return yield* HttpServerResponse.json({ error: "Invalid note id" }, { status: 400 });
      }
      yield* Effect.promise(() => softDeleteNoteOnDisk(id));
      return yield* HttpServerResponse.json({ ok: true });
    }),
  ),
);

export const layer = Layer.mergeAll(listRoute, createRoute, getRoute, updateRoute, deleteRoute);
