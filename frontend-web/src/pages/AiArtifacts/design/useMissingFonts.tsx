import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { boardDrawn } from './boardPage';
import { DESIGN_FONTS } from './rules';

/** Waits until a board is drawn, and says which fonts of all the boards did not come. */
export function useMissingFonts(shown: string[]) {
  const { t } = useTranslation();
  const [missing, setMissing] = useState<Record<string, string[]>>({});
  const check = useCallback(async (id: string, page: Document) => {
    const families = await boardDrawn(page);
    setMissing(before => ({ ...before, [id]: families }));
  }, []);
  const names = Array.from(new Set(shown.flatMap(id => missing[id] ?? []))).map(
    family => DESIGN_FONTS.find(font => font.family === family)?.name ?? family,
  );
  const notice = names.length > 0 && (
    <p role="status" className="text-sm text-muted-foreground">
      {t('aiArtifact.design.view.fontMissing', { names: names.join(', ') })}
    </p>
  );
  return { check, notice };
}
