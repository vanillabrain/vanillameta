import type { OneDriveFile } from '@/api/documentService';

/**
 * Reads what a person pasted. A sharing link gives null: opening one through Microsoft asks for write access,
 * and this connection only reads.
 */
export function oneDriveFile(pasted: string): OneDriveFile | null {
  if (!/^https?:\/\//i.test(pasted)) return { itemId: pasted };
  try {
    const url = new URL(pasted);
    const id = url.searchParams.get('resid') ?? url.searchParams.get('id') ?? '';
    if (url.hostname === 'onedrive.live.com') return id.includes('!') ? { itemId: id } : null;
    if (!url.hostname.endsWith('.sharepoint.com') || url.pathname.startsWith('/:')) return null;
    const path = id.startsWith('/') ? id : decodeURIComponent(url.pathname);
    return { fileUrl: 'https://' + url.host + path.split('/').map(encodeURIComponent).join('/') };
  } catch {
    return null;
  }
}
