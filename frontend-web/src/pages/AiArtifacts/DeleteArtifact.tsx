import React, { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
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
  disabled,
}: {
  id: string;
  revision: number;
  onDeleted: (stillHere: boolean) => void;
  /** While an AI request is changing the artifact. */
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<'failed' | 'unconfirmed' | null>(null);
  const mounted = useRef(true);
  const button = useRef<HTMLButtonElement>(null);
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
    <div className="relative">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            ref={button}
            type="button"
            variant="ghost"
            size="icon"
            disabled={busy || disabled}
            aria-label={t('aiArtifact.delete.action')}
            title={t('aiArtifact.delete.action')}
          >
            <Trash2 />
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
        <p
          role="alert"
          className="absolute top-full right-0 z-10 mt-2 w-64 rounded-lg border border-border bg-background p-3 text-destructive shadow-md"
        >
          {t(`aiArtifact.delete.${failure}`)}
          <Button
            variant="ghost"
            size="sm"
            className="mt-1 -ml-2 flex"
            onClick={() => {
              button.current?.focus();
              setFailure(null);
            }}
          >
            {t('aiArtifact.delete.dismiss')}
          </Button>
        </p>
      )}
    </div>
  );
}
