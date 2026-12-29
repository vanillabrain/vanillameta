import React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { AiChoice } from '@/api/aiStatus';
import { aiArtifactService } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { artifactListNavigation } from '@/helpers/artifactNavigation';
import { cn } from '@/lib/utils';
import { useAnswerDraft } from './answerDraft';
import AskArtifact, { AskExtras } from './AskArtifact';
import DraftPreview from './DraftPreview';
import { useSessionScope } from './useSessionScope';

/** The request form that makes a new artifact. The model picks the kind and the title; the screen opens it. */
export default function CreateByAi({
  examples,
  quietWhenOff,
  className,
}: {
  examples?: string[];
  quietWhenOff?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { link } = artifactListNavigation(useLocation());
  const queryClient = useQueryClient();
  const scope = useSessionScope();
  const { draft, show } = useAnswerDraft();
  const run = async (instruction: string, signal: AbortSignal, ai?: AiChoice, extras?: AskExtras) => {
    try {
      // Requests carry whichever account is signed in now; this text belongs to the one that wrote it.
      if (scope !== personalLibrarySessionScope()) throw { response: { status: 401, data: null } };
      const made = await aiArtifactService.createByAi(instruction, signal, {
        modelId: ai?.id,
        ...extras,
        onDraft: show,
      });
      navigate(link(`/ai-artifacts/${made.id}`), { state: { aiPanel: true } });
      window.scrollTo(0, 0);
      return true;
    } finally {
      show(null);
      // A request that failed may still have saved: the list is read again either way.
      void queryClient.invalidateQueries({ queryKey: ['artifact-hub', 'ai-artifacts'] });
    }
  };
  return (
    <div className={cn('flex min-w-0 flex-col gap-6 empty:hidden', className)}>
      <AskArtifact
        label={t('aiArtifact.ai.createLabel')}
        placeholder={t('aiArtifact.ai.createPlaceholder')}
        submit={t('aiArtifact.ai.createSubmit')}
        run={run}
        examples={examples}
        quietWhenOff={quietWhenOff}
        writing={!!draft}
        copy={{
          failed: t('aiArtifact.ai.failed'),
          conflict: t('aiArtifact.ai.failed'),
          stopped: t('aiArtifact.ai.stoppedCreate'),
          unknown: t('aiArtifact.ai.unknownCreate'),
        }}
      />
      {draft && <DraftPreview draft={draft} />}
    </div>
  );
}
