import type { Locator, Page } from '@playwright/test';
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { expect, test } from '../../fixtures/auth.fixture';
import { getConvexUrl } from '../../support/env';
import { TAG_DOWNSTREAM } from '../../support/tags';

const CANONICAL_TEAMS = [
  {
    teamId: 'duo',
    teamStructureId: 'duo@1',
    roles: [
      'planner',
      'product-manager',
      'architect',
      'prompt-engineer',
      'researcher',
      'triage',
      'reviewer',
      'uiux-engineer',
      'game-asset-designer',
      'verifier',
      'builder',
    ],
    permanentRoles: ['planner', 'builder'],
    ephemeralRoles: [
      'product-manager',
      'architect',
      'prompt-engineer',
      'researcher',
      'triage',
      'reviewer',
      'uiux-engineer',
      'game-asset-designer',
      'verifier',
    ],
    classes: [
      { key: 'coordination', label: 'Coordination', permanent: ['planner'], ephemeral: [] },
      {
        key: 'exploration',
        label: 'Exploration',
        permanent: [],
        ephemeral: ['researcher', 'triage'],
      },
      {
        key: 'planning',
        label: 'Planning',
        permanent: [],
        ephemeral: ['product-manager', 'architect', 'uiux-engineer'],
      },
      { key: 'review', label: 'Review', permanent: [], ephemeral: ['reviewer', 'verifier'] },
      {
        key: 'work',
        label: 'Work',
        permanent: ['builder'],
        ephemeral: ['prompt-engineer', 'game-asset-designer'],
      },
    ],
    expandedOrder: [
      'planner',
      'researcher',
      'triage',
      'product-manager',
      'architect',
      'uiux-engineer',
      'reviewer',
      'verifier',
      'builder',
      'prompt-engineer',
      'game-asset-designer',
    ],
  },
  {
    teamId: 'solo',
    teamStructureId: 'solo@1',
    roles: [
      'solo',
      'product-manager',
      'architect',
      'prompt-engineer',
      'triage',
      'uiux-engineer',
      'verifier',
    ],
    permanentRoles: ['solo'],
    ephemeralRoles: [
      'product-manager',
      'architect',
      'prompt-engineer',
      'triage',
      'uiux-engineer',
      'verifier',
    ],
    classes: [
      { key: 'exploration', label: 'Exploration', permanent: [], ephemeral: ['triage'] },
      {
        key: 'planning',
        label: 'Planning',
        permanent: [],
        ephemeral: ['product-manager', 'architect', 'uiux-engineer'],
      },
      { key: 'review', label: 'Review', permanent: [], ephemeral: ['verifier'] },
      {
        key: 'work',
        label: 'Work',
        permanent: ['solo'],
        ephemeral: ['prompt-engineer'],
      },
    ],
    expandedOrder: [
      'triage',
      'product-manager',
      'architect',
      'uiux-engineer',
      'verifier',
      'solo',
      'prompt-engineer',
    ],
  },
  {
    teamId: 'trio',
    teamStructureId: 'trio@1',
    roles: [
      'coordinator',
      'product-manager',
      'architect',
      'prompt-engineer',
      'researcher',
      'triage',
      'reviewer',
      'uiux-engineer',
      'game-asset-designer',
      'verifier',
      'specifier',
      'builder',
    ],
    permanentRoles: ['coordinator', 'specifier', 'builder'],
    ephemeralRoles: [
      'product-manager',
      'architect',
      'prompt-engineer',
      'researcher',
      'triage',
      'reviewer',
      'uiux-engineer',
      'game-asset-designer',
      'verifier',
    ],
    classes: [
      {
        key: 'coordination',
        label: 'Coordination',
        permanent: ['coordinator', 'specifier'],
        ephemeral: [],
      },
      {
        key: 'exploration',
        label: 'Exploration',
        permanent: [],
        ephemeral: ['researcher', 'triage'],
      },
      {
        key: 'planning',
        label: 'Planning',
        permanent: [],
        ephemeral: ['product-manager', 'architect', 'uiux-engineer'],
      },
      { key: 'review', label: 'Review', permanent: [], ephemeral: ['reviewer', 'verifier'] },
      {
        key: 'work',
        label: 'Work',
        permanent: ['builder'],
        ephemeral: ['prompt-engineer', 'game-asset-designer'],
      },
    ],
    expandedOrder: [
      'coordinator',
      'specifier',
      'researcher',
      'triage',
      'product-manager',
      'architect',
      'uiux-engineer',
      'reviewer',
      'verifier',
      'builder',
      'prompt-engineer',
      'game-asset-designer',
    ],
  },
] as const;

