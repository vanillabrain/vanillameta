import { ShownImages, withImages } from '../shownImages';
import { boardDrawn, boardPage } from './boardPage';
import type { Board } from './boards';

/** A board in a frame that nobody sees, at full size and as it is saved. A font that failed stays failed in its frame. */
export async function openBoard(board: Board, images: ShownImages = {}) {
  const { width, height, html } = board;
  const frame = document.createElement('iframe');
  // Never allow-scripts, as in SlideFrame.
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed;left:-${width * 2}px;top:0;width:${width}px;height:${height}px;border:0`;
  const close = () => frame.remove();
  try {
    await new Promise(resolve => {
      frame.onload = resolve;
      frame.srcdoc = boardPage(board);
      document.body.append(frame);
    });
    const page = frame.contentDocument;
    page.body.innerHTML = withImages(html, images);
    return { page, failed: await boardDrawn(page), close };
  } catch (error) {
    close();
    throw error;
  }
}
