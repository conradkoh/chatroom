'use client';

import { ArrowRight, Loader2, Star } from 'lucide-react';
import { useEffect, useRef, type RefObject, type SyntheticEvent } from 'react';

import { getCompactModelLabel } from '../../../types/machine';
import type {
  FavoriteOffer,
  StartFavoriteFailure,
  StartFlowPhase,
  StartFavoritesDialogContext,
  StartWithFavoritesDialogProps,
} from '../hooks/useStartAgentsWithFavorites';

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  chatroomIndustrialButtonPrimaryClassName,
  chatroomIndustrialButtonSecondaryClassName,
} from '@/modules/chatroom/components/shared/industrialDialogStyles';

const FOOTER_BUTTON_CLASS = 'w-full sm:w-auto';
const PRIMARY_CLASS = cn(FOOTER_BUTTON_CLASS, chatroomIndustrialButtonPrimaryClassName);
const SECONDARY_CLASS = cn(FOOTER_BUTTON_CLASS, chatroomIndustrialButtonSecondaryClassName);
const COPY = {
  start: {
    title: 'Start agents with your favourite models?',
    use: 'Use favourites & start',
    current: 'Start with current',
    anyway: 'Start anyway',
    applying: 'Applying…',
    starting: 'Starting…',
    explanation:
      "Use favourites saves them as these agents' configuration, so future starts use them too. Start with current keeps every agent as it is.",
  },
  message: {
    title: 'Send with your favourite models?',
    use: 'Use favourites & send',
    current: 'Send with current',
    anyway: 'Send anyway',
    applying: 'Saving favourites…',
    starting: 'Sending…',
    explanation:
      "Use favourites saves them as these agents' configuration, so future starts use them too. Send with current sends now and keeps every agent as it is.",
  },
} as const;

function isBusyPhase(phase: StartFlowPhase): boolean {
  return phase === 'applying' || phase === 'starting' || phase === 'rechecking';
}

function describeModel(entry: { agentHarness: string; model: string }): string {
  return `${entry.agentHarness} · ${getCompactModelLabel(entry.model)}`;
}

/** Copy for the prompt intro, composed from the two kinds of offer. */
// fallow-ignore-next-line complexity
function introCopy(
  changes: number,
  configures: number,
  context: StartFavoritesDialogContext
): string {
  const total = changes + configures;
  if (context === 'message') {
    const lead =
      total === 1
        ? '1 agent starts when you send this message.'
        : `${total} agents start when you send this message.`;
    if (changes > 0 && configures === 0)
      return `${lead} ${changes === 1 ? 'It is not using its top favourite model.' : 'They are not using their top favourite models.'}`;
    if (configures > 0 && changes === 0)
      return `${lead} ${configures === 1 ? 'It is not configured from your top favourite yet.' : 'They are not configured from your top favourite yet.'}`;
    return `${lead} ${changes} will change to ${changes === 1 ? 'its' : 'their'} top favourite; ${configures} will be configured from it.`;
  }
  if (changes > 0 && configures === 0) {
    return changes === 1
      ? '1 agent is not using its top favourite model.'
      : `${changes} agents are not using their top favourite models.`;
  }
  if (configures > 0 && changes === 0) {
    return configures === 1
      ? '1 agent is not configured from your top favourite yet.'
      : `${configures} agents are not configured from your top favourite yet.`;
  }
  const agents = changes === 1 ? '1 agent' : `${changes} agents`;
  const pronoun = changes === 1 ? 'its' : 'their';
  return `${agents} will change to ${pronoun} top favourite; ${configures} will be configured from it.`;
}

