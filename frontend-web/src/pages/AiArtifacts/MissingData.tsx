import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AiArtifactMissingData, AiArtifactOwnData } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

/** The data behind the numbers that one recipient has no right to read, and what the sharer can do about it. */
export default function MissingData({
  userId,
  missing,
  choices,
  canShare,
  busy,
  onGive,
}: {
  userId: string;
  missing: AiArtifactMissingData[];
  /** Data of the sharer to pick one of, where nobody can tell which data is behind the numbers. */
  choices: AiArtifactOwnData[];
  canShare: boolean;
  busy: boolean;
  onGive: (own: AiArtifactOwnData[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [picked, setPicked] = useState('');
  const known = missing.filter((data): data is AiArtifactOwnData => data.mine);
  const own = choices.length ? choices.filter(data => String(data.sourceId) === picked) : known;
  const names = own.map(data => t('aiArtifact.share.data.name', { name: data.name })).join(', ');
  return (
    <>
      {known.length > 0 && !canShare && (
        <p className="w-full text-sm text-muted-foreground">{t('aiArtifact.share.data.notAllowed', { names })}</p>
      )}
      {known.length + choices.length > 0 && canShare && !asking && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          aria-label={`${userId} ${t('aiArtifact.share.data.give')}`}
          onClick={() => setAsking(true)}
        >
          {t('aiArtifact.share.data.give')}
        </Button>
      )}
      {known.length + choices.length > 0 && canShare && asking && (
        <div role="group" className="flex w-full flex-col gap-2 rounded-lg border border-border p-3 text-sm">
          {choices.length > 0 && (
            <>
              <p>{t('aiArtifact.share.data.choose')}</p>
              <NativeSelect
                autoFocus
                aria-label={t('aiArtifact.share.data.mine')}
                value={own.length ? picked : ''}
                disabled={busy}
                onChange={event => setPicked(event.target.value)}
              >
                <NativeSelectOption value="">{t('aiArtifact.share.data.pick')}</NativeSelectOption>
                {choices.map(({ sourceId, name }) => (
                  <NativeSelectOption key={sourceId} value={sourceId}>
                    {name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </>
          )}
          {own.length > 0 && (
            <>
              <p className="break-words">{t('aiArtifact.share.data.ask', { user: userId, names })}</p>
              <p className="text-muted-foreground">{t('aiArtifact.share.data.undo')}</p>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              autoFocus={!choices.length}
              disabled={busy || !own.length}
              onClick={() => void onGive(own).then(() => setAsking(false))}
            >
              {t('aiArtifact.share.data.confirm')}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setAsking(false)}>
              {t('aiArtifact.share.data.cancel')}
            </Button>
          </div>
        </div>
      )}
      {missing.map(
        data =>
          data.mine === false && (
            <p key={data.sourceId} className="w-full text-sm break-words text-muted-foreground">
              {t('aiArtifact.share.data.others', { name: data.name, owner: data.ownerName, user: userId })}
            </p>
          ),
      )}
    </>
  );
}
