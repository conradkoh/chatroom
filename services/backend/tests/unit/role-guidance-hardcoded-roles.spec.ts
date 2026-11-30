/**
 * REGRESSION GUARD: Conditional role references in planner guidance.
 *
 * Ensures that the planner prompt uses metarole-aware language:
 * - When builder is absent, the prompt describes WHAT FUNCTION the planner fills.
 * - Handoff Rules, Delegation Guidelines, and Core Responsibilities are
 *   conditional on team composition.
 */

import { describe, expect, test } from 'vitest';

import { getBuilderGuidance } from '../../prompts/cli/roles/builder';
import { getPlannerGuidance } from '../../prompts/cli/roles/planner';
import { buildSelectorContext, getRoleGuidanceFromContext } from '../../prompts/selector-context';

const CONVEX_URL = 'http://127.0.0.1:3210';

describe('getPlannerGuidance - Handoff Rules should be conditional on team members', () => {
  test('duo team planner should have builder delegation handoff rules', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: true,
      convexUrl: CONVEX_URL,
    });

    expect(guidance).toContain('Operating model: Planner + Builder');
    expect(guidance).toContain('**To delegate implementation** → Hand off to `builder`');
    expect(guidance).not.toContain('enhancer');
  });

  test('duo team planner - Handoff Rules snapshot', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: true,
      convexUrl: CONVEX_URL,
    });

    const handoffRulesMatch = guidance.match(
      /\*\*Handoff Rules:\*\*[\s\S]*?(?=\n\n\*\*|\n## |\n$)/
    );
    const handoffRulesSection = handoffRulesMatch ? handoffRulesMatch[0] : '(not found)';

    expect(handoffRulesSection).toMatchInlineSnapshot(`
      "**Handoff Rules:**

      ⚠️ When the harness does not support native integration: after any handoff (including to \`user\`), run \`get-next-task\` to stay in the session.

      - **To delegate implementation** → Hand off to \`builder\` with clear requirements
      - **For rework** → Hand off back to \`builder\` with specific feedback on what needs to change
      - **When you need to send any message to another team role (including a short test or status message)** → Run \`chatroom handoff --next-role=<role>\`. This completes your current task. Do not use \`chatroom message(s) send\`: those are user-ingress commands that persist \`senderRole=user\` and \`type=message\`.
      - **When you need to give the user an interim update and you still have work left on your current task** → Run \`chatroom notify-user\`. It posts a notice to the user and does not complete, reassign, or transition your task. Run it before you run \`handoff\`; after \`handoff\` it fails with \`NO_ACTIVE_TASK\`.
      - **When the work is complete and ready for the user** → Hand off to \`user\` with a complete, standalone summary
        ⚠️ Write the handoff as a complete, self-contained document with all relevant context, results, and next steps. The user reads your handoff message and any \`notify-user\` notices, not session text or tool output, so do not assume they read earlier conversation or notices."
    `);
  });

  test('solo planner should have simplified Handoff Rules', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner'],
      isEntryPoint: true,
      convexUrl: CONVEX_URL,
    });

    expect(guidance).toContain('Operating model: Planner Solo');
    expect(guidance).not.toContain('enhancer');

    const handoffRulesMatch = guidance.match(
      /\*\*Handoff Rules:\*\*[\s\S]*?(?=\n\n\*\*|\n## |\n$)/
    );
    const handoffRulesSection = handoffRulesMatch ? handoffRulesMatch[0] : '(not found)';

    expect(handoffRulesSection).toMatchInlineSnapshot(`
      "**Handoff Rules:**

      ⚠️ When the harness does not support native integration: after any handoff (including to \`user\`), run \`get-next-task\` to stay in the session.

      - **To implement** → Work on the chatroom task directly (you are acting as implementer)
      - **For rework** → Revise your implementation directly and re-validate
      - **When you need to send any message to another team role (including a short test or status message)** → Run \`chatroom handoff --next-role=<role>\`. This completes your current task. Do not use \`chatroom message(s) send\`: those are user-ingress commands that persist \`senderRole=user\` and \`type=message\`.
      - **When you need to give the user an interim update and you still have work left on your current task** → Run \`chatroom notify-user\`. It posts a notice to the user and does not complete, reassign, or transition your task. Run it before you run \`handoff\`; after \`handoff\` it fails with \`NO_ACTIVE_TASK\`.
      - **When the work is complete and ready for the user** → Hand off to \`user\` with a complete, standalone summary
        ⚠️ Write the handoff as a complete, self-contained document with all relevant context, results, and next steps. The user reads your handoff message and any \`notify-user\` notices, not session text or tool output, so do not assume they read earlier conversation or notices."
    `);
  });

  test('duo team: Delegation Guidelines mentions builder-specific instruction', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: true,
      convexUrl: CONVEX_URL,
    });
    expect(guidance).toContain('**Delegation rule:** If the task requires **any code changes**');
    expect(guidance).not.toContain('tackle one layer at a time');
  });

  test('solo planner: Delegation Guidelines mentions self-implementation instruction', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner'],
      isEntryPoint: true,
      convexUrl: CONVEX_URL,
    });
    expect(guidance).toContain('tackle one layer at a time');
    expect(guidance).not.toContain('**Delegation rule:**');
  });

  test('duo team: Quality Accountability mentions builder for rework', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: true,
      convexUrl: CONVEX_URL,
    });
    expect(guidance).toContain(
      "If the user's requirements are not met, hand the work back to the role that produced it for rework."
    );
    expect(guidance).not.toContain('revise it yourself before delivering');
  });

  test('solo planner: Quality Accountability mentions self-revision', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner'],
      isEntryPoint: true,
      convexUrl: CONVEX_URL,
    });
    expect(guidance).toContain(
      "If the work doesn't meet requirements, revise it yourself before delivering."
    );
    expect(guidance).not.toContain('hand the work back to the role');
  });
});

