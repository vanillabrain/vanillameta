import React from 'react';
import { Server } from 'lucide-react';
import { Monogram } from '@/components/settings/SettingsPage';
import { cn } from '@/lib/utils';

const LETTERS: Record<string, string> = { anthropic: 'C', openai: 'G' };

/** A letter of ours, not the provider's logo: those are theirs to license. */
export default function ProviderMark({ provider, className }: { provider: string; className?: string }) {
  const letter = LETTERS[provider];
  if (letter) return <Monogram name={letter} square className={className} />;
  return (
    <span
      aria-hidden="true"
      className={cn('grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground', className)}
    >
      <Server className="size-5" />
    </span>
  );
}
