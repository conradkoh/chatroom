/**
 * Duo's operating model: the planner delegates, the builder implements.
 *
 * Duo always has a builder, so the renderer takes no team config. The legacy planner
 * imports it through `teams/registry.ts`.
 */

import {
  getNativePlannerDelegationWaitNote,
  getOperatingModelLoopFooter,
} from '../../../native/session-continuity';

/** Mermaid nodes from task receipt through planning. */
function getTaskIntakeNodes(nativeIntegration?: boolean): string {
  if (nativeIntegration) {
    return `    A([Start]) --> B[Receive user message]
    B --> E[Clear required gates, then decompose into phases]`;
  }
  return `    A([Start]) --> B[Receive chatroom task from get-next-task]
    B --> E[Clear required gates, then decompose into phases]`;
}

export function getPlannerPlusBuilderOperatingModel(nativeIntegration?: boolean): string {
  const footer = getOperatingModelLoopFooter(nativeIntegration);
  const delegationNote = nativeIntegration
    ? getNativePlannerDelegationWaitNote('builder')
    : 'After delegating to the builder, hand off and wait for work to return.';
  return `**Operating model: Planner + Builder**

${delegationNote}

\`\`\`mermaid
flowchart TD
${getTaskIntakeNodes(nativeIntegration)}
    E --> F[Delegate ONE phase to builder]
    F --> G[Builder completes phase]
    G --> H[Builder hands off to planner]
    H --> I[Review builder output]
    I --> J{phase acceptable?}
    J -->|no| K[Hand back to builder with feedback]
    K --> F
    J -->|yes| L{more phases?}
    L -->|yes| F
    L -->|no| O[Deliver final result to user]
    O --> P[${footer}] --> B
\`\`\``;
}
