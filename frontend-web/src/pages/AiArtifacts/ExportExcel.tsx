import React from 'react';
import { useTranslation } from 'react-i18next';
import { FileSpreadsheet } from 'lucide-react';
import { AiArtifactDetail } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { EXCEL_MIME, excelFile, excelFileName, excelTable } from './artifactExcel';

/** Made in the browser from what is already on the screen, so it needs no right beyond reading the artifact. */
export default function ExportExcel({ artifact }: { artifact: Pick<AiArtifactDetail, 'kind' | 'title' | 'content'> }) {
  const { t } = useTranslation();
  if (artifact.kind !== 'sheet' && artifact.kind !== 'chart') return null;
  const save = () => {
    const table = excelTable(artifact, t('aiArtifact.category'));
    if (!table) return;
    const url = URL.createObjectURL(new Blob([excelFile(artifact.title, table) as BlobPart], { type: EXCEL_MIME }));
    const link = document.createElement('a');
    link.href = url;
    link.download = excelFileName(artifact.title);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={t('aiArtifact.exportExcel')}
      title={t('aiArtifact.exportExcel')}
      onClick={save}
    >
      <FileSpreadsheet />
    </Button>
  );
}
