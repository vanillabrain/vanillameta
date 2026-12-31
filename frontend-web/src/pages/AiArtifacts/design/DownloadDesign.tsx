import type React from 'react';
import type { AiArtifactDetail } from '@/api/aiArtifactService';

type Props = {
  artifact: Pick<AiArtifactDetail, 'title' | 'content'> & Partial<Pick<AiArtifactDetail, 'images'>>;
  /** The board that is looked at. */
  board: string | null;
  disabled?: boolean;
};

/** The download button of a design. It shows nothing until it can make a file. */
const DownloadDesign: React.FC<Props> = () => null;
export default DownloadDesign;
