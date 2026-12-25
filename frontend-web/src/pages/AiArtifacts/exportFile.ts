/** Without the characters XML cannot hold at all: one of them makes Office call the whole file damaged. */
export const xmlText = (text: string) =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, letter => (letter.length === 2 ? letter : '\ufffd'));

export const xmlEscape = (text: string) =>
  xmlText(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** The title as a file name Windows and macOS both accept. */
export const exportFileName = (title: string, extension: string) =>
  `${
    title
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
      .slice(0, 100)
      .trim() || 'artifact'
  }.${extension}`;

export function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
