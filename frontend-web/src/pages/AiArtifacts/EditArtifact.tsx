import React from 'react';
import { AiArtifactDetail, aiArtifactService } from '@/api/aiArtifactService';
import ArtifactEditor from './ArtifactEditor';

type Props = {
  artifact: AiArtifactDetail;
  keepAs: string;
  /** What the bar offers besides saving. */
  actions: React.ReactNode;
  /** Reads the artifact again and gives back what it found. */
  onReload: () => Promise<AiArtifactDetail | undefined>;
  onClose: () => void;
};

export default function EditArtifact({ artifact, keepAs, actions, onReload, onClose }: Props) {
  return (
    <ArtifactEditor
      kind={artifact.kind}
      received={artifact.ownership === 'received'}
      keepAs={keepAs}
      actions={actions}
      initial={{ title: artifact.title, content: artifact.content, images: artifact.images, revision: artifact.revision }}
      onSave={async (title, content, base, images) => {
        await aiArtifactService.update(artifact.id, base, title, content, images);
        return artifact.id;
      }}
      onDone={() => {
        onClose();
        window.scrollTo(0, 0);
      }}
      onSaved={onReload}
      onConflict={async () => (await onReload())?.revision}
      onCancel={onClose}
    />
  );
}
