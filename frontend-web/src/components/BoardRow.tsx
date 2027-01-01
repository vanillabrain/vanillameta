import React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { LucideIcon, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export type BoardDisplay = 'list' | 'grid';

export type BoardAction = {
  label: string;
  icon: LucideIcon;
  onSelect?: () => void;
  to?: string;
  state?: unknown;
  disabled?: boolean;
  destructive?: boolean;
};

const DAY = 86_400_000;

/** "오늘 오전 9:15", "어제", "1월 2일", and the year as well once the day alone could be mistaken for a later one. */
export function friendlyDate(
  value: string | undefined,
  t: (key: string, values?: Record<string, string>) => string,
  language = 'ko',
  now = new Date(),
): string {
  const date = new Date(value || NaN);
  if (Number.isNaN(date.getTime())) return '';
  const dayOf = (moment: Date) => new Date(moment.getFullYear(), moment.getMonth(), moment.getDate()).getTime();
  const days = Math.round((dayOf(now) - dayOf(date)) / DAY);
  if (days === 0)
    return t('artifact.today', { time: date.toLocaleTimeString(language, { hour: 'numeric', minute: '2-digit' }) });
  if (days === 1) return t('artifact.yesterday');
  return date.toLocaleDateString(language, {
    year: Math.abs(days) < 300 ? undefined : 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

export const boardListClassName = (display: BoardDisplay) =>
  display === 'grid'
    ? 'm-0 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3'
    : 'm-0 list-none divide-y divide-border rounded-xl border border-border bg-card p-0';

function ActionMenu({ title, actions }: { title: string; actions: BoardAction[] }) {
  const { t } = useTranslation();
  return (
    // Not modal: an action may open a dialog, and a modal menu would leave the page locked behind it.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative z-10 -mr-2 text-muted-foreground max-sm:size-11"
          aria-label={`${title} · ${t('artifact.more')}`}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        {actions.map(({ label, icon: Icon, onSelect, to, state, disabled, destructive }) => {
          const body = (
            <>
              <Icon aria-hidden="true" />
              {label}
            </>
          );
          return (
            <DropdownMenuItem
              key={label}
              asChild={!!to}
              disabled={disabled}
              variant={destructive ? 'destructive' : 'default'}
              className="min-h-9 gap-2.5 px-2.5"
              onSelect={onSelect}
            >
              {to ? (
                <Link to={to} state={state}>
                  {body}
                </Link>
              ) : (
                body
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One thing in a list. Every kind looks the same: a tile, its name, one quiet line and a menu. */
export default function BoardRow({
  display = 'list',
  title,
  to,
  state,
  tile,
  tileClassName,
  meta,
  updatedAt,
  badge,
  actions = [],
}: {
  display?: BoardDisplay;
  title: string;
  to: string;
  state?: unknown;
  tile: React.ReactNode;
  tileClassName?: string;
  meta: string[];
  updatedAt?: string;
  badge?: React.ReactNode;
  actions?: BoardAction[];
}) {
  const { t, i18n } = useTranslation();
  const grid = display === 'grid';
  const date = friendlyDate(updatedAt, t, i18n?.language);
  const words = meta.filter(Boolean).join(' · ');
  return (
    <li
      className={cn(
        'relative min-w-0 has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50',
        grid
          ? 'flex flex-col overflow-hidden rounded-xl border border-border bg-card transition-colors hover:border-primary/40'
          : 'flex items-center gap-3 px-4 py-3 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/60 sm:gap-4 sm:px-5',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'grid shrink-0 place-items-center',
          grid ? 'h-28 w-full [&_svg]:size-8' : 'size-10 rounded-lg [&_svg]:size-5',
          tileClassName ?? 'bg-muted text-muted-foreground',
        )}
      >
        {tile}
      </span>
      <div className={cn('flex min-w-0 items-center gap-3', grid ? 'w-full p-4' : 'flex-1')}>
        <div className="min-w-0 flex-1">
          <Link
            to={to}
            state={state}
            title={title}
            className="block truncate text-sm leading-6 font-medium text-foreground no-underline outline-none after:absolute after:inset-0"
          >
            {title}
          </Link>
          <p className="m-0 truncate text-[13px] leading-5 text-muted-foreground">
            {words}
            {words && date && ' · '}
            {date && (
              <time dateTime={updatedAt} title={new Date(updatedAt ?? '').toLocaleString(i18n?.language)}>
                {date}
              </time>
            )}
          </p>
        </div>
        {badge}
        {actions.length > 0 && <ActionMenu title={title} actions={actions} />}
      </div>
    </li>
  );
}