// fallow-ignore-next-line complexity
function OfferRow({
  offer,
  showWorkspaceLabel,
}: {
  offer: FavoriteOffer;
  showWorkspaceLabel: boolean;
}) {
  const favourite = (
    <span className="flex items-center gap-1 font-mono text-chatroom-text-primary">
      <Star
        size={12}
        fill="currentColor"
        aria-hidden
        className="shrink-0 text-chatroom-status-warning"
      />
      {describeModel(offer.favourite)}
    </span>
  );

  return (
    <li
      data-testid="start-favourites-row"
      className="flex flex-col gap-0.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2"
    >
      <span className="font-bold uppercase tracking-wide text-chatroom-text-primary">
        {offer.role}
        {showWorkspaceLabel ? (
          <span className="ml-1 font-normal normal-case tracking-normal text-chatroom-text-muted">
            · {offer.workspaceLabel}
          </span>
        ) : null}
      </span>
      {offer.kind === 'change' && offer.previous ? (
        <>
          <span className="font-mono text-chatroom-text-muted">
            {describeModel(offer.previous)}
          </span>
          <ArrowRight size={12} aria-hidden className="shrink-0 text-chatroom-text-muted" />
          {favourite}
        </>
      ) : (
        <>
          <span className="text-chatroom-text-muted">
            will be configured from your top favourite:
          </span>
          {favourite}
          {offer.reason ? (
            <span
              data-testid="start-favourites-reason"
              className="w-full text-[10px] leading-4 text-chatroom-text-muted"
            >
              {offer.reason.message}
            </span>
          ) : null}
        </>
      )}
    </li>
  );
}

function PromptBody({
  offers,
  planWorkspaceCount,
  context,
}: {
  offers: readonly FavoriteOffer[];
  planWorkspaceCount: number;
  context: StartFavoritesDialogContext;
}) {
  const changes = offers.filter((offer) => offer.kind === 'change').length;
  const configures = offers.length - changes;
  return (
    <>
      <p>{introCopy(changes, configures, context)}</p>
      <ul className="max-h-[32dvh] space-y-1.5 overflow-y-auto border border-chatroom-border bg-chatroom-bg-tertiary p-3 text-xs sm:max-h-[40dvh]">
        {offers.map((offer) => (
          <OfferRow
            key={`${offer.workspaceId}|${offer.role.toLowerCase()}`}
            offer={offer}
            showWorkspaceLabel={planWorkspaceCount > 1}
          />
        ))}
      </ul>
      <p className="text-xs text-chatroom-text-muted">{COPY[context].explanation}</p>
      {context === 'message' ? (
        <p className="text-xs text-chatroom-text-muted">
          Your message is not sent until you choose. Cancel keeps it in the composer.
        </p>
      ) : null}
    </>
  );
}

function failureKey(failure: StartFavoriteFailure): string {
  return `${failure.workspaceId}|${failure.role.toLowerCase()}`;
}

// fallow-ignore-next-line complexity
function savedSummary(
  offers: readonly FavoriteOffer[],
  failures: readonly StartFavoriteFailure[]
): string {
  const failed = new Set(failures.map(failureKey));
  const saved = offers.filter(
    (offer) => !failed.has(`${offer.workspaceId}|${offer.role.toLowerCase()}`)
  ).length;
  const kept = failures.length;
  const parts: string[] = [];
  if (saved > 0) {
    parts.push(
      saved === 1 ? '1 agent now uses its favourite.' : `${saved} agents now use their favourites.`
    );
  }
  if (kept > 0) {
    parts.push(
      kept === 1
        ? '1 agent keeps its previous configuration.'
        : `${kept} agents keep their previous configuration.`
    );
  }
  return parts.join(' ');
}

function ApplyErrorBody({
  offers,
  failures,
  planWorkspaceCount,
  context,
}: {
  offers: readonly FavoriteOffer[];
  failures: readonly StartFavoriteFailure[];
  planWorkspaceCount: number;
  context: StartFavoritesDialogContext;
}) {
  return (
    <>
      <div
        data-testid="start-favourites-error"
        className="space-y-1.5 border border-chatroom-status-error/40 bg-chatroom-status-error/10 p-3 text-xs text-chatroom-status-error"
      >
        <p className="font-bold">
          {`Could not apply ${failures.length} of ${offers.length} favourites`}
        </p>
        <ul className="space-y-1">
          {failures.map((failure) => (
            <li key={failureKey(failure)}>
              {`${failure.role}${
                planWorkspaceCount > 1 ? ` (${failure.workspaceLabel})` : ''
              }: ${failure.message}`}
            </li>
          ))}
        </ul>
      </div>
      <p className="text-xs text-chatroom-text-muted">
        {context === 'message' ? 'Your message is not sent yet. ' : ''}
        {savedSummary(offers, failures)}
      </p>
    </>
  );
}

