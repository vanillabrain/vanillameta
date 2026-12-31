import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import DatabaseService from '@/api/databaseService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { fileReplacementPath } from '@/utils/fileReplacement';

/** Says to someone who has file sources that an upload makes one more, and leads to replacing the file of one. */
export default function ReplaceInstead() {
  const { t } = useTranslation();
  const sources = useQuery({
    queryKey: ['databases', 'upload', personalLibrarySessionScope()],
    queryFn: async () =>
      (await DatabaseService.selectDatabaseList()).data.data as { id: number; name: string; engine: string }[],
    retry: false,
  });
  const files = sources.data?.filter(({ engine }) => engine === 'duckdb') ?? [];
  if (!files.length) return null;
  return (
    <Notice severity="warning">
      <p>{t('fileAnalysis.another')}</p>
      <ul className="mt-2 flex max-h-40 flex-wrap gap-2 overflow-y-auto">
        {files.map(({ id, name }) => (
          <li key={id} className="max-w-full min-w-0">
            <Button asChild size="sm" variant="outline" className="h-auto max-w-full whitespace-normal">
              <Link to={fileReplacementPath(id)}>{t('data.replaceFileOf', { name })}</Link>
            </Button>
          </li>
        ))}
      </ul>
    </Notice>
  );
}
