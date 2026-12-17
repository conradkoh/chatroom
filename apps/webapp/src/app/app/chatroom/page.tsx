import { Suspense } from 'react';

import { ChatroomPageClient } from './ChatroomPageClient';

import { PageLoader } from '@/components/ui/chatroom-loader';

export default function ChatroomPage() {
  return (
    <Suspense fallback={<PageLoader />}>
      <ChatroomPageClient />
    </Suspense>
  );
}
