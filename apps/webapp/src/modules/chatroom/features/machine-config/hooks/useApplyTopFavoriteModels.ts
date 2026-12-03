'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import { useCallback, useMemo, useRef, useState } from 'react';

import type { ApplyTopFavoritesResult, RoleTopFavorite } from '../lib/topFavoriteModels';

type FavoritePlan = FunctionReturnType<typeof api.agents.getAgentFavoritePlan>;
type FavoriteOffer = FavoritePlan['offers'][number];
type ReviewedFavourite = FunctionArgs<
  typeof api.agents.applyTopAgentFavorites
>['reviewed'][number]['favourite'];

/** Where top favourites are applied: one workspace (machine + working dir) and the team's roles. */
export interface ApplyTopFavoritesTarget {
  chatroomId: string;
  /** Workspace registry id (`Workspace._registryId`). */
  workspaceId: string;
  machineId: string;
  workingDir: string;
  teamId: string;
  roles: readonly string[];
}

const STALE_APPLY_MESSAGE = 'The active team changed while you were applying. Try again.';

function slotKey(workspaceId: string, role: string): string {
  return `${workspaceId}|${role.toLowerCase()}`;
}

/**
 * Applies each role's top favourite from the backend apply-mode plan for this workspace.
 *
 * The plan owns rank order and eligibility; this hook only maps the reviewed offers to the
 * shared apply mutation and keeps the existing result/feedback presentation.
 */
// fallow-ignore-next-line complexity
export function useApplyTopFavoriteModels(target: ApplyTopFavoritesTarget | null) {
  const planArgs = target
    ? ({
        chatroomId: target.chatroomId as Id<'chatroom_rooms'>,
        mode: 'apply' as const,
        workspaceId: target.workspaceId as Id<'chatroom_workspaces'>,
      } as const)
    : ('skip' as const);
  const plan = useSessionQuery(api.agents.getAgentFavoritePlan, planArgs) as
    FavoritePlan | undefined;

  const offers: readonly FavoriteOffer[] = useMemo(() => plan?.offers ?? [], [plan]);
  const topFavorites: RoleTopFavorite[] = offers.map((offer) => ({
    role: offer.role,
    entry: offer.favourite as RoleTopFavorite['entry'],
  }));
  const isLoading = target !== null && plan === undefined;
  const unavailableReason = plan?.unavailable?.message ?? null;

  const applyFavourites = useSessionMutation(api.agents.applyTopAgentFavorites);
  const inFlightRef = useRef(false);
  const [isApplying, setIsApplying] = useState(false);

  // fallow-ignore-next-line complexity
  const apply = useCallback(async (): Promise<ApplyTopFavoritesResult | null> => {
    if (
      !target ||
      !plan ||
      !plan.activeTeam ||
      plan.unavailable ||
      offers.length === 0 ||
      inFlightRef.current
    ) {
      return null;
    }
    inFlightRef.current = true;
    setIsApplying(true);
    try {
      const favouriteBySlot = new Map(
        offers.map((offer) => [slotKey(offer.workspaceId, offer.role), offer.favourite])
      );
      const result = await applyFavourites({
        chatroomId: target.chatroomId as Id<'chatroom_rooms'>,
        mode: 'apply',
        workspaceId: target.workspaceId as Id<'chatroom_workspaces'>,
        expectedTeam: plan.activeTeam,
        reviewed: offers.map((offer) => ({
          role: offer.role,
          workspaceId: offer.workspaceId,
          favourite: offer.favourite as ReviewedFavourite,
          expectedRequestId: offer.expectedRequestId,
        })),
      });
      if (result.outcome === 'stale_team') {
        return {
          applied: [],
          failed: offers.map((offer) => ({ role: offer.role, message: STALE_APPLY_MESSAGE })),
        };
      }
      return {
        applied: result.slots.flatMap((slot) => {
          if (slot.outcome === 'failed') return [];
          const entry = favouriteBySlot.get(slotKey(slot.workspaceId, slot.role));
          if (!entry) return [];
          return [
            {
              role: slot.role,
              entry: entry as RoleTopFavorite['entry'],
              outcome: slot.outcome,
            },
          ];
        }),
        failed: result.slots.flatMap((slot) =>
          slot.outcome === 'failed' ? [{ role: slot.role, message: slot.reason.message }] : []
        ),
      };
    } finally {
      inFlightRef.current = false;
      setIsApplying(false);
    }
  }, [applyFavourites, offers, plan, target]);

  return { topFavorites, isLoading, isApplying, unavailableReason, apply };
}
