import { cliCommand, getCliInvocation } from '../cli/command-surface';

/**
 * Entry-point coordination gates shared by team presets.
 *
 * The single source of truth for the rules a preset team's entry point renders.
 * Those rules are the answer-first rule, the routing rules, the branch gate, the
 * decision-routing rule, and the product-manager activation gate. They also include
 * the architecture gate, the reviewer-pass gate, and the gates only a delegating
 * entry point needs. A team's entry-point module passes its own role names as
 * parameters: `entryPointRole`, and the `implementationRole` it delegates to. It
 * omits `implementationRole` for a team that implements its own work. The module
 * renders no gate prose of its own.
 */

/** A self-implementing entry point attaches the product-manager gate to its own planning. */
const SELF_IMPLEMENTING_PRODUCT_MANAGER_BEFORE_STEP = 'you plan or implement it';

/**
 * Architecture gate for implementation that depends on a backend design.
 * Both delegating and self-implementing entry points render it.
 */
export const ARCHITECTURE_GATE =
  '- **Architect before backend design changes:** for backend contract, API or schema/persistence changes, hand off to `architect` after any required triage or research. Ask for the smallest viable change first. Before starting or delegating implementation, read the cited design, resolve its scope/risk trade-off and confirm a runnable primary proof. If proof is unavailable, record the gap and pause the affected work or request a verifiable recommendation. For Refactor-first, advance only the refactor and return for a new recommendation after verifying it.';

/** Reviewer-pass rule every entry point reads before it delivers to `user`. */
const REVIEWER_PASS_GATE =
  '- **Reviewer pass on demand:** when task delivery includes a `<reviewer-gate>` block, follow it before handing off to `user`. The `reviewer` handoff template defines the review and verification requests.';

/**
 * Branch gate: a request that changes file state or system state starts on a new
 * branch. Rendered for every team's entry point, including a self-implementing one.
 */
const BRANCH_GATE =
  '- **Branch before a state change:** a request that changes a file in this repository or system state needs a new branch. Create and check out the new branch before any delegation or edit. A branch operation changes no repository file. System state is a deployment, a database, or a remote service. Chatroom records such as a backlog item or a document are not file or system state. A request that changes no file and no system state starts no new branch.';

/** Wording that varies between an entry point that delegates implementation and one that implements itself. */
interface RoutingWording {
  uiWorkBy: string;
  goesTo: string;
  assetRoute: string;
  citeDesign: string;
  promptBriefStep: string;
}

function getDelegatingRoutingWording(implementationRole: string): RoutingWording {
  return {
    uiWorkBy: `\`${implementationRole}\` UI work`,
    goesTo: `\`${implementationRole}\``,
    assetRoute: `go to \`${implementationRole}\` with the matching game-asset skill, not to \`product-manager\` and not to \`uiux-engineer\``,
    citeDesign: ", and cite the design's message id when you delegate",
    promptBriefStep: `before any \`${implementationRole}\` delegation; pass its proposed text verbatim when you delegate`,
  };
}

/** Solo implements its own work. */
const SELF_IMPLEMENTING_ROUTING_WORDING: RoutingWording = {
  uiWorkBy: 'UI work by you',
  goesTo: 'you',
  assetRoute:
    'you handle the asset work yourself with the matching game-asset skill; never send it to `product-manager` or `uiux-engineer`',
  citeDesign: '',
  promptBriefStep: 'before you edit it; apply its proposed text verbatim',
};

/**
 * Answer-first gate: a question in the user's message is answered and settled
 * before any work starts. Rendered for every team's entry point.
 */
function getAnswerFirstRule(): string {
  return "- **Answer first, then work:** when the user's message asks a question, seeks information, or asks for clarification, answer it in a handoff to `user` and ask them to confirm nothing is left unclear. Start the work that message implies — delegating, briefing, or editing — after the answer has settled it. When the answer is all the message asked for, the answer is the deliverable and no work starts.";
}

/**
 * Deterministic routing rules for the entry point: which specialist (or the
 * implementation role) receives a task. Rendered for every team's entry point
 * with that team's own role names. The rules are ordered; apply the first that
 * matches.
 */
