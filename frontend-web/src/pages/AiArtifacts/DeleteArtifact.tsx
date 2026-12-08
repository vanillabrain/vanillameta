import React, { useEffect, useRef, useState } from 'react';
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
  onDeleted: (stillHere: boolean) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<'failed' | 'unconfirmed' | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const remove = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await aiArtifactService.remove(id, revision);
      onDeleted(mounted.current);
    } catch (error) {
      // Without an answer from the server the artifact may already be gone.
      setFailure((error as { response?: unknown }).response ? 'failed' : 'unconfirmed');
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
      {failure && (
        <p role="alert" className="text-destructive">
          {t(`aiArtifact.delete.${failure}`)}
        </p>
      )}
    </div>
  );
}
