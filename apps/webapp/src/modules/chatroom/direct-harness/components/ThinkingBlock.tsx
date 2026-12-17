'use client';

import { ChevronRight, ChevronDown } from 'lucide-react';
import { useState } from 'react';

import { cn } from '@/lib/utils';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

interface ThinkingBlockProps {
  content: string;
  className?: string;
}

/**
 * Collapsible block that surfaces the model's reasoning (thinking) tokens.
 * Collapsed by default — the user can expand to inspect the chain of thought.
 */
export function ThinkingBlock({ content, className }: ThinkingBlockProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className={cn('border border-border overflow-hidden text-sm', className)}>
      <button
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-1.5 px-3 py-2 text-muted-foreground hover:bg-accent/50 transition-colors text-left"
        aria-expanded={expanded}
      >
        {expanded ? (
          <ChevronDown className="shrink-0 h-3.5 w-3.5" />
        ) : (
          <ChevronRight className="shrink-0 h-3.5 w-3.5" />
        )}
        <span className={`${chatroomLabelClassName}`}>Thinking</span>
      </button>

      {expanded && (
        <div className="px-3 py-2.5 border-t-2 border-border bg-muted/30 text-xs text-muted-foreground whitespace-pre-wrap break-words leading-relaxed">
          {content}
        </div>
      )}
    </div>
  );
}
