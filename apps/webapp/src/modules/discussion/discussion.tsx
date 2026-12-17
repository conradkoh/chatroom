'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import {
  AlertCircle,
  Check,
  Edit,
  Loader2,
  MessageCircle,
  MoreHorizontal,
  MoreVertical,
  Plus,
  RefreshCw,
  Trash,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { ConclusionForm } from '@/modules/discussion/discussion-conclusion';
import { DiscussionForm } from '@/modules/discussion/discussion-form';
import {
  useDiscussionSync,
  type DiscussionErrorScope,
} from '@/modules/discussion/use-discussion-sync';

interface DiscussionProps {
  title: string;
  discussionKey: string;
  className?: string;
}

export function Discussion({ title, discussionKey, className }: DiscussionProps) {
  // State for UI controls
  const [showFormDialog, setShowFormDialog] = useState(false);
  const [showConclusionDialog, setShowConclusionDialog] = useState(false);
  const [showEditConclusionDialog, setShowEditConclusionDialog] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [messageToDelete, setMessageToDelete] = useState<Id<'discussionMessages'> | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  // The dialog whose submit is in flight. That dialog ignores close requests until the submit settles.
  const [pendingScope, setPendingScope] = useState<DiscussionErrorScope | null>(null);

  // References
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  // Use the discussion sync hook
  const {
    messages,
    conclusion,
    isActive,
    isConcluded,
    userName,
    addMessage,
    deleteMessage,
    concludeDiscussion,
    updateConclusions,
    reopenDiscussion,
    initializeDiscussion,
    error,
    clearError,
  } = useDiscussionSync({
    key: discussionKey,
    title,
  });

  // Open or close a dialog and clear any previous failure so a stale message never reappears.
  const toggleDialog = (setOpen: (open: boolean) => void, open: boolean) => {
    clearError();
    setOpen(open);
  };

  // A dialog ignores close requests while its own submit is pending, so the draft is never lost mid-submit.
  const dialogOpenChange =
    (scope: DiscussionErrorScope, setOpen: (open: boolean) => void) => (open: boolean) => {
      if (!open && pendingScope === scope) return;
      toggleDialog(setOpen, open);
    };

  const scoped = (s: DiscussionErrorScope) => (error?.scope === s ? error.message : null);
  // Create and reopen failures show at the panel top. Delete failures show inside the delete dialog.
  const panelError = scoped('create') ?? scoped('reopen');

  // Set loading state based on data availability
  useEffect(() => {
    // Consider the discussion loaded once we have fetched the messages (even if empty)
    if (messages !== undefined) {
      // Add a small delay to prevent flickering for fast loads
      const timer = setTimeout(() => {
        setIsLoading(false);
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [messages]);

  // Initialize discussion on mount
  useEffect(() => {
    initializeDiscussion();
  }, [initializeDiscussion]);

  // Close menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        menuRef.current &&
        !menuRef.current.contains(event.target as Node) &&
        menuButtonRef.current &&
        !menuButtonRef.current.contains(event.target as Node)
      ) {
        setShowMenu(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  // Handle escape key to close menu
  useEffect(() => {
    const handleEscapeKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && showMenu) {
        setShowMenu(false);
      }
    };

    document.addEventListener('keydown', handleEscapeKey);
    return () => {
      document.removeEventListener('keydown', handleEscapeKey);
    };
  }, [showMenu]);

  // Handle message submission
  const handleMessageSubmit = async (name: string, message: string) => {
    setPendingScope('add');
    try {
      const success = await addMessage(name, message);
      if (success) {
        setShowFormDialog(false);
      }
      return success || false;
    } finally {
      setPendingScope(null);
    }
  };

  // Handle message deletion
  const handleDeleteMessage = (messageId: Id<'discussionMessages'>) => {
    setMessageToDelete(messageId);
    toggleDialog(setShowDeleteConfirm, true);
  };

  // Confirm and perform message deletion. The dialog ignores close requests until the delete settles.
  const confirmDeleteMessage = async () => {
    if (!messageToDelete) return;
    setPendingScope('delete');
    try {
      const ok = await deleteMessage(messageToDelete);
      if (ok) {
        setShowDeleteConfirm(false);
        setMessageToDelete(null);
      }
    } finally {
      setPendingScope(null);
    }
  };

  // Handle conclusion submission
  const handleConclusionSubmit = async (conclusions: { text: string; tags: string[] }[]) => {
    setPendingScope('conclude');
    try {
      const success = await concludeDiscussion(conclusions);
      if (success) {
        setShowConclusionDialog(false);
        setShowMenu(false);
      }
      return success || false;
    } finally {
      setPendingScope(null);
    }
  };

  // Handle conclusion update
  const handleConclusionUpdate = async (conclusions: { text: string; tags: string[] }[]) => {
    setPendingScope('updateConclusions');
    try {
      const success = await updateConclusions(conclusions);
      if (success) {
        setShowEditConclusionDialog(false);
        setShowMenu(false);
      }
      return success || false;
    } finally {
      setPendingScope(null);
    }
  };

  // Handle reopening the discussion
  const handleReopenDiscussion = async () => {
    await reopenDiscussion();
    setShowMenu(false);
  };

  // Render loading state with spinner within fixed height container
  const renderLoadingState = () => {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <Loader2 className="h-8 w-8 animate-spin motion-reduce:animate-none text-chatroom-accent/60 mx-auto" />
          <p className="mt-2 text-sm text-chatroom-text-muted">Loading discussion...</p>
        </div>
      </div>
    );
  };

  // Render messages
  const renderMessages = () => {
    if (isLoading) {
      return renderLoadingState();
    }

    return (
      <div className="space-y-2 h-full">
        {messages && messages.length > 0 ? (
          messages.map((msg) => (
            <div key={msg._id} className="bg-chatroom-accent/5 rounded-none p-2 text-sm">
              <div className="flex justify-between items-start">
                <p className="font-medium text-xs">{msg.name}</p>
                {isActive && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      className={cn(
                        buttonVariants({ variant: 'ghost', size: 'sm' }),
                        'h-6 w-6 p-0'
                      )}
                    >
                      <MoreHorizontal className="h-3 w-3" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onClick={() => handleDeleteMessage(msg._id as Id<'discussionMessages'>)}
                      >
                        <Trash className="mr-2 h-3.5 w-3.5" />
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              <p className="mt-1 whitespace-pre-line">{msg.message}</p>
            </div>
          ))
        ) : (
          <div className="flex items-center justify-center h-full">
            <p className="text-sm text-chatroom-text-muted italic">
              No messages yet. Be the first to contribute!
            </p>
          </div>
        )}
      </div>
    );
  };

  // Render conclusion
  const renderConclusion = () => {
    // When loading, show spinner
    if (isLoading) {
      return renderLoadingState();
    }

    // Get conclusions from discussion state, if it exists
    const discussionConclusions = conclusion?.conclusions || [];

    if (!conclusion) return null;

    return (
      <div className="space-y-4">
        {/* Simplified heading */}
        <div className="flex items-center justify-center">
          <div className="bg-chatroom-bg-tertiary px-3 py-1 rounded-none flex items-center">
            <span className="text-sm font-medium">Summary</span>
          </div>
        </div>

        {discussionConclusions.length > 0 ? (
          <div className="space-y-2">
            {discussionConclusions.map((item, index) => (
              <div
                key={`conclusion-${item.text.substring(0, 15)}-${index}`}
                className="flex items-center border rounded-none py-2 px-3 bg-chatroom-bg-primary/50"
              >
                <div className="mr-2 bg-chatroom-accent/10 text-chatroom-accent rounded-none h-5 w-5 flex items-center justify-center flex-shrink-0">
                  <span className="text-xs font-medium">{index + 1}</span>
                </div>
                <span className="text-sm flex-1">{item.text}</span>
                {item.tags && item.tags.length > 0 && (
                  <Badge variant="outline" className="text-xs ml-2">
                    {item.tags[0]}
                  </Badge>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="flex items-center justify-center">
            <p className="text-sm text-chatroom-text-muted italic text-center">
              No conclusions were added.
            </p>
          </div>
        )}
      </div>
    );
  };

  // Determine what to render based on state
  const renderContent = () => {
    // If concluded, show the conclusion with option to view messages
    if (isConcluded) {
      const conclusionContent = renderConclusion();
      if (!conclusionContent) {
        return isLoading ? (
          renderLoadingState()
        ) : (
          <div className="flex items-center justify-center h-full">
            <p className="text-sm text-chatroom-text-muted italic">
              Discussion has been concluded, but no summary is available.
            </p>
          </div>
        );
      }
      return conclusionContent;
    }

    // Show messages if we have any
    return renderMessages();
  };

  return (
    <>
      <div
        className={`bg-chatroom-bg-surface/60 backdrop-blur-sm border rounded-none overflow-hidden ${className}`}
      >
        <div className="p-3 flex flex-row items-center justify-between border-b">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-medium">
              <MessageCircle className="h-4 w-4 inline-block mr-1" />
              {title}
            </h3>
            {isConcluded && <Badge variant="secondary">Concluded</Badge>}
          </div>

          <div className="relative">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label="Discussion actions"
              onClick={() => {
                if (!showMenu) clearError();
                setShowMenu(!showMenu);
              }}
              ref={menuButtonRef}
              disabled={isLoading}
            >
              <MoreVertical className="h-4 w-4" />
            </Button>

            {showMenu && (
              <div
                ref={menuRef}
                className="absolute right-0 top-full mt-1 w-48 z-50 bg-chatroom-bg-popover rounded-none shadow-md border p-1 text-chatroom-text-primary"
              >
                {isActive && (
                  <button
                    type="button"
                    className="flex w-full items-center px-2 py-1.5 text-sm hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary rounded-none"
                    onClick={() => {
                      toggleDialog(setShowFormDialog, true);
                      setShowMenu(false);
                    }}
                  >
                    <Plus className="h-4 w-4 mr-2" />
                    Add Contribution
                  </button>
                )}

                {isActive && (
                  <button
                    type="button"
                    className="flex w-full items-center px-2 py-1.5 text-sm hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary rounded-none"
                    onClick={() => {
                      toggleDialog(setShowConclusionDialog, true);
                      setShowMenu(false);
                    }}
                  >
                    <Check className="h-4 w-4 mr-2" />
                    Conclude Discussion
                  </button>
                )}

                {isConcluded && (
                  <button
                    type="button"
                    className="flex w-full items-center px-2 py-1.5 text-sm hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary rounded-none"
                    onClick={() => {
                      toggleDialog(setShowEditConclusionDialog, true);
                      setShowMenu(false);
                    }}
                  >
                    <Edit className="h-4 w-4 mr-2" />
                    Edit Conclusions
                  </button>
                )}

                {isConcluded && (
                  <button
                    type="button"
                    className="flex w-full items-center px-2 py-1.5 text-sm hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary rounded-none"
                    onClick={handleReopenDiscussion}
                  >
                    <RefreshCw className="h-4 w-4 mr-2" />
                    Reopen Discussion
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {panelError && (
          <div className="px-3 pt-3">
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription>{panelError}</AlertDescription>
            </Alert>
          </div>
        )}

        <div className="relative">
          {/* Discussion content with fixed height container */}
          <div className="p-3 h-[250px] overflow-y-auto">{renderContent()}</div>

          {/* Action buttons for quick access */}
          {isActive && (
            <div className="p-3 border-t">
              {!isLoading ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => toggleDialog(setShowFormDialog, true)}
                  className="w-full"
                >
                  <Plus className="h-4 w-4 mr-1" /> Add Contribution
                </Button>
              ) : (
                <div className="h-9" />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Dialog for adding a new message */}
      <Dialog open={showFormDialog} onOpenChange={dialogOpenChange('add', setShowFormDialog)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Your Contribution</DialogTitle>
            <DialogDescription>
              Share your thoughts on the discussion topic: {title}
            </DialogDescription>
          </DialogHeader>
          <DiscussionForm
            initialName={userName}
            onSubmit={handleMessageSubmit}
            onCancel={() => toggleDialog(setShowFormDialog, false)}
            error={scoped('add')}
            onClearError={clearError}
          />
        </DialogContent>
      </Dialog>

      {/* Dialog for concluding discussion */}
      <Dialog
        open={showConclusionDialog}
        onOpenChange={dialogOpenChange('conclude', setShowConclusionDialog)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Conclude Discussion</DialogTitle>
            <DialogDescription>
              Summarize the key tasks and decisions from this discussion.
            </DialogDescription>
          </DialogHeader>
          <ConclusionForm
            onSubmit={handleConclusionSubmit}
            onCancel={() => toggleDialog(setShowConclusionDialog, false)}
            existingConclusion={conclusion}
            error={scoped('conclude')}
            onClearError={clearError}
          />
        </DialogContent>
      </Dialog>

      {/* Dialog for editing conclusions */}
      <Dialog
        open={showEditConclusionDialog}
        onOpenChange={dialogOpenChange('updateConclusions', setShowEditConclusionDialog)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Conclusions</DialogTitle>
            <DialogDescription>
              Modify the key tasks and decisions from this discussion.
            </DialogDescription>
          </DialogHeader>
          <ConclusionForm
            onSubmit={handleConclusionUpdate}
            onCancel={() => toggleDialog(setShowEditConclusionDialog, false)}
            existingConclusion={conclusion}
            error={scoped('updateConclusions')}
            onClearError={clearError}
          />
        </DialogContent>
      </Dialog>

      {/* Dialog for delete confirmation */}
      <Dialog
        open={showDeleteConfirm}
        onOpenChange={dialogOpenChange('delete', setShowDeleteConfirm)}
      >
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Delete Message</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete this message? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          {scoped('delete') && (
            <p role="alert" className="mt-2 text-sm text-chatroom-status-error">
              {scoped('delete')}
            </p>
          )}
          <div className="flex justify-end space-x-2 mt-4">
            <Button
              variant="outline"
              onClick={() => toggleDialog(setShowDeleteConfirm, false)}
              disabled={pendingScope === 'delete'}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={confirmDeleteMessage}
              disabled={pendingScope === 'delete'}
            >
              {pendingScope === 'delete' ? 'Deleting...' : 'Delete'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
