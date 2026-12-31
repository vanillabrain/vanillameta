import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AiArtifactMissingData } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';

export type OwnData = Extract<AiArtifactMissingData, { mine?: true }>;

/** The data behind the numbers that one recipient has no right to read, and what the sharer can do about it. */
export default function MissingData({
  userId,
  missing,
  canShare,
  busy,
  onGive,
}: {
  userId: string;
  missing: AiArtifactMissingData[];
  canShare: boolean;
  busy: boolean;
  onGive: (own: OwnData[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const own = missing.filter((data): data is OwnData => data.mine);
  const names = own.map(data => t('aiArtifact.share.data.name', { name: data.name })).join(', ');
  return (
    <>
      {own.length > 0 && !canShare && (
        <p className="w-full text-sm text-muted-foreground">{t('aiArtifact.share.data.notAllowed', { names })}</p>
      )}
      {own.length > 0 && canShare && !asking && (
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
      {own.length > 0 && canShare && asking && (
        <div role="group" className="flex w-full flex-col gap-2 rounded-lg border border-border p-3 text-sm">
          <p className="break-words">{t('aiArtifact.share.data.ask', { user: userId, names })}</p>
          <p className="text-muted-foreground">{t('aiArtifact.share.data.undo')}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              autoFocus
              disabled={busy}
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
