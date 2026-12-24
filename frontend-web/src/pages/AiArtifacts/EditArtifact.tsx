import React from 'react';
import { AiArtifactDetail, aiArtifactService } from '@/api/aiArtifactService';
import ArtifactEditor from './ArtifactEditor';

type Props = {
  artifact: AiArtifactDetail;
  keepAs: string;
  /** Reads the artifact again and gives back what it found. */
  onReload: () => Promise<AiArtifactDetail | undefined>;
  onClose: () => void;
};

export default function EditArtifact({ artifact, keepAs, onReload, onClose }: Props) {
  return (
    <ArtifactEditor
      kind={artifact.kind}
      keepAs={keepAs}
      initial={{ title: artifact.title, content: artifact.content, revision: artifact.revision }}
      onSave={async (title, content, base) => {
        await aiArtifactService.update(artifact.id, base, title, content);
        return artifact.id;
      }}
      onDone={onClose}
      onSaved={onReload}
      onConflict={async () => (await onReload())?.revision}
      onCancel={onClose}
    />
  );
}
