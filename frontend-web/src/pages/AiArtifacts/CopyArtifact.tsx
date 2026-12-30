import React, { useEffect, useRef, useState } from 'react';
import { CopyPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { aiArtifactService } from '@/api/aiArtifactService';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';
import { artifactListNavigation } from '@/helpers/artifactNavigation';

type Failure = 'failed' | 'refused' | 'unconfirmed';

/** Makes the reader's own copy of what is saved now, and opens it. */
export default function CopyArtifact({ id, disabled }: { id: string; disabled?: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { link } = artifactListNavigation(useLocation());
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const copy = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const made = await aiArtifactService.copy(id);
      void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
      // Whoever went on to another page or the editor stays there; the copy is in their list.
      if (!mounted.current) return;
      navigate(link(`/ai-artifacts/${made.id}`));
      window.scrollTo(0, 0);
    } catch (error) {
      const { status } = commentFailure(error);
      // Without an answer from the server the copy may be there already.
      setFailure(!status ? 'unconfirmed' : status === 403 || status === 404 ? 'refused' : 'failed');
      setBusy(false);
    }
  };
  return (
    <div className="relative">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={busy || disabled}
        aria-label={t('aiArtifact.copy.action')}
        title={t('aiArtifact.copy.action')}
        onClick={() => void copy()}
      >
        <CopyPlus />
      </Button>
      {failure && (
        <p
          role="alert"
          className="absolute top-full right-0 z-10 mt-2 w-64 rounded-lg border border-border bg-background p-3 text-destructive shadow-md"
        >
          {t(`aiArtifact.copy.${failure}`)}
          <Button variant="ghost" size="sm" className="mt-1 -ml-2 flex" onClick={() => setFailure(null)}>
            {t('aiArtifact.delete.dismiss')}
          </Button>
        </p>
      )}
    </div>
  );
}