type CanonicalTeam = (typeof CANONICAL_TEAMS)[number];

function agentsSection(page: Page) {
  return page.getByText(/^Agents \(\d+\)$/).locator('xpath=ancestor::section[1]');
}

function offlineRoleButtons(section: Locator) {
  return section.getByRole('button', {
    name: /^[\w-]+: OFFLINE\. Click to configure\.$/,
  });
}

function classSection(section: Locator, key: string) {
  return section.getByTestId(`agent-class-${key}`);
}

function classToggle(section: Locator, key: string) {
  return classSection(section, key).getByTestId('ephemeral-agent-group-toggle');
}

function roleOrder(section: Locator) {
  return offlineRoleButtons(section).evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute('aria-label')?.split(':')[0])
  );
}

async function dismissSetupWorkspace(page: Page): Promise<void> {
  const setupWorkspaceDialog = page.getByRole('dialog');
  await expect(
    setupWorkspaceDialog.getByRole('heading', { name: 'Setup Workspace' })
  ).toBeVisible();
  await setupWorkspaceDialog.getByRole('button', { name: 'Close' }).click();
  await expect(setupWorkspaceDialog).toHaveCount(0);
}

/** Below `md` the agent panel is an off-canvas overlay; open it from the header menu. */
async function showAgentSidebarOnMobile(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Chatroom: .*\. Open menu$/ }).click();
  await page.getByRole('menuitem', { name: 'Show Agent Sidebar' }).click();
  // The panel slides in; wait until it is fully on screen before measuring it.
  await expect(page.getByTestId('agent-sidebar')).toBeInViewport({ ratio: 1 });
}

async function assertCollapsedSidebar(section: Locator, team: CanonicalTeam): Promise<void> {
  await expect(section.getByText(`Agents (${team.roles.length})`, { exact: true })).toBeVisible();

  // One label per non-empty class, in class order.
  expect(await section.getByTestId(/^agent-class-header-/).allTextContents()).toEqual(
    team.classes.map(({ label }) => label)
  );

  // Collapsed: only permanent rows are role buttons, in class order.
  expect(await roleOrder(section)).toEqual(team.classes.flatMap(({ permanent }) => [...permanent]));

  for (const { key, permanent, ephemeral } of team.classes) {
    const scoped = classSection(section, key);
    await expect(scoped).toHaveCount(1);
    await expect(offlineRoleButtons(scoped)).toHaveCount(permanent.length);
    if (ephemeral.length === 0) {
      // The dead-control rule: nothing collapsed, so no disclosure at all.
      await expect(scoped.getByTestId('ephemeral-agent-group-toggle')).toHaveCount(0);
      continue;
    }
    const n = ephemeral.length;
    await expect(scoped.getByText(`Ephemeral (${n})`, { exact: true })).toBeVisible();
    await expect(scoped.getByText('0 online', { exact: true })).toBeVisible();
    await expect(scoped.getByText(`${n} offline`, { exact: true })).toBeVisible();
    await expect(scoped.getByText('0 errored', { exact: true })).toBeVisible();
    const toggle = classToggle(section, key);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(await toggle.getAttribute('aria-controls')).toBeNull();
    await expect(toggle).toHaveAccessibleName(
      `Ephemeral (${n}): 0 online, ${n} offline, 0 errored. Show group.`
    );
    await expect(scoped.getByTestId('ephemeral-agent-group-body')).toHaveCount(0);
  }
}

async function expandAllClasses(section: Locator, team: CanonicalTeam): Promise<void> {
  for (const { key, ephemeral } of team.classes) {
    if (ephemeral.length === 0) continue;
    const toggle = classToggle(section, key);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle).toHaveAccessibleName(
      `Ephemeral (${ephemeral.length}): 0 online, ${ephemeral.length} offline, 0 errored. Hide group.`
    );
    // aria-controls must point at the rendered body. Resolve it by id, not by a CSS selector.
    const bodyTestId = await toggle.evaluate((el) =>
      document.getElementById(el.getAttribute('aria-controls') ?? '')?.getAttribute('data-testid')
    );
    expect(bodyTestId).toBe('ephemeral-agent-group-body');
  }
}

async function collapseAllClasses(section: Locator, team: CanonicalTeam): Promise<void> {
  for (const { key, ephemeral } of team.classes) {
    if (ephemeral.length === 0) continue;
    const toggle = classToggle(section, key);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(classSection(section, key).getByTestId('ephemeral-agent-group-body')).toHaveCount(
      0
    );
  }
}

