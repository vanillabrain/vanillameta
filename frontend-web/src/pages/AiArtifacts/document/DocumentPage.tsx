import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { redo, redoDepth, undo, undoDepth } from 'prosemirror-history';
import { Command, EditorState, Selection } from 'prosemirror-state';
import 'prosemirror-view/style/prosemirror.css';
import { EditorView } from 'prosemirror-view';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { LOOK } from '../documentLook';
import { pastedImages } from '../files/attachedImage';
import { imageAt, ShownImages } from '../shownImages';
import DocumentBar from './DocumentBar';
import { Opened, openDocument, readsBack, saveDocument } from './markdown';
import { DocNode, schema } from './schema';
import { firstState, nodeViews } from './writing';

export type PageHandle = { undo: () => void; redo: () => void; add: (files: File[]) => Promise<void> };
type Props = {
  /** What it opens with. Later changes come from the editor itself. */
  markdown: string;
  /** The pictures there are now. */
  images: () => ShownImages;
  onChange: (markdown: string) => void;
  /** A change that Markdown cannot hold was not made. */
  onRefused: () => void;
  /** Reads pictures, and gives back how each is named in the text. */
  onImages: (files: File[]) => Promise<{ url: string; alt: string }[]>;
  busy: boolean;
  onPickImage: () => void;
  /** Where its toolbar goes. */
  bar: Element | null;
  onSteps: (can: { undo: boolean; redo: boolean }) => void;
};

const canSave = (doc: DocNode) => {
  let all = true;
  doc.forEach(node => {
    all = all && readsBack(node);
  });
  return all;
};
const isBlank = ({ doc }: EditorState) =>
  doc.childCount === 1 && doc.child(0).type === schema.nodes.paragraph && !doc.child(0).content.size;

/** The document as it will be read, to write in. */
const DocumentPage = forwardRef<PageHandle, Props>(function DocumentPage(props, handle) {
  const { t } = useTranslation();
  const { markdown, busy, onPickImage, bar } = props;
  const latest = useRef(props);
  latest.current = props;
  const place = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>();
  const [opened] = useState<Opened>(() => openDocument(markdown));
  const [state, setState] = useState(() => firstState(opened.doc));

  const add = async (files: File[]) => {
    const { onImages } = latest.current;
    const found = await onImages(files);
    const here = view.current;
    if (!here || here.isDestroyed || !found.length) return;
    const { tr } = here.state;
    found.forEach(image => tr.replaceSelectionWith(schema.nodes.image.create(image), false));
    here.dispatch(tr.scrollIntoView());
    here.focus();
  };

  useEffect(() => {
    const editor: EditorView = new EditorView(place.current, {
      state,
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': t('aiArtifact.document.body'),
        class: cn(LOOK.page, 'min-h-[50dvh] pb-24 whitespace-pre-wrap outline-none'),
      },
      nodeViews: {
        ...nodeViews,
        image: node => {
          const url = imageAt(node.attrs.url, latest.current.images());
          const dom = document.createElement(url ? 'img' : 'span');
          dom.className = url ? `${LOOK.img} inline-block` : 'text-primary underline';
          if (url) {
            (dom as HTMLImageElement).src = url;
            (dom as HTMLImageElement).alt = node.attrs.alt ?? '';
          } else dom.textContent = node.attrs.alt || node.attrs.url;
          return { dom };
        },
      },
      handleDOMEvents: {
        paste: (_view, event) => {
          const pictures = event.clipboardData ? pastedImages(event.clipboardData) : [];
          if (!pictures.length) return false;
          event.preventDefault();
          void add(pictures);
          return true;
        },
        drop: (_view, event) => {
          const pictures = event.dataTransfer?.files.length ? pastedImages(event.dataTransfer) : [];
          if (!pictures.length) return false;
          event.preventDefault();
          const to = editor.posAtCoords({ left: event.clientX, top: event.clientY });
          if (to) {
            const { tr } = editor.state;
            editor.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(to.pos))));
          }
          void add(pictures);
          return true;
        },
      },
      dispatchTransaction: tr => {
        const next = editor.state.apply(tr);
        if (next.doc !== editor.state.doc && !canSave(next.doc)) {
          // What was typed is taken out of the page again.
          editor.updateState(editor.state);
          latest.current.onRefused();
          return;
        }
        const isChanged = next.doc !== editor.state.doc;
        editor.updateState(next);
        setState(next);
        if (!isChanged) return;
        latest.current.onChange(saveDocument(next.doc, opened));
        latest.current.onSteps({ undo: undoDepth(next) > 0, redo: redoDepth(next) > 0 });
      },
    });
    view.current = editor;
    editor.focus();
    latest.current.onSteps({ undo: false, redo: false });
    return () => editor.destroy();
  }, []);

  const run = (command: Command) => {
    const here = view.current;
    if (!here) return;
    command(here.state, here.dispatch, here);
    here.focus();
  };
  useImperativeHandle(handle, () => ({
    undo: () => run(undo),
    redo: () => run(redo),
    add,
  }));

  return (
    <>
      {bar && createPortal(<DocumentBar state={state} run={run} onImage={onPickImage} busy={busy} />, bar)}
      <div className="relative mx-auto w-full min-w-0 max-w-[1280px] p-3 sm:p-6">
        {isBlank(state) && (
          <p aria-hidden className="pointer-events-none absolute text-[15px] leading-7 text-muted-foreground">
            {t('aiArtifact.document.placeholder')}
          </p>
        )}
        <div ref={place} />
      </div>
    </>
  );
});
export default DocumentPage;