function PrimaryLabel({
  phase,
  idle,
  applying,
  starting,
}: {
  phase: StartFlowPhase;
  idle: string;
  applying: string;
  starting: string;
}) {
  if (phase === 'applying')
    return (
      <>
        <Loader2 size={14} className="mr-1 animate-spin motion-reduce:animate-none" aria-hidden />
        {applying}
      </>
    );
  if (phase === 'starting')
    return (
      <>
        <Loader2 size={14} className="mr-1 animate-spin motion-reduce:animate-none" aria-hidden />
        {starting}
      </>
    );
  return idle;
}

interface PromptFooterProps {
  context: StartFavoritesDialogContext;
  phase: StartFlowPhase;
  busy: boolean;
  primaryRef: RefObject<HTMLButtonElement | null>;
  onUseFavourites: () => void;
  onStartWithCurrent: () => void;
}

function PromptFooter({
  context,
  phase,
  busy,
  primaryRef,
  onUseFavourites,
  onStartWithCurrent,
}: PromptFooterProps) {
  return (
    <AlertDialogFooter className="shrink-0">
      <AlertDialogCancel
        className={FOOTER_BUTTON_CLASS}
        disabled={busy}
        data-testid="start-favourites-cancel"
      >
        Cancel
      </AlertDialogCancel>
      <Button
        type="button"
        variant="outline"
        className={SECONDARY_CLASS}
        disabled={busy}
        onClick={onStartWithCurrent}
        data-testid="start-favourites-current"
      >
        {COPY[context].current}
      </Button>
      <Button
        ref={primaryRef}
        type="button"
        className={PRIMARY_CLASS}
        disabled={busy}
        onClick={onUseFavourites}
        data-testid="start-favourites-use"
      >
        <PrimaryLabel
          phase={phase}
          idle={COPY[context].use}
          applying={COPY[context].applying}
          starting={COPY[context].starting}
        />
      </Button>
    </AlertDialogFooter>
  );
}

interface ErrorFooterProps {
  context: StartFavoritesDialogContext;
  phase: StartFlowPhase;
  busy: boolean;
  startAnywayRef: RefObject<HTMLButtonElement | null>;
  onStartAnyway: () => void;
}

function ErrorFooter({ context, phase, busy, startAnywayRef, onStartAnyway }: ErrorFooterProps) {
  return (
    <AlertDialogFooter className="shrink-0">
      <AlertDialogCancel
        className={FOOTER_BUTTON_CLASS}
        disabled={busy}
        data-testid="start-favourites-cancel"
      >
        Cancel
      </AlertDialogCancel>
      <Button
        ref={startAnywayRef}
        type="button"
        className={PRIMARY_CLASS}
        disabled={busy}
        onClick={onStartAnyway}
        data-testid="start-favourites-start-anyway"
      >
        <PrimaryLabel
          phase={phase}
          idle={COPY[context].anyway}
          applying={COPY[context].applying}
          starting={COPY[context].starting}
        />
      </Button>
    </AlertDialogFooter>
  );
}

interface StaleFooterProps {
  phase: StartFlowPhase;
  recheckRef: RefObject<HTMLButtonElement | null>;
  onRecheck: () => void;
}

