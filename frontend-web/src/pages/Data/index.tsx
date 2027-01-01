import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import DataLayout from './DataLayout';
import PageTitleBox from '@/components/PageTitleBox';
import { Button } from '@/components/ui/button';
import Seo from '@/seo/Seo';

/**
 * 데이터 관리 페이지
 * @constructor
 */

const Data = () => {
  const { t } = useTranslation();
  const title = t('common.data');
  return (
    <PageTitleBox
      title={title}
      contained
      button={
        <>
          <Button asChild variant="outline">
            <Link to="/data/file">{t('data.fileAnalysis')}</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/data/metric">{t('data.metric')}</Link>
          </Button>
          <Button asChild>
            <Link to="/data/source/create">
              <Plus aria-hidden="true" />
              {t('data.addSource')}
            </Link>
          </Button>
        </>
      }
    >
      <Seo title={title} />
      <DataLayout />
    </PageTitleBox>
  );
};

export default Data;
