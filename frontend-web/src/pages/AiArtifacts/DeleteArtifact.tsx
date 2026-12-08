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

export default function DeleteArtifact({
  id,
  revision,
  onDeleted,
}: {
  id: string;
  revision: number;
  onDeleted: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const remove = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await aiArtifactService.remove(id, revision);
      onDeleted();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-start gap-2">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button type="button" variant="outline" disabled={busy}>
            {t('aiArtifact.delete.action')}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('aiArtifact.delete.title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('aiArtifact.delete.description')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('aiArtifact.delete.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()}>{t('aiArtifact.delete.confirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {failed && (
        <p role="alert" className="text-destructive">
          {t('aiArtifact.delete.failed')}
        </p>
      )}
    </div>
  );
}
