import { invoke } from '@tauri-apps/api/core';
import type { DraftSummary, SaveDraftInput } from './types';

export function createDraftAutosave(options: {
  readInput: () => SaveDraftInput | null;
  onSaved: (draft: DraftSummary) => void;
  onStatus: (status: string, error: string) => void;
  initiallyDirty?: boolean;
}) {
  let dirty = options.initiallyDirty ?? false;
  let timer: number | undefined;
  let inFlight: Promise<boolean> | null = null;

  async function saveEdits() {
    try {
      while (dirty) {
        dirty = false;
        const input = options.readInput();
        if (!input) {
          options.onStatus('Ready', '');
          break;
        }
        options.onStatus('Saving…', '');
        const saved = await invoke<DraftSummary>('save_draft', { input });
        options.onSaved(saved);
        options.onStatus('Saved', '');
      }
      return true;
    } catch (cause) {
      dirty = true;
      options.onStatus('Could not save', cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      inFlight = null;
    }
  }

  function flush(force = false): Promise<boolean> {
    window.clearTimeout(timer);
    // Every waiter observes the outcome of the whole save, including edits
    // made during IPC. Each write uses the ID and revision from its predecessor.
    if (inFlight) return inFlight;
    if (force) dirty = true;
    if (!dirty) return Promise.resolve(true);
    inFlight = Promise.resolve().then(saveEdits);
    return inFlight;
  }

  function changed() {
    dirty = true;
    options.onStatus('Unsaved changes', '');
    window.clearTimeout(timer);
    if (!inFlight) timer = window.setTimeout(() => void flush(), 500);
  }

  return { changed, flush, cancelTimer: () => window.clearTimeout(timer) };
}
