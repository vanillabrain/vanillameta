import React from 'react';
import { ChevronDown, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Reads a list again. Quiet, at the right end of the list's header or control row. */
export function ReloadButton({
  label,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'children'> & { label: string }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      className={cn('shrink-0 text-muted-foreground max-sm:size-11', className)}
      {...props}
    >
      <RotateCw aria-hidden="true" />
    </Button>
  );
}

/** One settings screen: a large title, what it is for, and the cards below it. */
export function SettingsPage({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="flex w-full min-w-0 flex-col gap-8">
      <header className="flex min-w-0 flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="m-0 text-2xl leading-8 font-bold tracking-tight text-foreground">{title}</h1>
          {description && (
            <p className="m-0 max-w-[62ch] text-sm leading-6 break-keep text-muted-foreground">{description}</p>
          )}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

export function SettingsCard({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'min-w-0 rounded-2xl border border-border bg-card text-sm text-card-foreground shadow-[0_1px_2px_rgb(16_24_40/0.04)]',
        className,
      )}
      {...props}
    />
  );
}

/** A named group of cards. The name sits above the card, not in it. */
export function SettingsSection({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="m-0 text-base leading-6 font-semibold text-foreground">{title}</h2>
          {description && (
            <p className="m-0 max-w-[68ch] leading-5 break-keep text-muted-foreground text-[13px]">{description}</p>
          )}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A line of a card: what it is on the left, what can be done on the right. */
export function SettingsRow({
  icon,
  title,
  description,
  children,
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-4 border-b border-border px-5 py-4 last:border-b-0">
      {icon}
      <div className="min-w-0 flex-1">
        <p className="m-0 font-medium wrap-anywhere text-foreground">{title}</p>
        {description && <p className="m-0 mt-0.5 leading-5 break-keep text-muted-foreground text-[13px]">{description}</p>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

export function StatTile({ label, value, note }: { label: string; value: React.ReactNode; note?: React.ReactNode }) {
  return (
    <SettingsCard className="flex flex-col gap-1 p-5">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="m-0 text-xl leading-7 font-bold tracking-tight wrap-anywhere text-foreground">{value}</dd>
      {note && <dd className="m-0 text-xs text-muted-foreground">{note}</dd>}
    </SettingsCard>
  );
}

const PILL = {
  brand: 'bg-accent text-primary',
  good: 'bg-success/10 text-success-foreground',
  warn: 'bg-warning/10 text-warning-foreground',
  plain: 'bg-muted text-muted-foreground',
};
export function Pill({ tone = 'plain', className, ...props }: React.ComponentProps<'span'> & { tone?: keyof typeof PILL }) {
  return (
    <span
      className={cn(
        'inline-flex h-6 w-fit shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap',
        PILL[tone],
        className,
      )}
      {...props}
    />
  );
}

const TINTS = [
  'bg-[#eef2ff] text-[#4338ca]',
  'bg-[#ecfdf3] text-[#067647]',
  'bg-[#fff4ed] text-[#b93815]',
  'bg-[#eff8ff] text-[#175cd3]',
  'bg-[#fdf2fa] text-[#c11574]',
  'bg-[#f4f3ff] text-[#5925dc]',
];
/** The first letter on a tint that the name always gets. */
export function Monogram({ name, square, className }: { name: string; square?: boolean; className?: string }) {
  const sum = Array.from(name).reduce((total, letter) => total + letter.charCodeAt(0), 0);
  return (
    <span
      aria-hidden="true"
      data-letter={Array.from(name.trim())[0]?.toUpperCase() ?? '?'}
      className={cn(
        'grid size-10 shrink-0 place-items-center text-[15px] font-semibold select-none before:content-[attr(data-letter)]',
        square ? 'rounded-xl' : 'rounded-full',
        TINTS[sum % TINTS.length],
        className,
      )}
    />
  );
}

/** A task that is read only when somebody opens it. `label` names the button, such as "조직 이동 열기". */
export function SettingsDisclosure({
  name,
  title,
  description,
  label,
  icon,
  open,
  onToggle,
  children,
}: {
  name: string;
  title: string;
  description: string;
  label: string;
  icon: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <SettingsCard role="region" aria-label={name}>
      <div className="relative flex min-w-0 items-center gap-4 px-5 py-4">
        <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent text-primary">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-[15px] leading-6 font-semibold text-foreground">{title}</h2>
          <p className="m-0 leading-5 break-keep text-muted-foreground text-[13px]">{description}</p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          aria-expanded={open}
          onClick={onToggle}
          className="after:absolute after:inset-0 after:rounded-2xl"
        >
          <ChevronDown aria-hidden="true" className={cn('transition-transform', open && 'rotate-180')} />
        </Button>
      </div>
      {open && <div className="border-t border-border p-5">{children}</div>}
    </SettingsCard>
  );
}
