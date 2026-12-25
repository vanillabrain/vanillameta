import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { trackNavigation } from '@/utils/analytics';
import { pathWithoutKey } from '@/utils/publicLink';

export const RouteTracker = () => {
  const location = useLocation();

  useEffect(() => {
    // 페이지 네비게이션 추적
    const page = pathWithoutKey(location.pathname).replace(/\/\d+(?=\/|$)/g, '/:id');
    trackNavigation.pageView(page);
  }, [location.pathname]);

  return null;
};
