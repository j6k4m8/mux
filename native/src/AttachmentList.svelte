<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { onDestroy } from 'svelte';
  import { decodeAttachmentBase64 } from './attachmentContent';
  import type { AttachmentContent, AttachmentSummary } from './types';

  export let attachments: AttachmentSummary[] = [];

  type Preview = { id: string; filename: string; url: string; text: string };
  let preview: Preview | null = null;
  let previewRequest: { id: string } | null = null;
  let downloadingIds: string[] = [];
  let error = '';

  function releasePreview() {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    preview = null;
  }

  function load(attachment: AttachmentSummary): Promise<AttachmentContent> {
    return invoke<AttachmentContent>('read_attachment', { attachmentId: attachment.id });
  }

  function blobUrl(bytes: Uint8Array<ArrayBuffer>, mediaType: string): string {
    return URL.createObjectURL(new Blob([bytes], { type: mediaType }));
  }

  async function showPreview(attachment: AttachmentSummary) {
    error = '';
    if (preview?.id === attachment.id) {
      previewRequest = null;
      releasePreview();
      return;
    }
    const request = { id: attachment.id };
    previewRequest = request;
    try {
      const content = await load(attachment);
      if (previewRequest !== request) return;
      const bytes = decodeAttachmentBase64(content.dataBase64, content.byteLength);
      const text = content.mediaType.startsWith('text/') ? new TextDecoder().decode(bytes) : '';
      const url = content.mediaType.startsWith('image/') ? blobUrl(bytes, content.mediaType) : '';
      releasePreview();
      preview = { id: attachment.id, filename: content.filename, url, text };
    } catch (cause) {
      if (previewRequest === request) error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (previewRequest === request) previewRequest = null;
    }
  }

  async function download(attachment: AttachmentSummary) {
    downloadingIds = [...downloadingIds, attachment.id];
    error = '';
    try {
      const content = await load(attachment);
      const bytes = decodeAttachmentBase64(content.dataBase64, content.byteLength);
      const url = blobUrl(bytes, content.mediaType);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = content.filename;
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      anchor.click();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      downloadingIds = downloadingIds.filter((id) => id !== attachment.id);
    }
  }

  function readableSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  }

  function reconcileAttachments(current: AttachmentSummary[]) {
    if (previewRequest && !current.some((attachment) => attachment.id === previewRequest?.id)) previewRequest = null;
    if (preview && !current.some((attachment) => attachment.id === preview?.id)) releasePreview();
  }
  $: reconcileAttachments(attachments);

  onDestroy(() => {
    previewRequest = null;
    releasePreview();
  });
</script>

{#if attachments.length}
  <section class="attachments" aria-label="Attachments">
    {#each attachments as attachment (attachment.id)}
      {@const loading = previewRequest?.id === attachment.id || downloadingIds.includes(attachment.id)}
      <div class="attachment-row">
        <span class="attachment-icon" aria-hidden="true">{attachment.mediaType.startsWith('image/') ? '▧' : '▤'}</span>
        <span class="attachment-name"><strong>{attachment.filename}</strong><small>{attachment.disposition === 'inline' ? 'Inline image' : attachment.mediaType} · {readableSize(attachment.byteLength)}</small></span>
        {#if attachment.mediaType.startsWith('image/') || attachment.mediaType.startsWith('text/')}
          <button type="button" disabled={loading} on:click={() => showPreview(attachment)}>{preview?.id === attachment.id ? 'Close' : previewRequest?.id === attachment.id ? 'Loading…' : 'Preview'}</button>
        {/if}
        <button type="button" disabled={loading} on:click={() => download(attachment)}>Download</button>
      </div>
      {#if preview?.id === attachment.id}
        <div class="attachment-preview">
          {#if preview.url}<img src={preview.url} alt={`Preview of ${preview.filename}`} />{/if}
          {#if preview.text}<pre>{preview.text}</pre>{/if}
        </div>
      {/if}
    {/each}
    {#if error}<small class="attachment-error" role="alert">{error}</small>{/if}
  </section>
{/if}
