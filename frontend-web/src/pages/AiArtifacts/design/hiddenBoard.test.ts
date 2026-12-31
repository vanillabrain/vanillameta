import { fireEvent } from '@testing-library/react';
import { expect, it } from 'vitest';
import { openBoard } from './hiddenBoard';

const PICTURE = '0123456789abcdef';
const board = {
  id: 'b1',
  name: 'A안',
  width: 390,
  height: 844,
  html: `<section id="b1"><h1>하나</h1><img src="vm-image:${PICTURE}"></section>`,
};

it('draws a board at its own size in a frame that runs nothing, and leaves nothing behind', async () => {
  const opening = openBoard(board, { [PICTURE]: 'data:image/png;base64,AAAA' });
  const frame = document.querySelector('iframe');
  // jsdom does not load the page of a frame, so it is written into it, as a browser would.
  frame.contentDocument.write(frame.srcdoc);
  frame.contentDocument.close();
  fireEvent.load(frame);
  const { page, failed, close } = await opening;
  expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
  expect([frame.style.width, frame.style.height]).toEqual(['390px', '844px']);
  expect(page.querySelector('h1').textContent).toBe('하나');
  expect(page.querySelector('img').getAttribute('src')).toBe('data:image/png;base64,AAAA');
  expect(failed).toEqual([]);
  close();
  expect(document.querySelector('iframe')).toBeNull();
});