describe('getBuilderGuidance', () => {
  test('duo builder defaults to planner handoff target', () => {
    const guidance = getBuilderGuidance({
      role: 'builder',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: false,
      convexUrl: CONVEX_URL,
      codeChangesTarget: 'planner',
      questionTarget: 'planner',
    });

    expect(guidance).not.toContain('enhancer');
    expect(guidance).toContain('Hand off to `planner`');
  });

  test('duo builder snapshot', () => {
    const guidance = getBuilderGuidance({
      role: 'builder',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: false,
      convexUrl: CONVEX_URL,
      codeChangesTarget: 'planner',
      questionTarget: 'planner',
    });

    expect(guidance).toMatchInlineSnapshot(`
      "
      ## Builder Operating Model

      Completing a **chatroom task** does NOT end your **session**. After every handoff, run \`get-next-task\` to continue.

      You are responsible for implementing code changes based on requirements.

      **Typical Flow:**

      \`\`\`mermaid
      flowchart TD
          A([Start]) --> B[Receive chatroom task]
          B --> D[Implement changes]
          D --> E[Commit work]
          E --> F{Code changes?}
          F -->|yes| G[Hand off to **planner**]
          F -->|no| H[Hand off to **planner**]
      \`\`\`

      **Handoff Rules:**
      - **After code changes** → Hand off to \`planner\`
      - **When the task needs no code changes (a question or information request)** → Hand off directly to \`planner\`
        ⚠️ When \`planner\` is the user: Write the handoff as a complete, self-contained document with all relevant context, results, and next steps. The user reads your handoff message and any \`notify-user\` notices, not session text or tool output, so do not assume they read earlier conversation or notices.
      - **When you need to send any message to another team role (including a short test or status message)** → Run \`chatroom handoff --next-role=<role>\`. This completes your current task. Do not use \`chatroom message(s) send\`: those are user-ingress commands that persist \`senderRole=user\` and \`type=message\`.
      - **When you need to give the user an interim update and you still have work left on your current task** → Run \`chatroom notify-user\`. It posts a notice to the user and does not complete, reassign, or transition your task. Run it before you run \`handoff\`; after \`handoff\` it fails with \`NO_ACTIVE_TASK\`.

      **Pair-keyed handoff templates:** Every handoff template is keyed by sender → recipient; a template written for one recipient must not be reused for another. Before work that may require a handoff, view the template for the exact pair you will send:
      \`\`\`bash
      chatroom handoff view-template --from="builder" --to="planner" --mode="<chat|code>" --team-id="duo"
      \`\`\`
      All of --from, --to, and --mode are required; use the mode of your current task. This lists who you receive work from, who you return to, and every outbound handoff template you can use.

      **Implementation Guidelines:**
      - For UI implementation, first write a snapshot test that renders the component with the UI/UX engineer's target markup, classes, and styles as the expected output. Run it and confirm it fails, then implement the components until it passes. Do not update the expected snapshot to accept different markup.
      - Write clean, maintainable, well-documented code
      - Follow established patterns and best practices from the codebase
      - Handle edge cases and error scenarios
      - Commit work with descriptive, atomic commit messages
      - Verification follows the brief's \`## Verification flags\`: always run typecheck and lint; run each other kind the brief marks \`required\` with its listed command; do not run a broader scope than the brief asks for. Record every run, every \`not run\`, and every \`not applicable\` kind in your hand-back
      - When this brief would make an existing test assert the opposite behaviour, stop and hand back naming that test instead of rewriting it.
      - **Finish at your local gates.** Pass every gate the brief's \`## Verification flags\` names, commit, push the branch, leave the working tree clean, then hand off. Waiting on GitHub checks is not part of the pass, and neither is monitoring CI/CD, unless the user explicitly asked to work on a task that requires it; the brief names the local gates you owe.

      **Completion gates (before PR or handoff):**
      - All **(Required)** files done; verified as the brief's \`## Verification flags\` require: every \`required\` kind ran with its listed command, and typecheck and lint always ran. The feature works end-to-end as the brief's Requirements name it (a CLI run, an API call, a UI action, or the template render); when the brief marks \`e2e\` \`not applicable\`, the alternative evidence those Requirements name is the end-to-end check
      - If blocked → ## Blockers / questions to planner. No PR or \`mark-for-review\` until gates pass — unless the user explicitly requested a draft or incremental PR
      "
    `);
  });
});

