import React, { useEffect, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  BringToFront,
  Circle,
  Copy,
  ImagePlus,
  Italic,
  Minus,
  SendToBack,
  Shapes,
  Square,
  Table2,
  Trash2,
  Type,
  Underline,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';
import { DESIGN_FONTS } from '../design/rules';
import { canChange, fillOf, hexOf, textLook } from './edit';
import type { Stage } from './useStage';

const SIZES = { min: 8, max: 400 };

function Tool({ label, pressed, ...props }: { label: string; pressed?: boolean } & React.ComponentProps<typeof Button>) {
  return (
    <Button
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
}

/** Takes a size when it is finished: every digit on the way would be a size of its own. */
function SizeField({ value, label, onChange }: { value: number; label: string; onChange: (size: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const take = () => {
    const size = Math.min(SIZES.max, Math.max(SIZES.min, Math.round(Number(text))));
    if (!Number.isFinite(size) || !text.trim()) setText(String(value));
    else if (size !== value) onChange(size);
    else setText(String(size));
  };
  return (
    <Input
      type="number"
      aria-label={label}
      title={label}
      className="h-8 w-18"
      {...SIZES}
      value={text}
      onChange={event => setText(event.target.value)}
      onBlur={take}
      onKeyDown={event => event.key === 'Enter' && take()}
    />
  );
}

function ColorField({
  value,
  label,
  onChange,
  children,
}: React.PropsWithChildren<{ value: string; label: string; onChange: (color: string) => void }>) {
  return (
    <label
      title={label}
      className="relative flex size-8 shrink-0 cursor-pointer flex-col items-center justify-center rounded-lg text-sm font-semibold hover:bg-muted focus-within:ring-3 focus-within:ring-ring/50"
    >
      {children}
      <span className="h-1 w-4 rounded-full border border-border" style={{ background: value }} />
      <input
        type="color"
        aria-label={label}
        className="absolute inset-0 cursor-pointer opacity-0"
        value={value}
        onChange={event => onChange(event.target.value)}
      />
    </label>
  );
}

const PLAIN_FONT = 'Pretendard';
const FONTS = [{ family: PLAIN_FONT, name: PLAIN_FONT, weights: [400, 700] }, ...DESIGN_FONTS];
const fontOf = (family: string) => FONTS.find(font => font.family.toLowerCase() === family.toLowerCase());

/** The fonts that a design can have. One that it brought along is named too, and stays until another is picked. */
function FontField({ family, label, onChange }: { family: string; label: string; onChange: (value: string) => void }) {
  const known = fontOf(family);
  return (
    <NativeSelect
      size="sm"
      aria-label={label}
      title={label}
      className="w-32 shrink-0"
      value={known?.family ?? family}
      onChange={event => {
        const { value } = event.target;
        onChange(value === PLAIN_FONT ? 'Pretendard, sans-serif' : `"${value}", Pretendard, sans-serif`);
      }}
    >
      {!known && <NativeSelectOption value={family}>{family}</NativeSelectOption>}
      {FONTS.map(font => (
        <NativeSelectOption key={font.family} value={font.family}>
          {font.name}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

const Split = () => <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />;

/** What can be put on the slide, and what can be done with what is selected on it. */
export default function FormatBar({ stage, onImage, busy }: { stage: Stage; onImage: () => void; busy: boolean }) {
  const { t } = useTranslation();
  const { selected, typing, table, board, cell } = stage;
  const target = typing ?? cell ?? selected.find(item => item.isConnected);
  const look = target && textLook(target);
  const fill = target && !typing ? fillOf(target) : null;
  const say = (key: string) => t(`aiArtifact.slides.${key}`);
  return (
    <div
      role="toolbar"
      aria-label={say('tools')}
      className={cn(
        'flex min-h-11 flex-wrap items-center gap-0.5 border-b border-border bg-background px-3 py-1',
        // On a phone the rows would take the place of the board.
        board && 'max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:*:shrink-0',
      )}
    >
      <Tool label={say('addText')} onClick={() => stage.add('text', { words: say('newText') })}>
        <Type />
      </Tool>
      <Tool label={t('aiArtifact.edit.addImage')} disabled={busy} onClick={onImage}>
        <ImagePlus />
      </Tool>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label={say('addShape')} title={say('addShape')}>
            <Shapes />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          // The new shape is selected: the next key is meant for it.
          onCloseAutoFocus={event => {
            event.preventDefault();
            stage.focus();
          }}
        >
          <DropdownMenuItem onSelect={() => stage.add('rect')}>
            <Square />
            {say('rect')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => stage.add('ellipse')}>
            <Circle />
            {say('ellipse')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => stage.add('line')}>
            <Minus />
            {say('line')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Tool label={say('addTable')} onClick={() => stage.add('table', { words: say('cell') })}>
        <Table2 />
      </Tool>
      {look && (
        <>
          <Split />
          {board && (
            <FontField
              label={t('aiArtifact.design.edit.font')}
              family={look.family}
              onChange={family => stage.look('fontFamily', family)}
            />
          )}
          <SizeField label={say('fontSize')} value={look.size} onChange={size => stage.look('fontSize', `${size}px`)} />
          <Tool
            label={say('bold')}
            pressed={look.bold}
            disabled={board && fontOf(look.family)?.weights.length === 1}
            onClick={() => stage.look('fontWeight', look.bold ? '400' : '700')}
          >
            <Bold />
          </Tool>
          <Tool
            label={say('italic')}
            pressed={look.italic}
            onClick={() => stage.look('fontStyle', look.italic ? 'normal' : 'italic')}
          >
            <Italic />
          </Tool>
          <Tool
            label={say('underline')}
            pressed={look.underline}
            onClick={() => stage.look('textDecorationLine', look.underline ? 'none' : 'underline')}
          >
            <Underline />
          </Tool>
          <ColorField
            label={say('color')}
            value={hexOf(look.color) ?? '#000000'}
            onChange={color => stage.look('color', color)}
          >
            <span className="leading-none">{say('letter')}</span>
          </ColorField>
          {(
            [
              ['left', AlignLeft],
              ['center', AlignCenter],
              ['right', AlignRight],
            ] as const
          ).map(([align, Icon]) => (
            <Tool
              key={align}
              label={say(align)}
              pressed={look.align === align}
              onClick={() => stage.look('textAlign', align)}
            >
              <Icon />
            </Tool>
          ))}
        </>
      )}
      {table && (
        <>
          <Split />
          {(['addRow', 'addColumn', 'removeRow', 'removeColumn'] as const).map(change => (
            <Button
              key={change}
              type="button"
              variant="ghost"
              size="sm"
              disabled={!canChange(table, change)}
              onMouseDown={event => event.preventDefault()}
              onClick={() => stage.tableChange(change)}
            >
              {say(change)}
            </Button>
          ))}
        </>
      )}
      {selected.length > 0 && !typing && (
        <>
          <Split />
          {fill && (
            <ColorField label={say('fill')} value={fill} onChange={stage.fill}>
              <Square aria-hidden className="size-3.5" />
            </ColorField>
          )}
          <Tool label={say('front')} onClick={() => stage.layer('front')}>
            <BringToFront />
          </Tool>
          <Tool label={say('back')} onClick={() => stage.layer('back')}>
            <SendToBack />
          </Tool>
          <Tool label={say('duplicate')} onClick={stage.copyHere}>
            <Copy />
          </Tool>
          <Tool label={say('remove')} onClick={stage.remove}>
            <Trash2 />
          </Tool>
        </>
      )}
      {!selected.length && <p className="ml-2 text-xs text-muted-foreground max-sm:hidden">{say('hint')}</p>}
    </div>
  );
}