async function assertExpandedRoleOrder(section: Locator, team: CanonicalTeam): Promise<void> {
  await expect(offlineRoleButtons(section)).toHaveCount(team.roles.length);
  expect(await roleOrder(section)).toEqual([...team.expandedOrder]);
  for (const role of team.expandedOrder) {
    await expect(
      section.getByRole('button', { name: `${role}: OFFLINE. Click to configure.`, exact: true })
    ).toBeVisible();
  }
}

async function assertSidebarRoles(page: Page, team: CanonicalTeam): Promise<void> {
  const section = agentsSection(page);
  await assertCollapsedSidebar(section, team);
  await expect(section.getByText(/View More/i)).toHaveCount(0);
  await expect(section.getByRole('button', { name: /^enhancer:/i })).toHaveCount(0);
}

async function verifyBackendStructure(
  client: ConvexHttpClient,
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  team: CanonicalTeam
): Promise<void> {
  const structure = await client.query(api.chatrooms.getTeamStructureForChatroom, {
    sessionId,
    chatroomId,
  });
  expect(structure).not.toBeNull();
  if (!structure) throw new Error(`No active structure for ${team.teamId}`);

  const statuses = await client.query(api.agents.listStatus, {
    sessionId,
    chatroomId,
  });
  expect(structure.teamId).toBe(team.teamId);
  expect(structure.teamStructureId).toBe(team.teamStructureId);
  expect(structure.roles.map(({ role }) => role)).toEqual(team.roles);
  expect(
    structure.roles.filter(({ lifecycle }) => lifecycle === 'permanent').map(({ role }) => role)
  ).toEqual(team.permanentRoles);
  expect(
    structure.roles.filter(({ lifecycle }) => lifecycle === 'ephemeral').map(({ role }) => role)
  ).toEqual(team.ephemeralRoles);
  expect(statuses.map(({ role }) => role)).toEqual(team.roles);
  expect(statuses.every(({ status }) => status === 'offline')).toBe(true);
  expect(
    statuses.filter(({ roleKind }) => roleKind === 'persistent').map(({ role }) => role)
  ).toEqual(team.permanentRoles);
  expect(
    statuses.filter(({ roleKind }) => roleKind === 'ephemeral').map(({ role }) => role)
  ).toEqual(team.ephemeralRoles);
}

