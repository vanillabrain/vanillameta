import React, { useEffect, useRef, useState } from 'react';
import { CopyPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { aiArtifactService } from '@/api/aiArtifactService';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { artifactListNavigation } from '@/helpers/artifactNavigation';

type Notice = 'failed' | 'refused' | 'unconfirmed' | 'made';

/** Makes the reader's own copy of what is saved now, and opens it. */
export default function CopyArtifact({ id, disabled }: { id: string; disabled?: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { link } = artifactListNavigation(useLocation());
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const mounted = useRef(true);
  const held = useRef(disabled);
  held.current = disabled;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const copy = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const made = await aiArtifactService.copy(id);
      void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
      // Whoever went on to another page or the editor stays there; the copy is in their list.
      if (!mounted.current) return;
      // An AI request started meanwhile would be cut off by leaving.
      if (held.current) {
        setNotice('made');
        setBusy(false);
        return;
      }
      navigate(link(`/ai-artifacts/${made.id}`));
      window.scrollTo(0, 0);
    } catch (error) {
      const { status } = commentFailure(error);
      // Without an answer from the server itself (a proxy says 502 or 504) the copy may be there already.
      setNotice(!status || status >= 500 ? 'unconfirmed' : status === 403 || status === 404 ? 'refused' : 'failed');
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
      {notice && (
        <p
          role={notice === 'made' ? 'status' : 'alert'}
          className={cn(
            'absolute top-full right-0 z-10 mt-2 w-64 rounded-lg border border-border bg-background p-3 shadow-md',
            notice !== 'made' && 'text-destructive',
          )}
        >
          {t(`aiArtifact.copy.${notice}`)}
          <Button variant="ghost" size="sm" className="mt-1 -ml-2 flex" onClick={() => setNotice(null)}>
            {t('aiArtifact.delete.dismiss')}
          </Button>
        </p>
      )}
    </div>
  );
}