function StaleFooter({ phase, recheckRef, onRecheck }: StaleFooterProps) {
  const busy = phase === 'rechecking';
  return (
    <AlertDialogFooter className="shrink-0">
      <AlertDialogCancel
        className={FOOTER_BUTTON_CLASS}
        disabled={busy}
        data-testid="start-favourites-cancel"
      >
        Cancel
      </AlertDialogCancel>
      <Button
        ref={recheckRef}
        type="button"
        className={PRIMARY_CLASS}
        disabled={busy}
        onClick={onRecheck}
        data-testid="start-favourites-recheck"
      >
        {busy ? (
          <>
            <Loader2
              size={14}
              className="mr-1 animate-spin motion-reduce:animate-none"
              aria-hidden
            />
            Checking…
          </>
        ) : (
          'Recheck'
        )}
      </Button>
    </AlertDialogFooter>
  );
}

/** Stops a React event before it reaches an ancestor handler, such as the sidebar row's select or context menu. */
function stopPropagation(event: SyntheticEvent) {
  event.stopPropagation();
}

/**
 * Prompt, busy, apply-error, stale-team and rechecking states for the favourites-backed start.
 * Rows are read-only evidence; every offer is keyed by workspace + role, never by label.
 */
// fallow-ignore-next-line complexity
export function StartWithFavoritesDialog({
  open,
  phase,
  offers,
  planWorkspaceCount,
  failures,
  onUseFavourites,
  onStartWithCurrent,
  onStartAnyway,
  onRecheck,
  onCancel,
  finalFocusRef,
  context = 'start',
}: StartWithFavoritesDialogProps) {
  const busy = isBusyPhase(phase);
  const stale = phase === 'stale-team' || phase === 'rechecking';
  const hasFailures = phase === 'apply-error' && failures.length > 0;
  const primaryRef = useRef<HTMLButtonElement>(null);
  const startAnywayRef = useRef<HTMLButtonElement>(null);
  const recheckRef = useRef<HTMLButtonElement>(null);

  // When a failed apply replaces the buttons while open, move focus to the surviving action.
  useEffect(() => {
    if (open && hasFailures) startAnywayRef.current?.focus();
  }, [open, hasFailures]);

  const initialFocus = hasFailures ? startAnywayRef : stale ? recheckRef : primaryRef;

  return (
    // Portal events bubble through React to the sidebar row: contain them here. Escape must still reach onOpenChange.
    <div
      className="contents"
      onClick={stopPropagation}
      onContextMenu={stopPropagation}
      onPointerDown={stopPropagation}
      onMouseDown={stopPropagation}
      onTouchStart={stopPropagation}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') event.stopPropagation();
      }}
    >
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !busy) onCancel();
        }}
      >
        <AlertDialogContent
          data-testid="start-favourites-dialog"
          className="flex min-h-0 max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-hidden data-[size=default]:max-w-[calc(100%-2rem)]"
          initialFocus={initialFocus}
          finalFocus={finalFocusRef}
        >
          <AlertDialogHeader className="shrink-0">
            <AlertDialogTitle>{COPY[context].title}</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogDescription
            className="min-h-0 flex-1 overflow-y-auto pr-1"
            tabIndex={0}
            render={<div className="space-y-3 text-left" />}
          >
            {stale ? (
              <p>
                {context === 'message'
                  ? 'The active team changed while you were reviewing. Your favourites were not applied and your message was not sent.'
                  : 'The active team changed while you were reviewing. Your favourites were not applied.'}
              </p>
            ) : hasFailures ? (
              <ApplyErrorBody
                offers={offers}
                failures={failures}
                planWorkspaceCount={planWorkspaceCount}
                context={context}
              />
            ) : (
              <PromptBody
                offers={offers}
                planWorkspaceCount={planWorkspaceCount}
                context={context}
              />
            )}
          </AlertDialogDescription>
          {stale ? (
            <StaleFooter phase={phase} recheckRef={recheckRef} onRecheck={onRecheck} />
          ) : hasFailures ? (
            <ErrorFooter
              context={context}
              phase={phase}
              busy={busy}
              startAnywayRef={startAnywayRef}
              onStartAnyway={onStartAnyway}
            />
          ) : (
            <PromptFooter
              context={context}
              phase={phase}
              busy={busy}
              primaryRef={primaryRef}
              onUseFavourites={onUseFavourites}
              onStartWithCurrent={onStartWithCurrent}
            />
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
