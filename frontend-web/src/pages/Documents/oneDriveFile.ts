import type { OneDriveFile } from '@/api/documentService';

/**
 * Reads what a person pasted. A sharing link gives null: opening one through Microsoft asks for write access,
 * and this connection only reads.
 */
export function oneDriveFile(pasted: string): OneDriveFile | null {
  if (!pasted.includes('/')) return { itemId: pasted };
  try {
    const url = new URL(/^https?:/i.test(pasted) ? pasted : 'https://' + pasted);
    const id = url.searchParams.get('resid') ?? url.searchParams.get('id') ?? '';
    if (url.hostname === 'onedrive.live.com') return id.includes('!') ? { itemId: id } : null;
    if (!url.hostname.endsWith('.sharepoint.com')) return null;
    // A file is at /personal/<account>/<library>/<name> or deeper. The viewer and sharing links are not files.
    const path = id.startsWith('/') ? id : decodeURIComponent(url.pathname);
    if (path.startsWith('/:') || path.includes('/_layouts/') || path.split('/').filter(Boolean).length < 4) return null;
    return { fileUrl: 'https://' + url.host + path.split('/').map(encodeURIComponent).join('/') };
  } catch {
    return null;
  }
}
