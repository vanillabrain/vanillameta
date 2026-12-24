import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import { cn } from '@/lib/utils';

type Props = {
  /** A heading, or the title field while editing. */
  title?: React.ReactNode;
  children?: React.ReactNode;
  /** Shown under the bar and pinned with it, so a refused save is seen next to the button that was pressed. */
  notice?: React.ReactNode;
  /** Keeps the bar on one line and in sight on a phone too. */
  editing?: boolean;
};

/** The one bar above an artifact: the way back, what this is, and everything that can be done with it. */
export default function ArtifactToolbar({ title, children, notice, editing }: Props) {
  const { t } = useTranslation();
  const { listHref } = artifactListNavigation(useLocation());
  return (
    <div
      className={cn(
        'z-30 border-b border-border bg-background sm:sticky sm:top-16',
        editing && 'max-sm:sticky max-sm:top-[108px]',
      )}
    >
      <div className={cn('flex min-h-14 items-center gap-x-2 gap-y-1 px-3 py-2 sm:px-5', !editing && 'max-sm:flex-wrap')}>
        <Button asChild variant="ghost" size="icon">
          <Link to={listHref} aria-label={t('aiArtifact.back')} title={t('aiArtifact.back')}>
            <ArrowLeft />
          </Link>
        </Button>
        <div className={cn('min-w-0 flex-1', !editing && 'max-sm:basis-[calc(100%-3rem)]')}>{title}</div>
        <div className={cn('flex shrink-0 items-center gap-1.5', !editing && 'max-sm:w-full max-sm:justify-end')}>
          {children}
        </div>
      </div>
      {notice}
    </div>
  );
}
