import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

/** Names the version a replacement deletes for good, before anything is sent. */
export default function DropVersionConfirm({
  preview,
  disabled,
  onConfirm,
  onCancel,
}: {
  preview: string;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section
      role="region"
      aria-label={t('fileVersions.dropTitle')}
      aria-live="polite"
      className="mt-4 box-border w-full rounded-lg border p-4"
    >
      <p className="mb-4 break-words">{preview}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button disabled={disabled} onClick={onConfirm}>
          {t('fileVersions.dropConfirm')}
        </Button>
        <Button variant="ghost" disabled={disabled} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </section>
  );
}
