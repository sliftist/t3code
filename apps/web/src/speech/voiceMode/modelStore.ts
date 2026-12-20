/// <reference lib="webworker" />
/**
 * The speech model's files on the device's disk. They are never held in memory whole: a tablet
 * ends a page that tries.
 */

const FOLDER = "t3code-voice-mode";
const LOCK = "t3code-voice-mode-model";

export interface ModelFile {
  readonly url: string;
  readonly name: string;
  readonly bytes: number;
}

export interface StoredFile {
  readAll(): Uint8Array<ArrayBuffer>;
  /** Looks like the whole file to the runtime, and reads from the disk what is taken out of it. */
  readonly lazy: Uint8Array;
}

/** The runtime copies each slice before it takes the next one, so they can share their memory. */
class FileBytes extends Uint8Array {
  private shared = new Uint8Array(0);
  private readonly handle: FileSystemSyncAccessHandle;
  private readonly size: number;
  constructor(handle: FileSystemSyncAccessHandle, size: number) {
    super(0);
    this.handle = handle;
    this.size = size;
  }
  override get byteLength(): number {
    return this.size;
  }
  override get length(): number {
    return this.size;
  }
  override subarray(from = 0, to = this.size): Uint8Array<ArrayBuffer> {
    if (this.shared.length < to - from) this.shared = new Uint8Array(to - from);
    const part = this.shared.subarray(0, to - from);
    const read = this.handle.read(part, { at: from });
    if (read !== part.length) {
      throw new Error(`The speech model could not be read from the disk at ${from}.`);
    }
    return part;
  }
}

/** Goes on where an earlier download was broken off. */
async function complete(
  handle: FileSystemSyncAccessHandle,
  file: ModelFile,
  onProgress: (bytes: number) => void,
): Promise<void> {
  let at = handle.getSize();
  if (at > file.bytes) {
    handle.truncate(0);
    at = 0;
  }
  onProgress(at);
  if (at === file.bytes) return;
  const response = await fetch(file.url, at > 0 ? { headers: { range: `bytes=${at}-` } } : {});
  if (!response.ok || response.body === null) {
    throw new Error(`Could not download the speech model (${file.name}: ${response.status}).`);
  }
  if (response.status !== 206) {
    handle.truncate(0);
    at = 0;
  }
  const reader = response.body.getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    handle.write(part.value, { at });
    at += part.value.length;
    onProgress(at);
  }
  handle.flush();
  if (at !== file.bytes) {
    throw new Error(`The download of the speech model broke off (${file.name}). Try again.`);
  }
}

/** Downloads what is missing and gives `use` the files, which are closed again afterwards. */
export async function withModelFiles<Name extends string, Result>(
  files: Readonly<Record<Name, ModelFile>>,
  onProgress: (share: number) => void,
  use: (stored: Readonly<Record<Name, StoredFile>>) => Promise<Result>,
): Promise<Result> {
  // One tab at a time, as a file can be open only once.
  return navigator.locks.request(LOCK, async () => {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle(FOLDER, { create: true });
    const entries = Object.entries(files) as [Name, ModelFile][];
    const known = new Set(entries.map(([, file]) => file.name));
    for await (const name of folder.keys()) {
      if (!known.has(name)) await folder.removeEntry(name);
    }
    const total = entries.reduce((sum, [, file]) => sum + file.bytes, 0);
    const here = new Map<Name, number>();
    const handles: FileSystemSyncAccessHandle[] = [];
    try {
      const stored: Partial<Record<Name, StoredFile>> = {};
      for (const [key, file] of entries) {
        const entry = await folder.getFileHandle(file.name, { create: true });
        const handle = await entry.createSyncAccessHandle();
        handles.push(handle);
        await complete(handle, file, (bytes) => {
          here.set(key, bytes);
          onProgress(Array.from(here.values()).reduce((sum, value) => sum + value, 0) / total);
        });
        const lazy = new FileBytes(handle, file.bytes);
        stored[key] = { lazy, readAll: () => lazy.subarray() as Uint8Array<ArrayBuffer> };
      }
      return await use(stored as Record<Name, StoredFile>);
    } finally {
      for (const handle of handles) handle.close();
    }
  }) as Promise<Result>;
}
