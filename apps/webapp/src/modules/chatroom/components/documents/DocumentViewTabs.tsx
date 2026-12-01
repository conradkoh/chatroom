'use client';

import { DOCUMENT_VIEW_TAB } from './documentStyles';

import { TabsList, TabsTrigger } from '@/components/ui/tabs';

/**
 * The Document / Template selector. Base UI supplies `role="tab"`/`"tablist"`,
 * `aria-selected`, `aria-controls`/`aria-labelledby`, roving tabindex and Home/End/arrow
 * navigation; `activateOnFocus` (default `false` in this version) makes an arrow key
 * select the tab it lands on. Only the visual layer is replaced with chatroom tokens.
 */
export function DocumentViewTabs() {
  return (
    <TabsList
      aria-label="Document views"
      data-testid="document-view-tablist"
      variant="default"
      activateOnFocus
      className="h-auto w-full justify-start gap-0 rounded-none bg-transparent p-0 px-2 pt-1 sm:w-auto sm:px-3"
    >
      <TabsTrigger value="document" data-testid="document-view-tab" className={DOCUMENT_VIEW_TAB}>
        Document
      </TabsTrigger>
      <TabsTrigger
        value="template"
        data-testid="document-template-tab"
        className={DOCUMENT_VIEW_TAB}
      >
        Template
      </TabsTrigger>
    </TabsList>
  );
}
