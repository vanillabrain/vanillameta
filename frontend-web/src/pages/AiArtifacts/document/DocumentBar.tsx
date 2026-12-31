import React, { useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Code,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Strikethrough,
  Table2,
  Trash2,
} from 'lucide-react';
import type { Command, EditorState } from 'prosemirror-state';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { addColumn, addRow, alignColumn, insertTable, removeColumn, removeRow, removeTable, tableAt } from './tables';
import {
  addressOf,
  blockAt,
  BlockKind,
  insertRule,
  isMarked,
  isQuoted,
  linkAt,
  listAt,
  mark,
  setBlock,
  setLink,
  toggleList,
  toggleQuote,
} from './writing';

type ToolProps = { label: string; pressed?: boolean } & React.ComponentPropsWithoutRef<typeof Button>;
/** It passes the ref on: the box for an address opens beside its button. */
const Tool = React.forwardRef<HTMLButtonElement, ToolProps>(function Tool({ label, pressed, ...props }, ref) {
  return (
    <Button
      ref={ref}
      type="button"
      variant={pressed ? 'secondary' : 'ghost'}
      size="icon"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      // A press would take the caret and the marked words away before the click.
      onMouseDown={event => event.preventDefault()}
      {...props}
    />
  );
});
const Split = () => <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />;

const LEVELS = [1, 2, 3, 4, 5, 6] as const;

type Props = {
  state: EditorState;
  /** Does it, and gives the caret back to the text. */
  run: (command: Command) => void;
  onImage: () => void;
  busy: boolean;
};

function LinkTool({ state, run }: Pick<Props, 'state' | 'run'>) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [wrong, setWrong] = useState(false);
  const isLink = isMarked(state, 'link');
  const label = t('aiArtifact.document.link');
  const finish = (address: string | null) => {
    setOpen(false);
    run(setLink(address));
  };
  return (
    <Popover
      open={open}
      onOpenChange={next => {
        setOpen(next);
        setWrong(false);
        if (next) setText(linkAt(state).url);
      }}
    >
      <PopoverTrigger asChild>
        <Tool label={label} pressed={isLink} disabled={!setLink('https://a')(state)}>
          <Link2 />
        </Tool>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
        <form
          className="flex flex-col gap-2"
          onSubmit={event => {
            event.preventDefault();
            const address = addressOf(text);
            if (address) finish(address);
            else setWrong(true);
          }}
        >
          <Input
            aria-label={t('aiArtifact.document.address')}
            aria-invalid={wrong}
            placeholder="https://"
            value={text}
            onChange={event => setText(event.target.value)}
          />
          {wrong && (
            <p role="alert" className="text-sm text-destructive">
              {t('aiArtifact.document.addressWrong')}
            </p>
          )}
          <div className="flex justify-end gap-2">
            {isLink && (
              <Button type="button" size="sm" variant="outline" onClick={() => finish(null)}>
                {t('aiArtifact.document.unlink')}
              </Button>
            )}
            <Button type="submit" size="sm">
              {t('aiArtifact.document.setLink')}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** What can be done where the caret is. */
export default function DocumentBar({ state, run, onImage, busy }: Props) {
  const { t } = useTranslation();
  const say = (key: string, values?: Record<string, unknown>) => t(`aiArtifact.document.${key}`, values);
  const block = blockAt(state);
  const list = listAt(state);
  const inTable = tableAt(state);
  const align = inTable?.node.child(inTable.row).child(inTable.column).attrs.align;
  const tool = (label: string, icon: React.ReactNode, command: Command, pressed?: boolean) => (
    <Tool label={label} pressed={pressed} disabled={!command(state)} onClick={() => run(command)}>
      {icon}
    </Tool>
  );
  return (
    <div
      role="toolbar"
      aria-label={t('aiArtifact.slides.tools')}
      className="flex min-h-11 flex-wrap items-center gap-0.5 border-t border-border bg-background px-3 py-1"
    >
      <NativeSelect
        aria-label={say('block')}
        className="h-8 w-auto"
        value={block ?? ''}
        onChange={event => {
          const { value } = event.target;
          run(setBlock((Number(value) || value) as BlockKind));
        }}
      >
        {block === null && <option value="">{inTable ? t('aiArtifact.document.inTable') : '–'}</option>}
        {(['paragraph', ...LEVELS, 'code'] as BlockKind[]).map(kind => (
          <option key={kind} value={kind} disabled={kind !== block && !setBlock(kind)(state)}>
            {typeof kind === 'number' ? say('heading', { level: kind }) : say(kind)}
          </option>
        ))}
      </NativeSelect>
      <Split />
      {tool(t('aiArtifact.slides.bold'), <Bold />, mark('strong'), isMarked(state, 'strong'))}
      {tool(t('aiArtifact.slides.italic'), <Italic />, mark('emphasis'), isMarked(state, 'emphasis'))}
      {tool(say('strike'), <Strikethrough />, mark('delete'), isMarked(state, 'delete'))}
      {tool(say('inlineCode'), <Code />, mark('inlineCode'), isMarked(state, 'inlineCode'))}
      <LinkTool state={state} run={run} />
      <Split />
      {tool(say('bullet'), <List />, toggleList('bullet'), list === 'bullet')}
      {tool(say('ordered'), <ListOrdered />, toggleList('ordered'), list === 'ordered')}
      {tool(say('task'), <ListChecks />, toggleList('task'), list === 'task')}
      {tool(say('quote'), <Quote />, toggleQuote, isQuoted(state))}
      <Split />
      <Tool label={t('aiArtifact.edit.addImage')} disabled={busy} onClick={onImage}>
        <ImagePlus />
      </Tool>
      {tool(t('aiArtifact.slides.addTable'), <Table2 />, insertTable)}
      {tool(say('rule'), <Minus />, insertRule)}
      {inTable && (
        <div role="group" aria-label={say('table')} className="flex flex-wrap items-center gap-0.5">
          <Split />
          {(
            [
              ['addRow', addRow],
              ['addColumn', addColumn],
              ['removeRow', removeRow],
              ['removeColumn', removeColumn],
            ] as const
          ).map(([name, command]) => (
            <Button
              key={name}
              type="button"
              variant="ghost"
              size="sm"
              disabled={!command(state)}
              onMouseDown={event => event.preventDefault()}
              onClick={() => run(command)}
            >
              {t(`aiArtifact.slides.${name}`)}
            </Button>
          ))}
          {tool(t('aiArtifact.slides.left'), <AlignLeft />, alignColumn('left'), align === 'left')}
          {tool(t('aiArtifact.slides.center'), <AlignCenter />, alignColumn('center'), align === 'center')}
          {tool(t('aiArtifact.slides.right'), <AlignRight />, alignColumn('right'), align === 'right')}
          {tool(say('removeTable'), <Trash2 />, removeTable)}
        </div>
      )}
    </div>
  );
}