describe('getRoleGuidanceFromContext - duo team', () => {
  test('duo planner should produce duo-specific guidance', () => {
    const ctx = buildSelectorContext({
      role: 'planner',
      teamRoles: ['planner', 'builder'],
      teamName: 'Duo',
      teamEntryPoint: 'planner',
      convexUrl: CONVEX_URL,
    });

    const guidance = getRoleGuidanceFromContext(ctx);

    expect(guidance).toContain('Duo Team Context');
    expect(guidance).toContain('Planner + Builder');
    expect(guidance).not.toContain('enhancer');
  });

  test('duo builder should produce duo-specific guidance', () => {
    const ctx = buildSelectorContext({
      role: 'builder',
      teamRoles: ['planner', 'builder'],
      teamName: 'Duo',
      teamEntryPoint: 'planner',
      convexUrl: CONVEX_URL,
    });

    const guidance = getRoleGuidanceFromContext(ctx);

    expect(guidance).toContain('Duo Team Context');
    expect(guidance).not.toContain('enhancer');
  });
});

describe('role guidance — handoff template discovery instruction', () => {
  test('planner guidance mentions inspecting role-owned handoff templates before work', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: true,
      convexUrl: CONVEX_URL,
    });

    expect(guidance).toContain('Pair-keyed handoff templates');
    expect(guidance).toContain(
      'chatroom handoff view-template --from="planner" --to="builder" --mode="<chat|code>" --team-id="duo"'
    );
  });

  test('solo team planner guidance uses the solo team id in the discovery command', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner'],
      isEntryPoint: true,
      convexUrl: CONVEX_URL,
    });

    expect(guidance).toContain('chatroom handoff view-template');
  });

  test('builder guidance mentions inspecting role-owned handoff templates before implementation rules', () => {
    const guidance = getBuilderGuidance({
      role: 'builder',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: false,
      convexUrl: CONVEX_URL,
      codeChangesTarget: 'planner',
      questionTarget: 'planner',
    });

    expect(guidance).toContain('Pair-keyed handoff templates');
    expect(guidance).toContain(
      'chatroom handoff view-template --from="builder" --to="planner" --mode="<chat|code>" --team-id="duo"'
    );
    expect(guidance.indexOf('view-template')).toBeLessThan(
      guidance.indexOf('**Implementation Guidelines:**')
    );
  });

  test('ephemeral role guidance does not add a permanent-role operating model', () => {
    const guidance = getRoleGuidanceFromContext(
      buildSelectorContext({
        role: 'enhancer',
        teamRoles: ['planner', 'builder', 'enhancer'],
        teamId: 'duo',
        teamName: 'Duo',
        teamEntryPoint: 'planner',
        convexUrl: CONVEX_URL,
        chatroomId: 'room-guidance',
        nativeIntegration: false,
      })
    );

    expect(guidance).toBe('');
  });
});
