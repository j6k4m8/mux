import { mockIPC } from '@tauri-apps/api/mocks';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import Composer from './Composer.svelte';
import InlineReply from './InlineReply.svelte';
import type { AccountSummary, DraftSummary, SaveDraftInput, ThreadSummary } from './types';

const draft: DraftSummary = {
  id: 'draft-1', accountId: 'work', accountName: 'Work', accountEmail: 'writer@example.test',
  accountColor: '#876543', recipients: 'reader@example.test', ccRecipients: '', bccRecipients: '',
  subject: 'Notes', body: 'First version', bodyHtml: '<p>First version</p>', replyToThreadId: null,
  updatedAt: 1, revision: 3, locked: false
};

const thread: ThreadSummary = {
  id: 1, accountId: draft.accountId, subject: 'Notes', participants: draft.recipients, snippet: '',
  latestAt: 1, messageCount: 1, inInbox: true, unread: false, starred: false, hasFromMe: false, category: ''
};

const accounts: AccountSummary[] = [{
  id: draft.accountId, name: draft.accountName, email: draft.accountEmail, color: draft.accountColor,
  signature: '', total: 1, unread: 0, refreshSeconds: 60
}];

function mockDraftCommands(firstSave?: Promise<void>) {
  const saves: SaveDraftInput[] = [];
  const queued: unknown[] = [];
  mockIPC(async (command, args) => {
    if (command === 'save_draft') {
      const { input } = args as { input: SaveDraftInput };
      saves.push(input);
      if (saves.length === 1) await firstSave;
      return { ...draft, ...input, id: draft.id, revision: (input.expectedRevision ?? 0) + 1 };
    }
    if (command === 'queue_send') {
      queued.push(args);
      return { id: 'op-1', kind: 'send', field: 'send', state: 'pending', threadId: null, notBefore: 5000 };
    }
    throw new Error(`Unexpected IPC command: ${command}`);
  });
  return { saves, queued };
}

async function editBody(value: string) {
  const editor = screen.getByRole('textbox', { name: 'Message body' });
  editor.textContent = value;
  await fireEvent.input(editor);
  return editor;
}

describe('draft saves in the composer and quick reply', () => {
  test('persists clearing the last field of an existing draft on close', async () => {
    const { saves } = mockDraftCommands();
    render(Composer, { accounts, draft: { ...draft, recipients: '', body: '', bodyHtml: '' } });
    await fireEvent.input(screen.getByRole('textbox', { name: 'Subject' }), { target: { value: '' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save & close' }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({ id: draft.id, expectedRevision: draft.revision, subject: '', body: '', recipients: '' });
  });

  test('clearing a new message before its first save leaves no draft', async () => {
    const { saves } = mockDraftCommands();
    render(Composer, { accounts });
    await editBody('Temporary text');
    await editBody('');
    await fireEvent.click(screen.getByRole('button', { name: 'Save & close' }));
    expect(saves).toEqual([]);
  });

  test('clearing a message during its first autosave persists the edit before Send returns', async () => {
    let completeSave!: () => void;
    const { saves, queued } = mockDraftCommands(new Promise<void>((resolve) => { completeSave = resolve; }));
    render(Composer, { accounts });
    await editBody('Temporary text');
    await waitFor(() => expect(saves).toHaveLength(1));
    await editBody('');
    await fireEvent.click(screen.getByRole('button', { name: /Send/u }));
    completeSave();
    await screen.findByText('Add a recipient and message before sending.');
    expect(saves).toHaveLength(2);
    expect(saves[0]).toMatchObject({ id: null, expectedRevision: null, body: 'Temporary text' });
    expect(saves[1]).toMatchObject({ id: draft.id, expectedRevision: 1, body: '' });
    expect(queued).toEqual([]);
  });

  test('the editor send shortcut saves the latest body and queues that draft once', async () => {
    const { saves, queued } = mockDraftCommands();
    render(Composer, { accounts, draft });
    const editor = await editBody('Final version');
    await fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(queued).toEqual([{ draftId: draft.id, undoWindowMs: 5000 }]));
    expect(saves.map((input) => input.body)).toEqual(['Final version']);
  });

  test.each([
    ['To', 'recipients', 'button'],
    ['Cc', 'ccRecipients', 'body shortcut'],
    ['Bcc', 'bccRecipients', 'recipient shortcut']
  ])('Send includes the pending %s address only after it is corrected', async (label, header, action) => {
    const user = userEvent.setup();
    const { saves, queued } = mockDraftCommands();
    render(Composer, { accounts, draft });
    if (label !== 'To') await user.click(screen.getByRole('button', { name: 'Add Cc or Bcc' }));
    const field = screen.getByRole('textbox', { name: `Add ${label} recipient` });
    await user.type(field, 'unfinished');
    if (action === 'button') await user.click(screen.getByRole('button', { name: /Send/u }));
    else {
      if (action === 'body shortcut') await user.click(screen.getByRole('textbox', { name: 'Message body' }));
      await user.keyboard('{Control>}{Enter}{/Control}');
    }
    expect(screen.getByRole('alert').textContent).toBe('Enter one complete email address.');
    expect(document.activeElement).toBe(field);
    expect(queued).toEqual([]);

    await user.type(field, '@example.test');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(queued).toHaveLength(1));
    const expected = label === 'To' ? `${draft.recipients}, unfinished@example.test` : 'unfinished@example.test';
    expect(saves.at(-1)).toMatchObject({ [header]: expected });
  });

  test('Save & close keeps an unfinished address focused and Escape saves the corrected address', async () => {
    const user = userEvent.setup();
    const { saves } = mockDraftCommands();
    const close = vi.fn();
    render(Composer, { props: { accounts }, events: { close } });
    const field = screen.getByRole('textbox', { name: 'Add To recipient' });
    await user.type(field, 'incomplete');
    await user.click(screen.getByRole('button', { name: 'Save & close' }));
    expect(document.activeElement).toBe(field);
    expect(close).not.toHaveBeenCalled();
    await user.type(field, '@example.test{Escape}');
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(saves.at(-1)).toMatchObject({ id: null, recipients: 'incomplete@example.test' });
  });

  test.each(['composer', 'quick reply'])('%s recovers when Send overlaps a failing autosave', async (surface) => {
    let rejectSave!: (error: Error) => void;
    const firstSave = new Promise<void>((_, reject) => { rejectSave = reject; });
    const { saves, queued } = mockDraftCommands(firstSave);
    if (surface === 'composer') render(Composer, { accounts, draft });
    else render(InlineReply, { accounts, thread, draft: { ...draft, replyToThreadId: thread.id } });

    const editor = await editBody('Keep these edits');
    await waitFor(() => expect(saves).toHaveLength(1));
    const send = screen.getByRole('button', { name: /Send/u }) as HTMLButtonElement;
    await fireEvent.click(send);
    rejectSave(new Error('Local save unavailable'));
    await screen.findByText('Local save unavailable');
    expect(send.disabled).toBe(false);
    expect(editor.textContent).toBe('Keep these edits');
    expect(queued).toEqual([]);

    await fireEvent.click(send);
    await waitFor(() => expect(queued).toHaveLength(1));
    expect(saves.at(-1)).toMatchObject({ id: draft.id, expectedRevision: draft.revision, body: 'Keep these edits' });
  });
});