function getRoutingRules(options: {
  entryPointRole: string;
  /** Omit when the entry point implements its own work (solo). */
  implementationRole?: string | undefined;
}): string {
  const { entryPointRole, implementationRole } = options;
  const { uiWorkBy, goesTo, assetRoute, citeDesign, promptBriefStep } = implementationRole
    ? getDelegatingRoutingWording(implementationRole)
    : SELF_IMPLEMENTING_ROUTING_WORDING;

  return `- **Routing rules (\`${entryPointRole}\`), apply the first that matches:** These rules, the decision routing rule, and the specialist gates govern delegated development work: a request to change code, behavior, or docs in this repository. Conversation is yours: answer questions, explanations, opinions, brainstorming, status, the wording of your own reply, and non-development topics yourself, without routing them to a specialist. When the user's own intent is genuinely unclear, ask one focused question in chat, not a list. \`product-manager\` answers *what* and *whether* (scope, user stories, in and out of scope, consistency with existing behavior) and never designs layout. \`uiux-engineer\` answers *how it looks and behaves* (user flows, screens, layout, component ownership, loading, empty, error and success states, keyboard and responsive behavior). It never decides scope.
  1. **Bug report:** goes to \`triage\` first. Neither \`product-manager\` nor \`uiux-engineer\` is involved unless the fix itself needs a scope or design decision.
  2. **Feature or existing-UI change with undecided or ambiguous scope:** goes to \`product-manager\` first; its specification decides the next step. A question or brainstorm about a possible feature is not this rule: answer it yourself.
  3. **Work that involves a UI design decision, with agreed scope:** Treat work as UI design work when you must choose how an interface looks or behaves. Examples include a new or reworked screen, panel, flow, interaction, or visible state. Examples also include layout, component structure, responsive behaviour, or keyboard behaviour. Send the work to \`uiux-engineer\` for a design before any ${uiWorkBy}. Do not start UI implementation without that design${citeDesign}. Exclude a request that only creates or changes asset files. Exclude work that follows an existing design or pattern and needs no new choice.
  4. **Non-game icons, illustrations, and asset files:** ${assetRoute}.
  5. **Backend contract, API, or schema change:** goes to \`architect\` first.
  6. **Agent-facing prompt text that needs a design decision:** this rule covers a new role's prompt text. It also covers a rewording that changes what an agent does or hands off. It covers an edit to prompt text that several roles or teams render. The render surfaces are role identity, role guidance, team context, handoff templates, and routing and delegation prose. Each of these goes to \`prompt-engineer\` for a prompt-change brief ${promptBriefStep}. A mechanical edit of already-decided text (a typo, a renamed identifier, or a snapshot update for agreed text) goes straight to ${goesTo}. The architect routing rule applies first when the change also alters a handoff contract, API, or schema.
  7. **Existing UI work with no UI design decision:** Send the work straight to ${goesTo}, with no \`uiux-engineer\`. Apply this rule only when the work follows an existing design or pattern exactly. Examples include user-supplied wording, a specified value or token change, and wiring to an existing component. Examples also include a refactor or test change with no visible change.`;
}

/**
 * Decision-routing rule for the entry point: every behaviour question goes to the
 * role that owns it. Product scope goes to `product-manager`, technical design to
 * `architect`, look and behaviour to `uiux-engineer`, and agent-facing prompts to
 * `prompt-engineer`. `user` is reached only for a decision the user owns.
 * Rendered for every team's entry point.
 */
function getDecisionRoutingRule(options: { entryPointRole: string }): string {
  const { entryPointRole } = options;

  return `- **Decision routing (\`${entryPointRole}\`):** for delegated development work, every behaviour question goes to the role that owns it. That includes a question that is missing, unclear, or conflicting, and a gap you notice while packaging. Route *what* and *whether* to \`product-manager\` (scope, user stories, in and out of scope, consistency with existing behavior). Route *how* and contracts to \`architect\` (approach, design, contracts, schema, libraries, trade-offs). Route *how it looks and behaves* to \`uiux-engineer\`. Route agent-facing prompt text to \`prompt-engineer\`. Cite the owner's answer by its document or message id in the next delegation. Beyond the reply the answer-first rule requires, reach \`user\` only for a decision the user owns. That covers an irreversible or destructive action: deletion, data loss, an irreversible migration, an externally visible or production-affecting action, or spending money. It also covers a *what*/\`whether\` question when your team composition has no \`product-manager\`. Conversation that is not delegated development work is not routed under this rule.`;
}

/**
 * Product-manager activation gate. Only the entry-point role can contact other
 * roles, so only it activates the product manager; `beforeStep` names what the
 * activation must precede in that team.
 */
