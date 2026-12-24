import { useSyncExternalStore } from 'react';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';

/** Someone else may have signed in from another tab. */
const onOtherSignIn = (notify: () => void) => {
  window.addEventListener('storage', notify);
  window.addEventListener('focus', notify);
  return () => {
    window.removeEventListener('storage', notify);
    window.removeEventListener('focus', notify);
  };
};

export const useSessionScope = () => useSyncExternalStore(onOtherSignIn, personalLibrarySessionScope);
