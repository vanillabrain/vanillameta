import React, { useEffect, useState } from 'react';
import { Snackbar, Button, IconButton } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import RefreshIcon from '@mui/icons-material/Refresh';
import * as serviceWorkerRegistration from '../serviceWorkerRegistration';

const ServiceWorkerUpdatePrompt: React.FC = () => {
  const [showReload, setShowReload] = useState(false);
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);

  const onSWUpdate = (updated: ServiceWorkerRegistration) => {
    setShowReload(true);
    setRegistration(updated);
  };

  useEffect(() => {
    serviceWorkerRegistration.register({ onUpdate: onSWUpdate });
  }, []);

  const reloadPage = () => {
    setShowReload(false);
    const waiting = registration?.waiting;
    // Another tab has taken it already.
    if (!waiting) {
      window.location.reload();
      return;
    }
    // Loaded before the new one is in charge, the page would come from the old one again.
    navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
    waiting.postMessage({ type: 'SKIP_WAITING' });
  };

  const handleClose = (_event?: React.SyntheticEvent | Event, reason?: string) => {
    if (reason === 'clickaway') {
      return;
    }
    setShowReload(false);
  };

  return (
    <Snackbar
      open={showReload}
      message="새로운 버전이 있습니다!"
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      action={
        <React.Fragment>
          <Button color="inherit" size="small" startIcon={<RefreshIcon />} onClick={reloadPage}>
            업데이트
          </Button>
          <IconButton size="small" aria-label="close" color="inherit" onClick={handleClose}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </React.Fragment>
      }
    />
  );
};

export default ServiceWorkerUpdatePrompt;
