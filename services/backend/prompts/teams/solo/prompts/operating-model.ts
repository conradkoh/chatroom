/**
 * Solo's operating model: the agent plans and implements by itself.
 *
 * Solo has no other team member, so the renderer takes no team config. The legacy
 * planner imports it through `teams/registry.ts`.
 */

export function getPlannerSoloOperatingModel(nativeIntegration?: boolean): string {
  const continueStep = nativeIntegration
    ? 'Hand off when complete'
    : 'Run `get-next-task` to continue the session (Level A continues after Level B completes)';
  const intakeSteps = nativeIntegration
    ? `1. Receive user message
2. Plan and implement`
    : `1. Receive chatroom task from get-next-task
2. Plan and implement`;

  return `**Operating model: Planner Solo**

${intakeSteps}
3. Review your own work for quality
4. Deliver to **user**
5. ${continueStep}`;
}
