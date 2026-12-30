import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { aiArtifactService } from '@/api/aiArtifactService';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

/** For the owner: takes away what everyone saved in the artifact. */
export default function ClearEntries({ id, onCleared }: { id: string; onCleared: () => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const clear = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await aiArtifactService.clearEntries(id);
      onCleared();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button type="button" variant="outline" size="sm" disabled={busy}>
            {t('aiArtifact.entries.clear')}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('aiArtifact.entries.clearTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('aiArtifact.entries.clearDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('aiArtifact.delete.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void clear()}>{t('aiArtifact.entries.clearConfirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {t('aiArtifact.entries.clearFailed')}
        </p>
      )}
    </>
  );
}
