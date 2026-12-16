import { useCallback, useEffect, useState } from 'react';

import { pushAppUrlParams, readTabFromSearch, type AppTab } from '../lib/app-url';

export function useAppUrl() {
  const [activeTab, setActiveTabState] = useState<AppTab>(() =>
    readTabFromSearch(window.location.search)
  );
  const setActiveTab = useCallback(
    (tab: AppTab) => {
      if (tab === activeTab) return;
      pushAppUrlParams({ tab });
      setActiveTabState(tab);
    },
    [activeTab]
  );
  useEffect(() => {
    const onPopState = () => setActiveTabState(readTabFromSearch(window.location.search));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  return { activeTab, setActiveTab };
}
