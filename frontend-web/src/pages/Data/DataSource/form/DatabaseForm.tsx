import React from 'react';
import { useTranslation } from 'react-i18next';
import { TextField } from '@/components/ui/text-field';
import { NativeSelectOption } from '@/components/ui/native-select';
import SubmitButton from '@/components/button/SubmitButton';

/** The word the server keeps for encryption without a check of the certificate. */
export const TLS_UNCHECKED = 'no-verify';

const DatabaseForm = props => {
  const { t } = useTranslation();
  const { testConnect, formData, setFormData } = props;
  const ssl = formData?.default?.ssl;
  const handleSubmit = data => {
    data.preventDefault();
    const item = {
      name: data.target.name.value,
      host: data.target.host.value,
      port: Number(data.target.port.value),
      user: data.target.user.value,
      password: data.target.password.value,
      database: data.target.database.value,
      ...(ssl !== undefined && { ssl }),
    };
    testConnect(item);
  };

  const handleNameChange = event => {
    setFormData(prevState => ({ ...prevState, [event.target.name]: event.target.value }));
  };

  const handleChange = event => {
    setFormData(prevState => ({ ...prevState, default: { ...prevState.default, [event.target.name]: event.target.value } }));
  };

  return (
    <form
      className="mx-auto w-full max-w-[560px] rounded-2xl border border-border bg-background p-5 sm:p-6"
      onSubmit={handleSubmit}
    >
      <div className="flex flex-col gap-4">
        <TextField
          label={t('settings.name')}
          name="name"
          value={formData?.name || ''}
          required
          onChange={handleNameChange}
        />
        <TextField
          label={t('dataSource.host')}
          name="host"
          value={formData?.default?.host || ''}
          required
          onChange={handleChange}
        />
        <TextField
          label={t('dataSource.port')}
          name="port"
          type="number"
          value={formData?.default?.port || ''}
          required
          onChange={handleChange}
        />
        <TextField
          label={t('dataSource.user')}
          name="user"
          value={formData?.default?.user || ''}
          required
          onChange={handleChange}
        />
        <TextField
          label={t('dataSource.password')}
          name="password"
          type="password"
          value={formData?.default?.password || ''}
          required
          onChange={handleChange}
        />
        <TextField
          label={t('dataSource.databaseName')}
          name="database"
          value={formData?.default?.database || ''}
          required
          onChange={handleChange}
        />
        {ssl !== undefined && (
          <TextField
            select
            label={t('dataSource.tls')}
            name="ssl"
            value={ssl ? 'on' : 'off'}
            helperText={ssl === TLS_UNCHECKED ? t('dataSource.tlsUnchecked') : ssl ? undefined : t('dataSource.tlsOffHelp')}
            onChange={event =>
              setFormData(prevState => ({
                ...prevState,
                default: { ...prevState.default, ssl: event.target.value === 'on' && TLS_UNCHECKED },
              }))
            }
          >
            <NativeSelectOption value="on">{t('dataSource.tlsOn')}</NativeSelectOption>
            <NativeSelectOption value="off">{t('dataSource.tlsOff')}</NativeSelectOption>
          </TextField>
        )}
        <SubmitButton label={t('dataSource.testConnect')} type="submit" />
      </div>
    </form>
  );
};

export default DatabaseForm;
