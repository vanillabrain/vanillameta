import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { STUCK, useAutosave } from './autosave';

type Props = {
  save: ReturnType<typeof useAutosave>;
  kind: 'slides' | 'sheet' | 'document' | 'design';
  /** Reads what is saved and leaves the editor. */
  onLeave: () => Promise<void>;
  /** Something else to say while saving goes well. */
  children?: React.ReactNode;
};

/** Why saving stopped, and what the person can do about it. */
export default function SaveProblem({ save, kind, onLeave, children }: Props) {
  const { t } = useTranslation();
  const isStuck = STUCK.includes(save.state);
  if (!isStuck && !children) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-2 text-destructive">
      <p className="min-w-0 flex-1 basis-60">{isStuck ? t(`aiArtifact.${kind}.state.${save.state}Why`) : children}</p>
      {save.state === 'conflict' && (
        <Button size="sm" onClick={() => void save.overwrite()}>
          {t('aiArtifact.edit.overwrite')}
        </Button>
      )}
      {isStuck && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            save.discard();
            void onLeave();
          }}
        >
          {t(save.state === 'conflict' ? 'aiArtifact.slides.takeNewer' : 'aiArtifact.slides.leaveUnsaved')}
        </Button>
      )}
    </div>
  );
}
