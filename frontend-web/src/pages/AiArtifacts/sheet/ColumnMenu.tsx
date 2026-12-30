import React from 'react';
import { ArrowDown, ArrowDownAZ, ArrowUp, ArrowUpAZ, ChevronDown, ListFilter } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { Order } from './sheetChanges';

type Props = {
  name: string;
  column: number;
  /** Every text that the list shows in this column, once. */
  texts: string[];
  order: Order | null;
  onOrder: (order: Order | null) => void;
  hidden: ReadonlySet<string> | undefined;
  onHide: (hidden: ReadonlySet<string>) => void;
  /** Until the formulas are calculated, there is nothing to put in order. */
  waiting: boolean;
  right: boolean;
};

/** The name of a column, which opens what the person can do with it for themselves. */
export default function ColumnMenu({ name, column, texts, order, onOrder, hidden, onHide, waiting, right }: Props) {
  const { t } = useTranslation();
  const mine = order?.column === column ? order : null;
  const sort = (descending: boolean) => (
    <Button
      variant={mine?.descending === descending ? 'secondary' : 'ghost'}
      size="sm"
      className="justify-start"
      aria-pressed={mine?.descending === descending}
      onClick={() => onOrder(mine?.descending === descending ? null : { column, descending })}
    >
      {descending ? <ArrowUpAZ /> : <ArrowDownAZ />}
      {t(descending ? 'aiArtifact.sheet.sortDown' : 'aiArtifact.sheet.sortUp')}
    </Button>
  );
  const Sign = mine ? (mine.descending ? ArrowDown : ArrowUp) : ChevronDown;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={waiting}
          aria-label={t('aiArtifact.sheet.viewMenu', { name })}
          className={cn(
            'group/name flex w-full items-center gap-1 rounded-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            right && 'justify-end',
          )}
        >
          {name}
          {hidden?.size ? <ListFilter className="size-3.5 text-primary" aria-hidden /> : null}
          <Sign
            aria-hidden
            className={cn(
              'size-3.5 print:hidden',
              mine ? 'text-primary' : 'text-muted-foreground/60 group-hover/name:text-foreground',
            )}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent align={right ? 'end' : 'start'} className="flex w-60 flex-col gap-1 p-2 font-normal">
        <p className="px-2 pt-1 text-xs text-muted-foreground">{t('aiArtifact.sheet.onlyMe')}</p>
        {sort(false)}
        {sort(true)}
        <fieldset className="mt-1 flex min-w-0 flex-col gap-1 border-t border-border pt-2">
          <legend className="sr-only">{t('aiArtifact.sheet.filter')}</legend>
          <div className="flex items-center justify-between px-2 text-xs text-muted-foreground">
            {t('aiArtifact.sheet.filter')}
            <button
              type="button"
              className="text-primary hover:underline"
              onClick={() => onHide(new Set(hidden?.size ? [] : texts))}
            >
              {t(hidden?.size ? 'aiArtifact.sheet.checkAll' : 'aiArtifact.sheet.checkNone')}
            </button>
          </div>
          <div className="max-h-56 overflow-y-auto">
            {texts.map(text => (
              <label
                key={text}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent"
              >
                <Checkbox
                  checked={!hidden?.has(text)}
                  onCheckedChange={checked => {
                    const next = new Set(hidden);
                    if (checked === true) next.delete(text);
                    else next.add(text);
                    onHide(next);
                  }}
                />
                <span className="min-w-0 truncate">{text || t('aiArtifact.sheet.empty')}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </PopoverContent>
    </Popover>
  );
}