test.describe('Right sidebar scrolls as a single container', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 800 } });

  test('keeps the full task list reachable at a short viewport', async ({
    authenticatedPage: page,
  }) => {
    const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
    expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
    const sessionId = rawSessionId as SessionId;
    const client = new ConvexHttpClient(getConvexUrl());
    const chatroomId = await client.mutation(api.chatrooms.create, {
      sessionId,
      teamStructureId: 'duo@1',
    });

    await page.goto(`/app/chatroom?id=${chatroomId}`);
    await dismissSetupWorkspace(page);

    // The collapsed class disclosures leave the sidebar shorter than this viewport.
    // Expand every one so the sidebar carries its full row density and must scroll.
    for (const { key, ephemeral } of CANONICAL_TEAMS[0].classes) {
      if (ephemeral.length === 0) continue;
      const toggle = classToggle(agentsSection(page), key);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    }

    const sidebar = page.getByTestId('agent-sidebar');
    await expect(sidebar).toBeVisible();

    // 1. The sidebar is the single scroll container and its content overflows it.
    const scrollInfo = await sidebar.evaluate((el) => ({
      overflowY: getComputedStyle(el).overflowY,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(scrollInfo.overflowY).toBe('auto');
    expect(scrollInfo.scrollHeight).toBeGreaterThan(scrollInfo.clientHeight);

    // 2. Agent rows do not squeeze the Current section header to zero height.
    const currentHeader = sidebar.getByText(/^Current \(\d+\)$/);
    await expect(currentHeader).toBeVisible();
    const currentBox = await currentHeader.boundingBox();
    expect(currentBox).not.toBeNull();
    expect(currentBox?.height ?? 0).toBeGreaterThan(0);

    // 3. Scrolling the sidebar to the bottom makes the Backlog header reachable
    // while the Agents header scrolls off the top of the viewport.
    await sidebar.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const innerHeight = await page.evaluate(() => window.innerHeight);

    const backlogHeader = sidebar.getByText(/^Backlog \(\d+\)$/);
    const backlogBox = await backlogHeader.boundingBox();
    expect(backlogBox).not.toBeNull();
    expect(backlogBox?.y ?? -1).toBeGreaterThanOrEqual(0);
    expect((backlogBox?.y ?? 0) + (backlogBox?.height ?? 0)).toBeLessThanOrEqual(innerHeight);

    const agentsHeader = sidebar.getByText(/^Agents \(\d+\)$/);
    const agentsBox = await agentsHeader.boundingBox();
    expect(agentsBox).not.toBeNull();
    expect(agentsBox?.y ?? 0).toBeLessThan(0);

    // 4. The WorkQueue no longer nests its own scroll area.
    const workQueueRoot = backlogHeader.locator(
      'xpath=ancestor::section[1]/parent::div/parent::div'
    );
    const nestedScrollContainers = await workQueueRoot.evaluate(
      (root) =>
        Array.from(root.querySelectorAll<HTMLElement>('*')).filter((el) => {
          const overflowY = getComputedStyle(el).overflowY;
          return overflowY === 'auto' || overflowY === 'scroll';
        }).length
    );
    expect(nestedScrollContainers).toBe(0);
  });
});

test.describe('Builtin agent sidebar', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  for (const team of CANONICAL_TEAMS) {
    test(`shows every ${team.teamId} role offline without workspace configuration`, async ({
      authenticatedPage: page,
    }) => {
      const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
      expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
      const sessionId = rawSessionId as SessionId;
      const client = new ConvexHttpClient(getConvexUrl());
      const chatroomId = await client.mutation(api.chatrooms.create, {
        sessionId,
        teamStructureId: team.teamStructureId,
      });

      expect(
        await client.query(api.agents.listLastSentLaunchRequests, { sessionId, chatroomId })
      ).toEqual([]);
      await verifyBackendStructure(client, sessionId, chatroomId, team);

      await page.goto(`/app/chatroom?id=${chatroomId}`);
      await dismissSetupWorkspace(page);
      await assertSidebarRoles(page, team);

      // Ephemeral agents are collapsed on a fresh load; expanding reveals them in class order.
      await expandAllClasses(agentsSection(page), team);
      await assertExpandedRoleOrder(agentsSection(page), team);

      // Expansion is in-session only: toggling writes no browser storage key.
      expect(
        await page.evaluate(() =>
          Object.keys(localStorage).filter((key) => key.includes('ephemeralAgentsExpanded'))
        )
      ).toEqual([]);

      await page.getByTestId('agent-sidebar-row-triage').click();
      const configModal = page.getByTestId('agent-config-modal');
      await expect(configModal).toBeVisible();
      await expect(page.getByTestId('agent-config-modal-role')).toHaveText('triage');
      await configModal.getByRole('button', { name: 'Close' }).click();
      await expect(configModal).toHaveCount(0);

      expect(
        await client.query(api.agents.listLastSentLaunchRequests, { sessionId, chatroomId })
      ).toEqual([]);

      // Expansion never survives a reload: every class comes back collapsed.
      await page.reload();
      await dismissSetupWorkspace(page);
      await assertSidebarRoles(page, team);

      // The disclosures still expand and collapse in-session after the reload.
      await expandAllClasses(agentsSection(page), team);
      await assertExpandedRoleOrder(agentsSection(page), team);
      await collapseAllClasses(agentsSection(page), team);

      await verifyBackendStructure(client, sessionId, chatroomId, team);
      expect(
        await client.query(api.agents.listLastSentLaunchRequests, { sessionId, chatroomId })
      ).toEqual([]);
    });
  }
});

test.describe('Builtin agent sidebar at 390px', { tag: [TAG_DOWNSTREAM] }, () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('shows the five class labels without overflowing horizontally', async ({
    authenticatedPage: page,
  }) => {
    const team = CANONICAL_TEAMS[0];
    const rawSessionId = await page.evaluate(() => localStorage.getItem('sessionId'));
    expect(rawSessionId, 'anonymous login should persist a session').toBeTruthy();
    const sessionId = rawSessionId as SessionId;
    const client = new ConvexHttpClient(getConvexUrl());
    const chatroomId = await client.mutation(api.chatrooms.create, {
      sessionId,
      teamStructureId: team.teamStructureId,
    });

    await page.goto(`/app/chatroom?id=${chatroomId}`);
    await dismissSetupWorkspace(page);
    await showAgentSidebarOnMobile(page);

    const sidebar = page.getByTestId('agent-sidebar');
    const section = agentsSection(page);

    // The five class labels, in class order, and no other label.
    expect(await section.getByTestId(/^agent-class-header-/).allTextContents()).toEqual(
      team.classes.map(({ label }) => label)
    );

    for (const { key } of team.classes) {
      const header = section.getByTestId(`agent-class-header-${key}`);
      await expect(header).toBeVisible();
      // A label that wraps onto a second line at 390px fails here.
      expect(
        await header.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length;
        })
      ).toBe(1);
      // A label wider than its container (clipped with an ellipsis) fails here.
      expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }

    // The panel itself must not need horizontal scrolling at 390px.
    expect(await sidebar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  });
});
