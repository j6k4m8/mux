import { mockIPC } from '@tauri-apps/api/mocks';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, expect, test, vi } from 'vitest';
import AttachmentList from './AttachmentList.svelte';
import type { AttachmentContent, AttachmentSummary } from './types';

function attachment(id: string): AttachmentSummary {
  return { id, messageId: 1, filename: id, mediaType: 'image/png', byteLength: 1, disposition: 'attachment', contentId: '' };
}

function holdReads() {
  const pending = new Map<string, (content: AttachmentContent) => void>();
  mockIPC((command, payload) => {
    if (command !== 'read_attachment') throw new Error(`unexpected command ${command}`);
    const { attachmentId } = payload as { attachmentId: string };
    return new Promise<AttachmentContent>((resolve) => pending.set(attachmentId, resolve));
  });
  const create = vi.fn(() => 'blob:fixture');
  const revoke = vi.fn();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create;
    static revokeObjectURL = revoke;
  });
  return {
    create, revoke,
    async finish(file: AttachmentSummary) {
      const resolve = pending.get(file.id);
      if (!resolve) throw new Error(`Missing attachment read for ${file.id}`);
      resolve({ filename: file.filename, mediaType: file.mediaType, byteLength: 1, dataBase64: 'AA==' });
      await new Promise<void>((done) => setTimeout(done, 0));
    }
  };
}

afterEach(() => vi.unstubAllGlobals());

test('out-of-order attachment reads leave the last preview selected', async () => {
  const reads = holdReads();
  const first = attachment('first.png');
  const second = attachment('second.png');
  const view = render(AttachmentList, { attachments: [first, second] });
  const [firstButton, secondButton] = screen.getAllByRole('button', { name: 'Preview' });
  await fireEvent.click(firstButton);
  await fireEvent.click(secondButton);
  await reads.finish(second);
  await reads.finish(first);
  expect(screen.getByRole('img').getAttribute('alt')).toBe('Preview of second.png');
  expect(reads.create).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(reads.revoke).toHaveBeenCalledOnce();
});

test('an attachment read finishing after leaving the message allocates no preview', async () => {
  const reads = holdReads();
  const file = attachment('image.png');
  const view = render(AttachmentList, { attachments: [file] });
  await fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  view.unmount();
  await reads.finish(file);
  expect(reads.create).not.toHaveBeenCalled();
});

test('a message refresh releases its removed attachment preview', async () => {
  const reads = holdReads();
  const file = attachment('image.png');
  const view = render(AttachmentList, { attachments: [file] });
  await fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  await reads.finish(file);
  expect(screen.getByRole('img')).toBeTruthy();
  await view.rerender({ attachments: [] });
  expect(reads.revoke).toHaveBeenCalledOnce();
  await view.rerender({ attachments: [file] });
  expect(screen.queryByRole('img')).toBeNull();
});

test('concurrent downloads each finish under the attachment the user selected', async () => {
  const reads = holdReads();
  const filenames: string[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    filenames.push(this.download);
  });
  try {
    const first = attachment('first.png');
    const second = attachment('second.png');
    render(AttachmentList, { attachments: [first, second] });
    const [firstButton, secondButton] = screen.getAllByRole<HTMLButtonElement>('button', { name: 'Download' });
    await fireEvent.click(firstButton);
    await fireEvent.click(secondButton);
    await reads.finish(second);
    expect(firstButton.disabled).toBe(true);
    expect(secondButton.disabled).toBe(false);
    await reads.finish(first);
    expect(filenames).toEqual(['second.png', 'first.png']);
    await waitFor(() => expect(reads.revoke).toHaveBeenCalledTimes(2));
  } finally {
    click.mockRestore();
  }
});
