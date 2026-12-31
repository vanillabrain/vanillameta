import { useEffect, useRef, useState } from 'react';

/** Everything that gives the app its look, once more in the page of the window. */
function dress(page: Document) {
  const { documentElement: root } = document;
  page.documentElement.lang = root.lang;
  page.documentElement.className = root.className;
  document.querySelectorAll('style, link[rel="stylesheet"]').forEach(item => page.head.append(page.importNode(item, true)));
}

/**
 * A second window that this page draws into. Both windows show one state, so nothing has to be sent between them.
 * It goes when this page goes: alone it could do nothing.
 */
export function usePresenterWindow(onKey: (event: KeyboardEvent) => void) {
  const [page, setPage] = useState<Document | null>(null);
  const own = useRef<Window | null>(null);
  const key = useRef(onKey);
  key.current = onKey;
  // One function, so that a window that keeps its listeners when it is drawn into again hears a key once.
  const hear = useRef((event: KeyboardEvent) => key.current(event)).current;

  const close = () => {
    own.current?.close();
    own.current = null;
    setPage(null);
  };

  useEffect(() => {
    const close = () => own.current?.close();
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      close();
    };
  }, []);

  const drawInto = (made: Window, title: string) => {
    dress(made.document);
    made.document.title = title;
    // Before the page gets it, which stops the ones it handles.
    made.addEventListener('keydown', hear, true);
    setPage(made.document);
  };

  useEffect(() => {
    if (!page) return undefined;
    // No event tells reliably that a window was closed. After a reload it is there, with an empty page.
    const timer = setInterval(() => {
      try {
        if (!own.current || own.current.closed) setPage(null);
        else if (own.current.document !== page) drawInto(own.current, page.title);
      } catch {
        // It shows another site now, which this page may not touch.
        own.current = null;
        setPage(null);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [page]);

  /** Only in a click, or the browser refuses it. False when it did. */
  const open = (title: string) => {
    if (own.current && !own.current.closed) {
      own.current.focus();
      return true;
    }
    const made = window.open('', '_blank', 'popup,width=1100,height=720');
    if (!made) return false;
    own.current = made;
    drawInto(made, title);
    return true;
  };

  return { page, open, close };
}
