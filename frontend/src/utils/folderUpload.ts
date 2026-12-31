export interface DroppedMediaItem {
  file: File;
  folderName: string | null;
}

type WebkitEntryLike = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (cb: (f: File) => void, err?: (e: unknown) => void) => void;
  createReader?: () => {
    readEntries: (cb: (entries: WebkitEntryLike[]) => void, err?: (e: unknown) => void) => void;
  };
};

function readAllDirectoryEntries(entry: WebkitEntryLike): Promise<WebkitEntryLike[]> {
  return new Promise((resolve) => {
    const reader = entry.createReader?.();
    if (!reader) {
      resolve([]);
      return;
    }
    const collected: WebkitEntryLike[] = [];
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          if (!batch || batch.length === 0) {
            resolve(collected);
            return;
          }
          collected.push(...batch);
          readBatch();
        },
        () => resolve(collected),
      );
    };
    readBatch();
  });
}

function entryToFile(entry: WebkitEntryLike): Promise<File | null> {
  return new Promise((resolve) => {
    if (!entry.file) {
      resolve(null);
      return;
    }
    entry.file(
      (f) => resolve(f),
      () => resolve(null),
    );
  });
}

const SCAN_YIELD_EVERY = 100;

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function walkEntry(
  entry: WebkitEntryLike,
  rootFolderName: string | null,
  out: DroppedMediaItem[],
  state: { visited: number; onProgress?: (scanned: number) => void },
): Promise<void> {
  state.visited += 1;
  if (state.visited % SCAN_YIELD_EVERY === 0) {
    state.onProgress?.(out.length);
    await yieldToMainThread();
  }
  if (entry.isFile) {
    const f = await entryToFile(entry);
    if (f) {
      out.push({ file: f, folderName: rootFolderName });
    }
    return;
  }
  if (entry.isDirectory) {
    // 1-level folder grouping: always keep the top-level dropped directory name.
    const nextFolder = rootFolderName ?? (entry.name.trim() || null);
    const children = await readAllDirectoryEntries(entry);
    for (const child of children) {
      await walkEntry(child, nextFolder, out, state);
    }
  }
}

/**
 * Extract files (and top-level folder names when dragging directories) from a drop event.
 * Yields periodically to the main thread so scanning very large directories stays responsive.
 */
export async function extractFilesFromDrop(
  dataTransfer: DataTransfer,
  options?: { onProgress?: (scanned: number) => void },
): Promise<DroppedMediaItem[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries: WebkitEntryLike[] = [];
  for (const item of items) {
    const raw = (item as DataTransferItem & { webkitGetAsEntry?: () => unknown })
      .webkitGetAsEntry?.();
    if (raw && typeof raw === "object" && "isFile" in raw && "isDirectory" in raw) {
      entries.push(raw as WebkitEntryLike);
    }
  }

  if (entries.length === 0) {
    const picked = extractFilesFromInput(dataTransfer.files);
    options?.onProgress?.(picked.length);
    return picked;
  }

  const out: DroppedMediaItem[] = [];
  const state = { visited: 0, onProgress: options?.onProgress };
  for (const entry of entries) {
    await walkEntry(entry, null, out, state);
  }
  options?.onProgress?.(out.length);
  return out;
}

/**
 * Extract files and top-level folder name from `<input type="file">` (including `webkitdirectory`).
 */
export function extractFilesFromInput(files: FileList | File[]): DroppedMediaItem[] {
  const list = Array.from(files);
  return list.map((file) => {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? "";
    const parts = rel
      .replace(/\\/g, "/")
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean);
    // Only set folderName when path contains at least "<folder>/<file>"
    const folderName = parts.length >= 2 ? parts[0] : null;
    return { file, folderName };
  });
}

/**
 * Parse 1-based index/range expressions such as "1-5, 8, 10–12" into sorted unique indices
 * strictly within [1..maxIndex].
 */
export function parseIndexSelection(expr: string, maxIndex: number): number[] {
  if (!expr.trim() || maxIndex <= 0) return [];
  const chosen = new Set<number>();
  const tokens = expr
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const tok of tokens) {
    const rangeMatch = tok.match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (rangeMatch) {
      const a = Number(rangeMatch[1]);
      const b = Number(rangeMatch[2]);
      const start = Math.max(1, Math.min(a, b));
      const end = Math.min(maxIndex, Math.max(a, b));
      for (let i = start; i <= end; i += 1) {
        chosen.add(i);
      }
      continue;
    }
    if (/^\d+$/.test(tok)) {
      const n = Number(tok);
      if (n >= 1 && n <= maxIndex) {
        chosen.add(n);
      }
    }
  }
  return Array.from(chosen).sort((a, b) => a - b);
}
