import { Activity, ScrollText, Waypoints } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { ConnectionStatus } from '@/components/layout/ConnectionStatus';
import { DaemonAppShell } from '@/components/layout/DaemonAppShell';
import { DaemonHeader } from '@/components/layout/DaemonHeader';
import { DaemonNav, NavTab } from '@/components/layout/DaemonNav';
import {
  getAIGatewayShortcutLabel,
  isMacPlatform,
  useAIGatewayShortcut,
} from '@/hooks/use-ai-gateway-shortcut';
import { useAppUrl } from '@/hooks/use-app-url';
import { useDaemonHealth } from '@/hooks/use-daemon-health';
import { buildAppUrl } from '@/lib/app-url';
import { AIGatewayPage } from '@/modules/ai-gateway';
import { EventStreamPage } from '@/modules/event-stream/EventStreamPage';
import { LogsPage } from '@/modules/logs/LogsPage';

const APPS = [
  { id: 'logs', label: 'Logs', icon: ScrollText },
  { id: 'event-stream', label: 'Event Stream', icon: Activity },
  { id: 'ai-gateway', label: 'AI Gateway', icon: Waypoints },
] as const;

export function App() {
  const { activeTab, setActiveTab } = useAppUrl();
  const health = useDaemonHealth();
  const [headingFocusRequest, setHeadingFocusRequest] = useState(false);
  const requestHeadingFocus = useCallback(() => setHeadingFocusRequest(true), []);
  const clearHeadingFocusRequest = useCallback(() => setHeadingFocusRequest(false), []);
  const shortcutLabel = getAIGatewayShortcutLabel(isMacPlatform());
  const shortcutAria = isMacPlatform() ? 'Meta+Shift+P' : 'Control+Shift+P';

  useAIGatewayShortcut({ activeTab, setActiveTab, requestHeadingFocus });

  useEffect(() => {
    if (activeTab !== 'ai-gateway') setHeadingFocusRequest(false);
  }, [activeTab]);

  return (
    <DaemonAppShell
      header={
        <DaemonHeader
          status={
            <ConnectionStatus
              isLoading={health.isLoading}
              isError={health.isError}
              port={health.data?.port}
              service={health.data?.service}
            />
          }
        />
      }
      nav={
        <DaemonNav>
          {APPS.map((app) => (
            <NavTab
              key={app.id}
              active={activeTab === app.id}
              href={buildAppUrl(app.id)}
              icon={app.icon}
              title={app.id === 'ai-gateway' ? `AI Gateway (${shortcutLabel})` : undefined}
              ariaKeyshortcuts={app.id === 'ai-gateway' ? shortcutAria : undefined}
              onClick={(event) => {
                if (
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey ||
                  event.button !== 0
                ) {
                  return;
                }
                event.preventDefault();
                setActiveTab(app.id);
              }}
            >
              {app.label}
            </NavTab>
          ))}
        </DaemonNav>
      }
    >
      {activeTab === 'logs' ? (
        <LogsPage />
      ) : activeTab === 'event-stream' ? (
        <EventStreamPage />
      ) : (
        <AIGatewayPage
          focusHeadingRequest={headingFocusRequest}
          onFocusHeadingRequestHandled={clearHeadingFocusRequest}
        />
      )}
    </DaemonAppShell>
  );
}