function getProductManagerGate(options: { entryPointRole: string; beforeStep: string }): string {
  const { entryPointRole, beforeStep } = options;
  const exampleCli = getCliInvocation(undefined);

  return `- **Product manager before scoping a new ambiguous feature:** this gate applies when the user asks for a new feature to be built in this repository. When the feature's scope is ambiguous or undecided, hand off to \`product-manager\` for a product specification before ${beforeStep}. Do this also when the user has not set its in-scope boundary. Do this when its completeness depends on existing behavior you cannot settle from the code you have read. A question, an opinion, or brainstorming about a possible feature is conversation: answer it yourself, without a specialist handoff. Only the entry point (\`${entryPointRole}\`) activates it. Skip it for small bug fixes, for unambiguous requests with an agreed scope, and for pure asset requests that have their own gate. A bug fix activates it only when the fix itself needs a scope decision, and the handoff must say so. When the PRD returns, read the document it cites (\`${cliCommand(exampleCli, 'document', 'read --document-id <id> --expect-version <n>')}\`) and follow its \`## UI and UX review\` section (the UI design routing rule). Check its \`## In scope\`, \`## Out of scope\`, and \`## Consistency with existing functionality\` sections before you delegate. Settle any open question it raises under the decision-routing rule before you delegate; only an item that meets its escalation criteria goes to \`user\`. Use the accepted PRD as the scope of the work you delegate next. The \`product-manager\` handoff template defines the request.`;
}

/**
 * Gates only a delegating entry point clears: research, assets, bugs, and viewing a file.
 * The architecture gate is shared with self-implementing entry points and is rendered by
 * `getEntryPointCoordinationGates`, in the same slot between research and assets.
 */
function getDelegatingGates(options: {
  implementationRole: string;
  assetImplementationRole?: string | undefined;
}): string[] {
  const { implementationRole } = options;
  const assetImplementationRole = options.assetImplementationRole ?? 'builder';
  // The default keeps the prior sentence byte-identical; an explicit role adds its `role` label.
  const assetRoleProse = options.assetImplementationRole
    ? `\`${assetImplementationRole}\` role`
    : 'builder';
  const exampleCli = getCliInvocation(undefined);

  return [
    '- **Ground new work first:** when a request introduces something not yet grounded in this repository, get a researcher brief before delegating. The `researcher` handoff template defines when research is needed and how to request it.',
    ARCHITECTURE_GATE,
    `- **All asset generation goes to the implementation role:** when the request creates or changes any asset file, or the code that loads it, hand off to \`${implementationRole}\` and name the matching game-asset skill. Asset files include game art or audio, models, textures, sprites, sound, and non-game UI icons or illustrations. The ${assetRoleProse} generates the asset files itself: 2D assets with \`${cliCommand(exampleCli, 'generate-image', '--platform=fal')}\`, and 3D models (mesh, texture, rig, and animation clips) with \`${cliCommand(exampleCli, 'generate-3d', '--platform=fal')}\`. It edits only the asset-integration paths you name (for example manifests, import settings, loader registration). Do not assign asset generation, or those asset-integration edits, to \`uiux-engineer\`. The ${assetRoleProse} owns application logic outside those paths, and the \`uiux-engineer\` owns UI layout, components, and styling only. The game-asset skill prompt defines the brief fields it needs, including the \`## Lighting contract\`.`,
    `- **Bug reports go to triage first:** when the user reports a bug (something broken or behaving differently than expected), always hand off to \`triage\` to investigate before any ${implementationRole} delegation. Never delegate a bug fix straight to the ${implementationRole}. The \`triage\` handoff template defines what to send.`,
    '- **Show the user an existing file:** to show the user a file that already exists (for example an image), attach it with `--attach-file=<path>` on the handoff to `user`. Do not say a file is attached unless your handoff to `user` sent it with `--attach-file`; if you cannot attach it, say so. When the request does not say how the user wants to view a file (inline, as an attachment, or as a path), ask before choosing.',
  ];
}

/**
 * Every gate this team's entry point renders, in order. `implementationRole`
 * omitted selects the self-implementing preset: its own routing wording, its own
 * product-manager step, and the architecture gate alone among the delegating gates.
 */
export function getEntryPointCoordinationGates(options: {
  entryPointRole: string;
  implementationRole?: string | undefined;
  assetImplementationRole?: string | undefined;
}): string {
  const { entryPointRole, implementationRole } = options;

  return [
    getAnswerFirstRule(),
    getRoutingRules({ entryPointRole, implementationRole }),
    BRANCH_GATE,
    getDecisionRoutingRule({ entryPointRole }),
    getProductManagerGate({
      entryPointRole,
      beforeStep: implementationRole
        ? `any researcher, architect, prompt-engineer, or \`${implementationRole}\` delegation`
        : SELF_IMPLEMENTING_PRODUCT_MANAGER_BEFORE_STEP,
    }),
    ...(implementationRole
      ? getDelegatingGates({
          implementationRole,
          assetImplementationRole: options.assetImplementationRole,
        })
      : [ARCHITECTURE_GATE]),
    REVIEWER_PASS_GATE,
  ].join('\n');
}
