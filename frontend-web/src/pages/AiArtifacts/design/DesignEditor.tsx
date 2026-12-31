import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AiArtifactDetail } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import ArtifactToolbar from '../ArtifactToolbar';
import type { Saved } from '../autosave';
import DesignView from './DesignView';

type Props = {
  artifact: AiArtifactDetail;
  keepAs: string;
  /** What the bar offers besides editing. */
  actions: React.ReactNode;
  /** The board that is looked at. */
  board: string | null;
  onBoard: (id: string) => void;
  /** Reads the artifact again. */
  onReload: () => Promise<unknown>;
  onSaved?: (saved: Saved) => void;
  onClose: () => void;
};

export default function DesignEditor({ artifact, actions, board, onBoard, onClose }: Props) {
  const { t } = useTranslation();
  return (
    <section aria-label={t('aiArtifact.design.edit.stage')} className="flex min-w-0 flex-col">
      <ArtifactToolbar editing title={<h1 className="truncate text-base font-semibold">{artifact.title}</h1>}>
        {actions}
        <Button onClick={onClose}>{t('aiArtifact.design.edit.done')}</Button>
      </ArtifactToolbar>
      <div className="p-3 sm:p-6">
        <DesignView html={String(artifact.content.html)} images={artifact.images} board={board} onBoard={onBoard} />
      </div>
    </section>
  );
}
