import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { sourceReadersService, SourceReaders as Readers } from '@/api/sourceReadersService';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';

/** Who may read one of my data sources, and taking that right back. */
export default function SourceReaders({ sourceId, onChanged }: { sourceId: number; onChanged?: () => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<'changed' | 'failed' | null>(null);
  const readers = useQuery({
    queryKey: ['source-readers', personalLibrarySessionScope(), sourceId],
    queryFn: ({ signal }) => sourceReadersService.list(sourceId, signal),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const take = async ({ recipientId, version }: Readers['people'][number]) => {
    setBusy(true);
    setFailed(null);
    try {
      await sourceReadersService.take(sourceId, recipientId, version);
      onChanged?.();
    } catch (error) {
      setFailed(commentFailure(error).status === 409 ? 'changed' : 'failed');
    } finally {
      await readers.refetch();
      setBusy(false);
    }
  };
  const { people = [], groups = [] } = readers.data ?? {};
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {failed && (
        <p role="alert" className="text-destructive">
          {t(`sourceReaders.${failed}`)}
        </p>
      )}
      {readers.isError && (
        <p role="alert">
          {t('sourceReaders.loadFailed')}{' '}
          <Button size="sm" variant="outline" onClick={() => void readers.refetch()}>
            {t('sourceReaders.retry')}
          </Button>
        </p>
      )}
      {readers.data && !people.length && !groups.length && <p>{t('sourceReaders.none')}</p>}
      <ul aria-label={t('sourceReaders.title')} className="flex min-w-0 flex-col gap-3">
        {people.map(person => {
          const name = person.userId ?? t('sourceReaders.left', { id: person.recipientId });
          return (
            <li key={person.recipientId} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <span className="min-w-0 flex-1 break-words">{name}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                aria-label={`${name} ${t('sourceReaders.take')}`}
                onClick={() => void take(person)}
              >
                {t('sourceReaders.take')}
              </Button>
              {!person.active && <p className="w-full text-muted-foreground">{t('sourceReaders.inactive')}</p>}
              {person.more && <p className="w-full text-muted-foreground">{t('sourceReaders.more')}</p>}
            </li>
          );
        })}
        {groups.map(group => (
          <li key={`group-${group.groupId}`} className="flex min-w-0 flex-col gap-1">
            <span className="break-words">
              {t('sourceReaders.group', { name: group.name })}
              {group.members.length > 0 && ` · ${group.members.join(', ')}`}
            </span>
            <p className="text-muted-foreground">{t(group.active ? 'sourceReaders.groupHint' : 'sourceReaders.groupOff')}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
