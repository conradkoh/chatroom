/**
 * Public-functions integration proof for named agent model presets.
 *
 * Drives `agentModelPresets.listAgentModelPresets`,
 * `getAgentModelPresetApplyPlan`, `writeAgentModelPreset`,
 * `applyAgentModelPreset` and `deleteAgentModelPreset` only. Snapshots and
 * status rows are seeded through `t.run`, exactly as the agent list sees them.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { buildMachineFavoriteScopeKey } from '../../convex/utils/machineFavoriteScopeKey';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

type ChatroomId = Id<'chatroom_rooms'>;
type WorkspaceId = Id<'chatroom_workspaces'>;
type PresetId = Id<'chatroom_agentModelPresets'>;

const TRIO_ROLES = ['coordinator', 'specifier', 'builder'] as const;

interface Seeded {
  sessionId: string;
  userId: Id<'users'>;
  chatroomId: ChatroomId;
  workspaceId: WorkspaceId;
  machineId: string;
}

async function seedTeam(
  id: string,
  teamStructureId: string,
  workingDir = '/repo/trio'
): Promise<Seeded> {
  const { sessionId, userId } = await createTestSession(id);
  const machineId = `machine-${id}`;
  await registerMachineWithDaemon(sessionId as never, machineId);
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId: sessionId as never,
    teamStructureId,
  });
  const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId: sessionId as never,
    chatroomId,
    machineId,
    workingDir,
    hostname: 'test-host',
    registeredBy: 'coordinator',
  });
  return { sessionId, userId, chatroomId, workspaceId, machineId };
}

async function seedTrio(id: string, workingDir = '/repo/trio'): Promise<Seeded> {
  return seedTeam(id, 'trio@1', workingDir);
}

async function seedDuo(id: string, workingDir = '/repo/trio'): Promise<Seeded> {
  return seedTeam(id, 'duo@1', workingDir);
}

async function saveSnapshot(
  seeded: Seeded,
  role: string,
  model = TEST_MODEL_OPENCODE,
  workingDir = '/repo/trio'
): Promise<void> {
  await t.mutation(api.agents.saveConfig, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    workspaceId: seeded.workspaceId,
    role,
    machineId: seeded.machineId,
    agentHarness: 'opencode-sdk',
    model,
    workingDir,
  });
}

async function saveAllTrio(seeded: Seeded, model = TEST_MODEL_OPENCODE): Promise<void> {
  for (const role of TRIO_ROLES) await saveSnapshot(seeded, role, model);
}

async function writePreset(seeded: Seeded, name: string) {
  return t.mutation(api.agentModelPresets.writeAgentModelPreset, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    workspaceId: seeded.workspaceId,
    name,
  });
}

async function editorSeeds(
  seeded: Seeded,
  options: {
    presetId?: PresetId;
    chatroomId?: ChatroomId;
    workspaceId?: WorkspaceId;
    seedFromCurrent?: boolean;
  } = {}
) {
  return t.query(api.agentModelPresets.getAgentModelPresetEditorSeeds, {
    sessionId: seeded.sessionId as never,
    chatroomId: options.chatroomId ?? seeded.chatroomId,
    workspaceId: options.workspaceId ?? seeded.workspaceId,
    ...(options.presetId === undefined ? {} : { presetId: options.presetId }),
    ...(options.seedFromCurrent === undefined ? {} : { seedFromCurrent: options.seedFromCurrent }),
  });
}

type PresetEntryInput = { role: string; agentHarness: string; model: string };

async function writePresetEntries(
  seeded: Seeded,
  name: string,
  entries: readonly PresetEntryInput[] | undefined,
  edit?: { presetId: PresetId; expectedUpdatedAt: number }
) {
  return t.mutation(api.agentModelPresets.writeAgentModelPreset, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    workspaceId: seeded.workspaceId,
    name,
    ...(entries === undefined ? {} : { entries: [...entries] }),
    ...(edit === undefined ? {} : { edit }),
  });
}

async function listPresets(
  seeded: Seeded,
  chatroomId = seeded.chatroomId,
  workspaceId = seeded.workspaceId
) {
  return t.query(api.agentModelPresets.listAgentModelPresets, {
    sessionId: seeded.sessionId as never,
    chatroomId,
    workspaceId,
  });
}

async function previewPreset(seeded: Seeded, presetId: PresetId) {
  return t.query(api.agentModelPresets.getAgentModelPresetApplyPlan, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    workspaceId: seeded.workspaceId,
    presetId,
  });
}

async function applyPreset(
  seeded: Seeded,
  presetId: PresetId,
  expectedTeam: { teamStructureId: string; updatedAt: number },
  expectedPresetUpdatedAt: number
) {
  return t.mutation(api.agentModelPresets.applyAgentModelPreset, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    workspaceId: seeded.workspaceId,
    presetId,
    expectedTeam,
    expectedPresetUpdatedAt,
  });
}

async function deletePreset(seeded: Seeded, presetId: PresetId) {
  return t.mutation(api.agentModelPresets.deleteAgentModelPreset, {
    sessionId: seeded.sessionId as never,
    chatroomId: seeded.chatroomId,
    presetId,
  });
}

async function applyReviewed(seeded: Seeded, presetId: PresetId) {
  const list = await listPresets(seeded);
  const preview = await previewPreset(seeded, presetId);
  if (!list.activeTeam || !preview.preset) throw new Error('missing preview');
  return applyPreset(seeded, presetId, list.activeTeam, preview.preset.updatedAt);
}

async function snapshotFor(seeded: Seeded, role: string) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_requestKey', (q) =>
        q.eq(
          'requestKey',
          `${seeded.chatroomId}:trio@1:${seeded.workspaceId}:${role.toLowerCase()}`
        )
      )
      .first()
  );
}

async function presetRows(seeded: Seeded) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentModelPresets')
      .withIndex('by_user_machine_team', (q) =>
        q.eq('userId', seeded.userId).eq('machineId', seeded.machineId).eq('teamId', 'trio')
      )
      .collect()
  );
}

async function selectionRows(chatroomId: ChatroomId) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentModelPresetSelections')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function seedStatusRow(
  seeded: Seeded,
  role: string,
  status: 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error',
  workspaceId = seeded.workspaceId
): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_agentRoleStatusReadModel', {
      chatroomId: seeded.chatroomId,
      workspaceId,
      role,
      roleKind: 'persistent',
      status,
      machineId: seeded.machineId,
      workingDir: '/repo/trio',
      projectedAt: Date.now(),
      ...(status === 'offline' ? {} : { observedPid: 4242 }),
    })
  );
}

async function inboxCommandCount(
  seeded: Seeded,
  type: 'agent.requestStart' | 'agent.restart' | 'agent.stop'
): Promise<number> {
  return t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) => q.eq('machineId', seeded.machineId))
      .collect();
    return rows.filter((row) => row.command.type === type).length;
  });
}

// ─── R1, R2, R10: scope, save contents and ownership ────────────────────────

describe('agent model presets: scope and save contents', () => {
  test('save omits unconfigured roles and appears in another room on the same machine and team', async () => {
    const seeded = await seedTrio('preset-scope');
    await saveSnapshot(seeded, 'coordinator');
    await saveSnapshot(seeded, 'builder');

    const written = await writePreset(seeded, '  Deep work  ');
    expect(written).toMatchObject({ outcome: 'saved', name: 'Deep work', replaced: false });

    const list = await listPresets(seeded);
    expect(list.activeTeam).toEqual({ teamStructureId: 'trio@1', updatedAt: expect.any(Number) });
    expect(list.presets).toHaveLength(1);
    expect(list.activePreset).toMatchObject({ name: 'Deep work', modified: false });
    expect(list.limits).toEqual({ nameMaxLength: 40, presetLimit: 20 });
    expect(list.hasSavedConfiguration).toBe(true);

    const rows = await presetRows(seeded);
    expect(rows).toHaveLength(1);
    // Only the configured roles, in the team's role order. No machine/workspace.
    expect(rows[0]!.entries.map((entry) => entry.role)).toEqual(['coordinator', 'builder']);
    expect(rows[0]!.entries[0]).toEqual({
      role: 'coordinator',
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
    });

    // Another room on the same machine and team sees the preset but has no selection.
    const secondRoom = await t.mutation(api.chatrooms.create, {
      sessionId: seeded.sessionId as never,
      teamStructureId: 'trio@1',
    });
    const secondWorkspace = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId: seeded.sessionId as never,
      chatroomId: secondRoom,
      machineId: seeded.machineId,
      workingDir: '/repo/trio',
      hostname: 'test-host',
      registeredBy: 'coordinator',
    });
    expect((await listPresets(seeded, secondRoom, secondWorkspace)).activePreset).toBeNull();
    expect(
      (await listPresets(seeded, secondRoom, secondWorkspace)).presets.map((preset) => preset.name)
    ).toEqual(['Deep work']);
  });

  test('a preset owned by another user is invisible and cannot be deleted', async () => {
    const seeded = await seedTrio('preset-owner');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Owner only');
    const presetId = (written as { presetId: PresetId }).presetId;

    const other = await seedTrio('preset-other');
    expect((await listPresets(other)).presets).toEqual([]);
    expect(await deletePreset(other, presetId)).toEqual({ outcome: 'not_found' });
  });

  test('another user cannot preview or apply a preset, even with its current revision', async () => {
    const seeded = await seedTrio('preset-foreign-owner');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Private');
    const presetId = (written as { presetId: PresetId }).presetId;
    const row = await t.run((ctx) => ctx.db.get('chatroom_agentModelPresets', presetId));
    if (!row) throw new Error('missing preset');

    const other = await seedTrio('preset-foreign-viewer');
    await saveAllTrio(other);

    const preview = await previewPreset(other, presetId);
    expect(preview.preset).toBeNull();
    expect(preview.slots).toEqual([]);

    const otherList = await listPresets(other);
    if (!otherList.activeTeam) throw new Error('missing active team');
    const applied = await applyPreset(other, presetId, otherList.activeTeam, row.updatedAt);
    expect(applied).toEqual({ outcome: 'stale_preset' });
  });
});

// ─── R3: names, case-insensitive replace and the 20 limit ───────────────────

describe('agent model presets: names and limits', () => {
  test('rejects empty and 41-character names, and trims before comparing', async () => {
    const seeded = await seedTrio('preset-names');
    await saveAllTrio(seeded);
    expect(await writePreset(seeded, '   ')).toMatchObject({ outcome: 'invalid_name' });
    expect(await writePreset(seeded, 'x'.repeat(41))).toMatchObject({
      outcome: 'invalid_name',
      limits: { nameMaxLength: 40, presetLimit: 20 },
    });
    expect(await presetRows(seeded)).toHaveLength(0);
  });

  test('case-insensitive names replace one row', async () => {
    const seeded = await seedTrio('preset-replace');
    await saveAllTrio(seeded);
    await writePreset(seeded, 'Deep');
    expect(await writePreset(seeded, '  deep  ')).toMatchObject({
      outcome: 'saved',
      replaced: true,
      name: 'deep',
    });
    expect(await presetRows(seeded)).toHaveLength(1);
  });

  test('rejects the 21st preset and leaves 20 rows', async () => {
    const seeded = await seedTrio('preset-limit');
    await saveAllTrio(seeded);
    for (let index = 0; index < 20; index += 1) {
      expect(await writePreset(seeded, `Preset ${index}`)).toMatchObject({ outcome: 'saved' });
    }
    expect(await writePreset(seeded, 'Preset 20')).toMatchObject({
      outcome: 'limit_reached',
      limit: 20,
    });
    expect(await presetRows(seeded)).toHaveLength(20);
  });

  test('rejects save with no_configuration when no role has a snapshot', async () => {
    const seeded = await seedTrio('preset-empty');
    expect(await writePreset(seeded, 'Empty')).toMatchObject({ outcome: 'no_configuration' });
  });
});

// ─── R4: active selection ────────────────────────────────────────────────────

describe('agent model presets: active selection', () => {
  test('save sets the active preset, and two rooms keep different selections', async () => {
    const seeded = await seedTrio('preset-active');
    await saveAllTrio(seeded);
    await writePreset(seeded, 'Preset A');
    expect((await listPresets(seeded)).activePreset).toMatchObject({
      name: 'Preset A',
      modified: false,
    });

    const secondRoom = await t.mutation(api.chatrooms.create, {
      sessionId: seeded.sessionId as never,
      teamStructureId: 'trio@1',
    });
    const secondWorkspace = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId: seeded.sessionId as never,
      chatroomId: secondRoom,
      machineId: seeded.machineId,
      workingDir: '/repo/trio',
      hostname: 'test-host',
      registeredBy: 'coordinator',
    });
    await t.mutation(api.agents.saveConfig, {
      sessionId: seeded.sessionId as never,
      chatroomId: secondRoom,
      workspaceId: secondWorkspace,
      role: 'coordinator',
      machineId: seeded.machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: '/repo/trio',
    });
    const secondWrite = await t.mutation(api.agentModelPresets.writeAgentModelPreset, {
      sessionId: seeded.sessionId as never,
      chatroomId: secondRoom,
      workspaceId: secondWorkspace,
      name: 'Preset B',
    });
    expect(secondWrite).toMatchObject({ outcome: 'saved' });

    expect((await listPresets(seeded)).activePreset?.name).toBe('Preset A');
    expect((await listPresets(seeded, secondRoom, secondWorkspace)).activePreset?.name).toBe(
      'Preset B'
    );
  });
});

// ─── R5: apply outcomes with change-only restarts ────────────────────────────

describe('agent model presets: apply outcomes', () => {
  test('requests one start per changed role regardless of the projection and skips the unchanged role', async () => {
    const seeded = await seedTrio('preset-apply');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Apply me');
    const presetId = (written as { presetId: PresetId }).presetId;

    // Diverge builder (running) and specifier (stopped). Coordinator stays equal.
    await saveSnapshot(seeded, 'builder', 'opencode/other-model');
    await saveSnapshot(seeded, 'specifier', 'opencode/other-model');
    await seedStatusRow(seeded, 'coordinator', 'waiting');
    await seedStatusRow(seeded, 'builder', 'waiting');
    await seedStatusRow(seeded, 'specifier', 'offline');

    const preview = await previewPreset(seeded, presetId);
    expect(preview.preset?.name).toBe('Apply me');
    expect(preview.workspace?.workspaceId).toBe(seeded.workspaceId);
    expect(preview.slots.map((slot) => [slot.role, slot.kind])).toEqual([
      ['coordinator', 'unchanged'],
      ['specifier', 'change'],
      ['builder', 'change'],
    ]);

    const applied = await applyReviewed(seeded, presetId);
    expect(applied.outcome).toBe('complete');
    if (applied.outcome !== 'complete') throw new Error('unreachable');
    expect(applied.slots.map((slot) => [slot.role, slot.outcome])).toEqual([
      ['coordinator', 'unchanged'],
      ['specifier', 'requested'],
      ['builder', 'requested'],
    ]);
    expect(applied.appliedCount).toBe(2);

    // One start action per changed role; the daemon decides no-op or restart.
    expect(await inboxCommandCount(seeded, 'agent.restart')).toBe(0);
    expect(await inboxCommandCount(seeded, 'agent.requestStart')).toBe(2);

    // Saved snapshots now equal the preset; the unchanged role was not rewritten.
    expect((await snapshotFor(seeded, 'builder'))?.model).toBe(TEST_MODEL_OPENCODE);
    expect((await snapshotFor(seeded, 'specifier'))?.model).toBe(TEST_MODEL_OPENCODE);
    expect((await snapshotFor(seeded, 'coordinator'))?.model).toBe(TEST_MODEL_OPENCODE);
  });

  test('a second identical apply reports every role unchanged and writes nothing', async () => {
    const seeded = await seedTrio('preset-apply-idempotent');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Idempotent');
    const presetId = (written as { presetId: PresetId }).presetId;
    await applyReviewed(seeded, presetId);
    const startsBefore = await inboxCommandCount(seeded, 'agent.requestStart');

    const again = await applyReviewed(seeded, presetId);
    if (again.outcome !== 'complete') throw new Error('unreachable');
    expect(again.appliedCount).toBe(0);
    expect(again.slots.every((slot) => slot.outcome === 'unchanged')).toBe(true);
    expect(await inboxCommandCount(seeded, 'agent.requestStart')).toBe(startsBefore);
  });
});

// ─── R6: partial failures with reasons ──────────────────────────────────────

describe('agent model presets: partial failures', () => {
  test('an unavailable model fails alone and its siblings still apply', async () => {
    const seeded = await seedTrio('preset-partial-model');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Partial');
    const presetId = (written as { presetId: PresetId }).presetId;

    // Point one entry at a model this machine's catalogue does not offer.
    await t.run(async (ctx) => {
      const preset = await ctx.db.get('chatroom_agentModelPresets', presetId);
      if (!preset) throw new Error('missing preset');
      await ctx.db.patch('chatroom_agentModelPresets', presetId, {
        entries: preset.entries.map((entry) =>
          entry.role === 'specifier' ? { ...entry, model: 'missing/model' } : entry
        ),
      });
    });
    await saveSnapshot(seeded, 'coordinator', 'opencode/changed');

    const applied = await applyReviewed(seeded, presetId);
    if (applied.outcome !== 'complete') throw new Error('unreachable');
    const byRole = new Map(applied.slots.map((slot) => [slot.role, slot]));
    expect(byRole.get('specifier')).toMatchObject({
      outcome: 'failed',
      reason: { code: 'favourite_model_unavailable' },
    });
    expect(byRole.get('coordinator')).toMatchObject({ outcome: 'requested' });
    expect(byRole.get('builder')).toMatchObject({ outcome: 'unchanged' });
    // The failed role keeps its previous snapshot.
    expect((await snapshotFor(seeded, 'specifier'))?.model).toBe(TEST_MODEL_OPENCODE);
  });

  test('a role outside the active team fails with role_not_in_team', async () => {
    const seeded = await seedTrio('preset-partial-departed');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Departed');
    const presetId = (written as { presetId: PresetId }).presetId;
    await t.run(async (ctx) => {
      const preset = await ctx.db.get('chatroom_agentModelPresets', presetId);
      if (!preset) throw new Error('missing preset');
      await ctx.db.patch('chatroom_agentModelPresets', presetId, {
        entries: [
          ...preset.entries,
          { role: 'departed-role', agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE },
        ],
      });
    });

    const preview = await previewPreset(seeded, presetId);
    expect(preview.slots.find((slot) => slot.role === 'departed-role')).toMatchObject({
      kind: 'failed',
      reason: { code: 'role_not_in_team' },
    });
    const applied = await applyReviewed(seeded, presetId);
    if (applied.outcome !== 'complete') throw new Error('unreachable');
    expect(applied.slots.find((slot) => slot.role === 'departed-role')).toMatchObject({
      outcome: 'failed',
      reason: { code: 'role_not_in_team' },
    });
  });

  test('a custom-agent snapshot fails with custom_agent and is never rewritten', async () => {
    const seeded = await seedTrio('preset-partial-custom');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Custom');
    const presetId = (written as { presetId: PresetId }).presetId;
    const snapshot = await snapshotFor(seeded, 'builder');
    if (!snapshot) throw new Error('missing snapshot');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_agentLastSentLaunchRequests', snapshot._id, { agentType: 'custom' })
    );

    const applied = await applyReviewed(seeded, presetId);
    if (applied.outcome !== 'complete') throw new Error('unreachable');
    expect(applied.slots.find((slot) => slot.role === 'builder')).toMatchObject({
      outcome: 'failed',
      reason: { code: 'custom_agent' },
    });
    expect((await snapshotFor(seeded, 'builder'))?.agentType).toBe('custom');
  });

  test('a pending team stop fails every changed saved role', async () => {
    const seeded = await seedTrio('preset-partial-stop');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Stop pending');
    const presetId = (written as { presetId: PresetId }).presetId;
    await saveSnapshot(seeded, 'builder', 'opencode/other-model');
    await saveSnapshot(seeded, 'specifier', 'opencode/other-model');

    // A real switch leaves the marked stop outstanding.
    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: seeded.sessionId as never,
      chatroomId: seeded.chatroomId,
      teamStructureId: 'duo@1',
    });
    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: seeded.sessionId as never,
      chatroomId: seeded.chatroomId,
      teamStructureId: 'trio@1',
    });

    const applied = await applyReviewed(seeded, presetId);
    if (applied.outcome !== 'complete') throw new Error('unreachable');
    const byRole = new Map(applied.slots.map((slot) => [slot.role, slot]));
    expect(byRole.get('builder')).toMatchObject({
      outcome: 'failed',
      reason: { code: 'team_stop_pending' },
    });
    expect(byRole.get('specifier')).toMatchObject({
      outcome: 'failed',
      reason: { code: 'team_stop_pending' },
    });
    expect(applied.appliedCount).toBe(0);
  });
});

// ─── R7: divergence marker ──────────────────────────────────────────────────

describe('agent model presets: divergence', () => {
  test('a manual preset-role change sets modified, a non-preset role does not, and apply clears it', async () => {
    const seeded = await seedTrio('preset-modified');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Watched');
    const presetId = (written as { presetId: PresetId }).presetId;
    expect((await listPresets(seeded)).activePreset?.modified).toBe(false);

    await saveSnapshot(seeded, 'builder', 'opencode/diverged');
    expect((await listPresets(seeded)).activePreset?.modified).toBe(true);

    const applied = await applyReviewed(seeded, presetId);
    expect(applied.outcome).toBe('complete');
    expect((await listPresets(seeded)).activePreset?.modified).toBe(false);

    // A role outside the preset never sets the marker.
    const partial = await seedTrio('preset-modified-partial');
    await saveSnapshot(partial, 'coordinator');
    await writePreset(partial, 'Partial');
    await saveSnapshot(partial, 'builder', 'opencode/extra');
    expect((await listPresets(partial)).activePreset?.modified).toBe(false);
  });

  test('a preset role with no snapshot in the workspace sets modified', async () => {
    const seeded = await seedTrio('preset-modified-missing');
    await saveAllTrio(seeded);
    await writePreset(seeded, 'Needs snapshot');
    expect((await listPresets(seeded)).activePreset?.modified).toBe(false);

    const snapshot = await snapshotFor(seeded, 'specifier');
    if (!snapshot) throw new Error('missing snapshot');
    await t.run((ctx) => ctx.db.delete('chatroom_agentLastSentLaunchRequests', snapshot._id));
    expect((await listPresets(seeded)).activePreset?.modified).toBe(true);
  });
});

// ─── R8: delete ─────────────────────────────────────────────────────────────

describe('agent model presets: delete', () => {
  test('deleting removes the preset and its selections and keeps every snapshot', async () => {
    const seeded = await seedTrio('preset-delete');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Removable');
    const presetId = (written as { presetId: PresetId }).presetId;
    const before = await snapshotFor(seeded, 'builder');

    expect(await deletePreset(seeded, presetId)).toEqual({ outcome: 'deleted' });
    expect(await deletePreset(seeded, presetId)).toEqual({ outcome: 'not_found' });

    const list = await listPresets(seeded);
    expect(list.presets).toEqual([]);
    expect(list.activePreset).toBeNull();
    expect(await selectionRows(seeded.chatroomId)).toHaveLength(0);
    const after = await snapshotFor(seeded, 'builder');
    expect(after?._id).toBe(before?._id);
    expect(after?.model).toBe(before?.model);
  });
});

// ─── R9: team switch clears the selection and starts nothing ─────────────────

describe('agent model presets: team switch', () => {
  test('a real switch deletes the selection and starts no agent', async () => {
    const seeded = await seedTrio('preset-switch');
    await saveAllTrio(seeded);
    await writePreset(seeded, 'Switching');
    expect(await selectionRows(seeded.chatroomId)).toHaveLength(1);

    const switched = await t.mutation(api.chatrooms.updateTeam, {
      sessionId: seeded.sessionId as never,
      chatroomId: seeded.chatroomId,
      teamStructureId: 'duo@1',
    });
    expect(switched.outcome).toBe('switched');

    expect(await selectionRows(seeded.chatroomId)).toHaveLength(0);
    expect(await inboxCommandCount(seeded, 'agent.requestStart')).toBe(0);
    expect((await listPresets(seeded)).activePreset).toBeNull();
    expect((await listPresets(seeded)).presets).toEqual([]);
  });
});

// ─── R11: stale previews write nothing ──────────────────────────────────────

describe('agent model presets: stale safety', () => {
  test('a team switch between preview and apply returns stale_team with no writes', async () => {
    const seeded = await seedTrio('preset-stale-team');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Stale team');
    const presetId = (written as { presetId: PresetId }).presetId;
    const list = await listPresets(seeded);
    await saveSnapshot(seeded, 'builder', 'opencode/diverged');
    const preview = await previewPreset(seeded, presetId);
    const before = await snapshotFor(seeded, 'builder');

    await t.mutation(api.chatrooms.updateTeam, {
      sessionId: seeded.sessionId as never,
      chatroomId: seeded.chatroomId,
      teamStructureId: 'duo@1',
    });

    const applied = await applyPreset(
      seeded,
      presetId,
      list.activeTeam!,
      preview.preset!.updatedAt
    );
    expect(applied).toMatchObject({ outcome: 'stale_team' });
    const after = await snapshotFor(seeded, 'builder');
    expect(after?._id).toBe(before?._id);
    expect(after?.model).toBe('opencode/diverged');
    expect(await inboxCommandCount(seeded, 'agent.restart')).toBe(0);
  });

  test('a preset replace between preview and apply returns stale_preset with no writes', async () => {
    const seeded = await seedTrio('preset-stale-preset');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Stale preset');
    const presetId = (written as { presetId: PresetId }).presetId;
    const list = await listPresets(seeded);
    await saveSnapshot(seeded, 'builder', 'opencode/diverged');
    const preview = await previewPreset(seeded, presetId);
    const before = await snapshotFor(seeded, 'builder');

    expect(await writePreset(seeded, 'Stale preset')).toMatchObject({ outcome: 'saved' });

    const applied = await applyPreset(
      seeded,
      presetId,
      list.activeTeam!,
      preview.preset!.updatedAt
    );
    expect(applied).toEqual({ outcome: 'stale_preset' });
    const after = await snapshotFor(seeded, 'builder');
    expect(after?._id).toBe(before?._id);
    expect(after?.model).toBe('opencode/diverged');
    expect(await inboxCommandCount(seeded, 'agent.restart')).toBe(0);
  });
});

// ─── Editor seeds ───────────────────────────────────────────────────────────

describe('agent model presets: editor seeds', () => {
  test('create mode seeds current pairs, empty pairs, and machine id', async () => {
    const seeded = await seedTrio('preset-editor-seeds-create');
    await saveSnapshot(seeded, 'coordinator');
    await saveSnapshot(seeded, 'builder', 'opencode/other-model');

    const result = await editorSeeds(seeded);

    expect(result.machineId).toBe(seeded.machineId);
    expect(result.preset).toBeNull();
    expect(result.unavailable).toBeUndefined();
    // One row per remote team role (including optional roles), never `user`.
    expect(result.seeds.map((seed) => seed.role)).not.toContain('user');
    const byRole = new Map(result.seeds.map((seed) => [seed.role, seed] as const));
    expect(byRole.get('coordinator')).toEqual({
      role: 'coordinator',
      agentType: 'remote',
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      optional: false,
    });
    expect(byRole.get('specifier')).toEqual({
      role: 'specifier',
      agentType: 'remote',
      agentHarness: '',
      model: '',
      optional: false,
    });
    expect(byRole.get('builder')).toEqual({
      role: 'builder',
      agentType: 'remote',
      agentHarness: 'opencode-sdk',
      model: 'opencode/other-model',
      optional: false,
    });
    const roles = result.seeds.map((seed) => seed.role);
    expect(roles.indexOf('coordinator')).toBeLessThan(roles.indexOf('specifier'));
    expect(roles.indexOf('specifier')).toBeLessThan(roles.indexOf('builder'));
  });

  test('seed rows carry the optional flag for permanent and optional duo roles', async () => {
    const seeded = await seedDuo('preset-editor-seeds-optional-flag');

    const result = await editorSeeds(seeded);
    const byRole = new Map(result.seeds.map((seed) => [seed.role, seed] as const));

    expect(byRole.get('planner')).toMatchObject({ agentType: 'remote', optional: false });
    expect(byRole.get('builder')).toMatchObject({ agentType: 'remote', optional: false });
    expect(byRole.get('architect')).toMatchObject({
      agentType: 'remote',
      agentHarness: '',
      model: '',
      optional: true,
    });
  });

  test('create mode marks a custom snapshot with an empty pair', async () => {
    const seeded = await seedTrio('preset-editor-seeds-create-custom');
    await saveAllTrio(seeded);
    const snapshot = await snapshotFor(seeded, 'builder');
    if (!snapshot) throw new Error('missing snapshot');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_agentLastSentLaunchRequests', snapshot._id, { agentType: 'custom' })
    );

    const result = await editorSeeds(seeded);

    expect(result.seeds.find((seed) => seed.role === 'builder')).toEqual({
      role: 'builder',
      agentType: 'custom',
      agentHarness: '',
      model: '',
      optional: false,
    });
    expect(result.seeds.find((seed) => seed.role === 'coordinator')).toMatchObject({
      agentType: 'remote',
      model: TEST_MODEL_OPENCODE,
    });
  });

  test('edit mode seeds stored pairs, the preset revision, and empty missing or blank entries', async () => {
    const seeded = await seedTrio('preset-editor-seeds-edit');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Deep work');
    const presetId = (written as { presetId: PresetId }).presetId;
    const rowBefore = (await presetRows(seeded))[0];
    if (!rowBefore) throw new Error('missing preset');
    await t.run(async (ctx) => {
      const preset = await ctx.db.get('chatroom_agentModelPresets', presetId);
      if (!preset) throw new Error('missing preset');
      await ctx.db.patch('chatroom_agentModelPresets', presetId, {
        entries: preset.entries.map((entry) =>
          entry.role === 'coordinator'
            ? { ...entry, model: 'opencode/stored' }
            : entry.role === 'specifier'
              ? { ...entry, model: '   ' }
              : entry
        ),
      });
    });
    // The live snapshot diverges from the stored pair; edit seeds keep the stored pair.
    await saveSnapshot(seeded, 'coordinator', 'opencode/diverged');
    const builder = await snapshotFor(seeded, 'builder');
    if (!builder) throw new Error('missing snapshot');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_agentLastSentLaunchRequests', builder._id, { agentType: 'custom' })
    );

    const result = await editorSeeds(seeded, { presetId });

    expect(result.machineId).toBe(seeded.machineId);
    expect(result.preset).toEqual({
      presetId,
      name: 'Deep work',
      updatedAt: rowBefore.updatedAt,
    });
    const byRole = new Map(result.seeds.map((seed) => [seed.role, seed] as const));
    expect(byRole.get('coordinator')).toEqual({
      role: 'coordinator',
      agentType: 'remote',
      agentHarness: 'opencode-sdk',
      model: 'opencode/stored',
      optional: false,
    });
    expect(byRole.get('specifier')).toEqual({
      role: 'specifier',
      agentType: 'remote',
      agentHarness: '',
      model: '',
      optional: false,
    });
    expect(byRole.get('builder')).toEqual({
      role: 'builder',
      agentType: 'custom',
      agentHarness: '',
      model: '',
      optional: false,
    });

    // An explicit false keeps stored-entry seeding, like an omitted flag.
    const explicit = await editorSeeds(seeded, { presetId, seedFromCurrent: false });
    expect(explicit.seeds.find((seed) => seed.role === 'coordinator')).toMatchObject({
      model: 'opencode/stored',
    });
  });

  test('shortcut edit seeds live pairs and keeps the preset revision', async () => {
    const seeded = await seedTrio('preset-editor-seeds-shortcut');
    await saveSnapshot(seeded, 'coordinator');
    await saveSnapshot(seeded, 'builder');
    const written = await writePreset(seeded, 'Deep work');
    const presetId = (written as { presetId: PresetId }).presetId;
    const rowBefore = (await presetRows(seeded))[0];
    if (!rowBefore) throw new Error('missing preset');
    // Stored entries diverge from the live pairs: coordinator is stored,
    // specifier is stored with no live snapshot.
    await t.run(async (ctx) => {
      const preset = await ctx.db.get('chatroom_agentModelPresets', presetId);
      if (!preset) throw new Error('missing preset');
      await ctx.db.patch('chatroom_agentModelPresets', presetId, {
        entries: [
          ...preset.entries.map((entry) =>
            entry.role === 'coordinator' ? { ...entry, model: 'opencode/stored' } : entry
          ),
          { role: 'specifier', agentHarness: 'opencode-sdk', model: 'opencode/stored-specifier' },
        ],
      });
    });
    await saveSnapshot(seeded, 'coordinator', 'opencode/diverged');
    const builder = await snapshotFor(seeded, 'builder');
    if (!builder) throw new Error('missing snapshot');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_agentLastSentLaunchRequests', builder._id, { agentType: 'custom' })
    );

    const result = await editorSeeds(seeded, { presetId, seedFromCurrent: true });

    expect(result.preset).toEqual({ presetId, name: 'Deep work', updatedAt: rowBefore.updatedAt });
    const byRole = new Map(result.seeds.map((seed) => [seed.role, seed] as const));
    expect(byRole.get('coordinator')).toEqual({
      role: 'coordinator',
      agentType: 'remote',
      agentHarness: 'opencode-sdk',
      model: 'opencode/diverged',
      optional: false,
    });
    expect(byRole.get('specifier')).toEqual({
      role: 'specifier',
      agentType: 'remote',
      agentHarness: '',
      model: '',
      optional: false,
    });
    expect(byRole.get('builder')).toEqual({
      role: 'builder',
      agentType: 'custom',
      agentHarness: '',
      model: '',
      optional: false,
    });
  });

  test('a missing or foreign edited preset returns preset_not_found', async () => {
    const seeded = await seedTrio('preset-editor-seeds-foreign');
    const other = await seedTrio('preset-editor-seeds-foreign-other');
    await saveAllTrio(other);
    const written = await writePreset(other, 'Not yours');
    const presetId = (written as { presetId: PresetId }).presetId;

    const result = await editorSeeds(seeded, { presetId });

    const expected = {
      machineId: null,
      preset: null,
      seeds: [],
      unavailable: { code: 'preset_not_found', message: 'This preset is no longer available.' },
    };
    expect(result).toEqual(expected);
    // The seed source does not bypass the stale-preset check.
    expect(await editorSeeds(seeded, { presetId, seedFromCurrent: true })).toEqual(expected);
  });

  test('a workspace outside the chatroom returns the scope unavailable reason', async () => {
    const seeded = await seedTrio('preset-editor-seeds-scope');
    const other = await seedTrio('preset-editor-seeds-scope-other');

    const result = await editorSeeds(seeded, {
      chatroomId: seeded.chatroomId,
      workspaceId: other.workspaceId,
    });

    expect(result.machineId).toBeNull();
    expect(result.preset).toBeNull();
    expect(result.seeds).toEqual([]);
    expect(result.unavailable?.code).toBe('inactive_workspace');
  });
});

// ─── Explicit entries and edits ─────────────────────────────────────────────

const EXPLICIT_COORDINATOR: PresetEntryInput = {
  role: 'coordinator',
  agentHarness: 'opencode-sdk',
  model: 'explicit/coordinator',
};
const EXPLICIT_BUILDER: PresetEntryInput = {
  role: 'builder',
  agentHarness: 'opencode-sdk',
  model: 'explicit/builder',
};

function explicitEntry(overrides: Partial<PresetEntryInput>): PresetEntryInput {
  return { ...EXPLICIT_COORDINATOR, ...overrides };
}

describe('agent model presets: explicit entries and edits', () => {
  test('saves explicit entries in team order for a subset, ignoring snapshots', async () => {
    const seeded = await seedTrio('preset-explicit-save');
    await saveAllTrio(seeded);

    const written = await writePresetEntries(seeded, 'Explicit', [
      { ...EXPLICIT_BUILDER, role: 'Builder' },
      EXPLICIT_COORDINATOR,
    ]);

    expect(written).toMatchObject({ outcome: 'saved', name: 'Explicit', replaced: false });
    const rows = await presetRows(seeded);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.entries).toEqual([EXPLICIT_COORDINATOR, EXPLICIT_BUILDER]);
    // Creation sets the caller's selection, as the legacy write does.
    expect((await listPresets(seeded)).activePreset).toMatchObject({ name: 'Explicit' });
    expect((await selectionRows(seeded.chatroomId))[0]?.presetId).toBe(rows[0]!._id);
    // Snapshots are neither read into the preset nor rewritten by the save.
    expect((await snapshotFor(seeded, 'coordinator'))?.model).toBe(TEST_MODEL_OPENCODE);
  });

  test('stores the trimmed model for explicit entries', async () => {
    const seeded = await seedTrio('preset-explicit-trim');

    const written = await writePresetEntries(seeded, 'Trimmed', [
      { ...EXPLICIT_COORDINATOR, model: '  explicit/coordinator  ' },
    ]);

    expect(written).toMatchObject({ outcome: 'saved', name: 'Trimmed' });
    expect((await presetRows(seeded))[0]?.entries).toEqual([EXPLICIT_COORDINATOR]);
  });

  test('explicit create with an occupied name replaces that row', async () => {
    const seeded = await seedTrio('preset-explicit-replace');
    const first = await writePresetEntries(seeded, 'Deep', [EXPLICIT_COORDINATOR]);
    const second = await writePresetEntries(seeded, 'deep', [EXPLICIT_BUILDER]);

    expect(first).toMatchObject({ outcome: 'saved', replaced: false });
    expect(second).toMatchObject({ outcome: 'saved', replaced: true });
    const rows = await presetRows(seeded);
    expect(rows).toHaveLength(1);
    expect(rows[0]!._id).toBe(first.outcome === 'saved' ? first.presetId : null);
    expect(rows[0]!.entries).toEqual([EXPLICIT_BUILDER]);
  });

  test('invalid explicit entries return invalid_entries and write nothing', async () => {
    const seeded = await seedTrio('preset-explicit-invalid');
    const cases: { name: string; entries: PresetEntryInput[] }[] = [
      { name: 'empty list', entries: [] },
      { name: 'unknown role', entries: [explicitEntry({ role: 'departed-role' })] },
      { name: 'user role', entries: [explicitEntry({ role: 'user' })] },
      {
        name: 'duplicate role',
        entries: [EXPLICIT_COORDINATOR, explicitEntry({ role: 'Coordinator' })],
      },
      { name: 'unknown harness', entries: [explicitEntry({ agentHarness: 'not-a-harness' })] },
      { name: 'harness not on machine', entries: [explicitEntry({ agentHarness: 'pi-sdk' })] },
      { name: 'empty model', entries: [explicitEntry({ model: '   ' })] },
    ];
    for (const invalid of cases) {
      const result = await writePresetEntries(seeded, 'Bad', invalid.entries);
      expect(result, invalid.name).toMatchObject({ outcome: 'invalid_entries' });
      if (result.outcome === 'invalid_entries') expect(result.message.length).toBeGreaterThan(0);
    }
    expect(await presetRows(seeded)).toHaveLength(0);
    expect(await selectionRows(seeded.chatroomId)).toHaveLength(0);
  });

  test('an explicit entry for a custom-agent role is invalid and writes nothing', async () => {
    const seeded = await seedTrio('preset-explicit-custom');
    await saveAllTrio(seeded);
    const snapshot = await snapshotFor(seeded, 'builder');
    if (!snapshot) throw new Error('missing snapshot');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_agentLastSentLaunchRequests', snapshot._id, { agentType: 'custom' })
    );

    const result = await writePresetEntries(seeded, 'Custom entry', [
      EXPLICIT_COORDINATOR,
      EXPLICIT_BUILDER,
    ]);

    expect(result).toMatchObject({ outcome: 'invalid_entries' });
    expect(await presetRows(seeded)).toHaveLength(0);
  });

  test('edit updates by id, bumps updatedAt, and leaves the selection unchanged', async () => {
    const seeded = await seedTrio('preset-edit-save');
    await saveAllTrio(seeded);
    const alpha = await writePreset(seeded, 'Alpha');
    const alphaId = (alpha as { presetId: PresetId }).presetId;
    const beta = await writePreset(seeded, 'Beta');
    const betaId = (beta as { presetId: PresetId }).presetId;
    const alphaBefore = (await presetRows(seeded)).find((row) => row._id === alphaId);
    if (!alphaBefore) throw new Error('missing Alpha');

    const edited = await writePresetEntries(seeded, 'Alpha', [EXPLICIT_COORDINATOR], {
      presetId: alphaId,
      expectedUpdatedAt: alphaBefore.updatedAt,
    });

    expect(edited).toEqual({ outcome: 'saved', presetId: alphaId, name: 'Alpha', replaced: false });
    const alphaAfter = (await presetRows(seeded)).find((row) => row._id === alphaId);
    expect(alphaAfter?.updatedAt).toBeGreaterThan(alphaBefore.updatedAt);
    expect(alphaAfter?.entries).toEqual([EXPLICIT_COORDINATOR]);
    // The room still selects Beta; an edit never moves the caller's selection.
    expect((await selectionRows(seeded.chatroomId))[0]?.presetId).toBe(betaId);

    // Renaming the selected preset to a free name keeps the selection on that row.
    const betaBefore = (await presetRows(seeded)).find((row) => row._id === betaId);
    if (!betaBefore) throw new Error('missing Beta');
    const renamed = await writePresetEntries(seeded, 'Gamma', [EXPLICIT_BUILDER], {
      presetId: betaId,
      expectedUpdatedAt: betaBefore.updatedAt,
    });
    expect(renamed).toEqual({ outcome: 'saved', presetId: betaId, name: 'Gamma', replaced: false });
    expect((await selectionRows(seeded.chatroomId))[0]?.presetId).toBe(betaId);
    expect((await presetRows(seeded)).map((row) => row.name).sort()).toEqual(['Alpha', 'Gamma']);
  });

  test('an edit with invalid entries writes nothing, including no rename replacement', async () => {
    const seeded = await seedTrio('preset-edit-invalid');
    await saveAllTrio(seeded);
    const alpha = await writePreset(seeded, 'Alpha');
    const alphaId = (alpha as { presetId: PresetId }).presetId;
    await writePreset(seeded, 'Beta');
    const before = await presetRows(seeded);
    const alphaRow = before.find((row) => row._id === alphaId);
    if (!alphaRow) throw new Error('missing Alpha');

    const result = await writePresetEntries(
      seeded,
      'Beta',
      [explicitEntry({ agentHarness: 'not-a-harness' })],
      { presetId: alphaId, expectedUpdatedAt: alphaRow.updatedAt }
    );

    expect(result).toMatchObject({ outcome: 'invalid_entries' });
    expect(await presetRows(seeded)).toEqual(before);
  });

  test('stale, foreign, and deleted edit targets return stale_preset and write nothing', async () => {
    const seeded = await seedTrio('preset-edit-stale');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Alpha');
    const alphaId = (written as { presetId: PresetId }).presetId;
    const before = (await presetRows(seeded))[0];
    if (!before) throw new Error('missing preset');
    const staleMessage =
      'This preset changed since you opened the editor. Close the editor and open the preset again.';

    const stale = await writePresetEntries(seeded, 'Alpha', [EXPLICIT_BUILDER], {
      presetId: alphaId,
      expectedUpdatedAt: before.updatedAt + 999,
    });
    expect(stale).toEqual({ outcome: 'stale_preset', message: staleMessage });

    const other = await seedTrio('preset-edit-stale-other');
    await saveAllTrio(other);
    const foreign = await writePreset(other, 'Foreign');
    const foreignId = (foreign as { presetId: PresetId }).presetId;
    const foreignRow = (await presetRows(other))[0];
    if (!foreignRow) throw new Error('missing foreign preset');
    const foreignAttempt = await writePresetEntries(seeded, 'Foreign', [EXPLICIT_BUILDER], {
      presetId: foreignId,
      expectedUpdatedAt: foreignRow.updatedAt,
    });
    expect(foreignAttempt).toMatchObject({ outcome: 'stale_preset' });
    expect(await presetRows(other)).toHaveLength(1);

    expect(await presetRows(seeded)).toEqual([before]);

    expect(await deletePreset(seeded, alphaId)).toEqual({ outcome: 'deleted' });
    const deletedAttempt = await writePresetEntries(seeded, 'Alpha', [EXPLICIT_BUILDER], {
      presetId: alphaId,
      expectedUpdatedAt: before.updatedAt,
    });
    expect(deletedAttempt).toEqual({ outcome: 'stale_preset', message: staleMessage });
    expect(await presetRows(seeded)).toHaveLength(0);
  });

  test('an edit without entries returns invalid_entries and writes nothing', async () => {
    const seeded = await seedTrio('preset-edit-no-entries');
    await saveAllTrio(seeded);
    const written = await writePreset(seeded, 'Alpha');
    const alphaId = (written as { presetId: PresetId }).presetId;
    const before = (await presetRows(seeded))[0];
    if (!before) throw new Error('missing preset');

    const result = await writePresetEntries(seeded, 'Alpha', undefined, {
      presetId: alphaId,
      expectedUpdatedAt: before.updatedAt,
    });

    expect(result).toEqual({
      outcome: 'invalid_entries',
      message: 'Saving an edit needs the entry list.',
    });
    expect(await presetRows(seeded)).toEqual([before]);
  });

  test('rename to an occupied name replaces that preset and repoints its selections', async () => {
    const seeded = await seedTrio('preset-edit-rename-replace');
    await saveAllTrio(seeded);
    const alpha = await writePreset(seeded, 'Alpha');
    const alphaId = (alpha as { presetId: PresetId }).presetId;
    await writePreset(seeded, 'Beta');
    const alphaBefore = (await presetRows(seeded)).find((row) => row._id === alphaId);
    if (!alphaBefore) throw new Error('missing Alpha');
    // The room selection currently points at Beta.
    expect((await listPresets(seeded)).activePreset?.name).toBe('Beta');

    const edited = await writePresetEntries(seeded, 'Beta', [EXPLICIT_COORDINATOR], {
      presetId: alphaId,
      expectedUpdatedAt: alphaBefore.updatedAt,
    });

    expect(edited).toEqual({ outcome: 'saved', presetId: alphaId, name: 'Beta', replaced: true });
    const rows = await presetRows(seeded);
    expect(rows).toHaveLength(1);
    expect(rows[0]?._id).toBe(alphaId);
    expect(rows[0]?.name).toBe('Beta');
    expect(rows[0]?.entries).toEqual([EXPLICIT_COORDINATOR]);
    expect((await selectionRows(seeded.chatroomId))[0]?.presetId).toBe(alphaId);
    expect((await listPresets(seeded)).activePreset).toMatchObject({
      presetId: alphaId,
      name: 'Beta',
    });
  });

  test('edit succeeds at the preset limit while a new explicit preset is rejected', async () => {
    const seeded = await seedTrio('preset-edit-limit');
    await saveAllTrio(seeded);
    for (let index = 0; index < 20; index += 1) {
      await writePreset(seeded, `Preset ${index}`);
    }
    const first = (await presetRows(seeded)).find((row) => row.name === 'Preset 0');
    if (!first) throw new Error('missing first preset');

    const edited = await writePresetEntries(seeded, 'Preset 0', [EXPLICIT_COORDINATOR], {
      presetId: first._id,
      expectedUpdatedAt: first.updatedAt,
    });
    expect(edited).toMatchObject({ outcome: 'saved', presetId: first._id });

    const created = await writePresetEntries(seeded, 'Preset 20', [EXPLICIT_COORDINATOR]);
    expect(created).toMatchObject({ outcome: 'limit_reached', limit: 20 });
    expect(await presetRows(seeded)).toHaveLength(20);
  });
});

// ─── Isolation: favourites are untouched ───────────────────────────────────

describe('agent model presets: favourites isolation', () => {
  test('save, apply and delete leave the favourite row unchanged', async () => {
    const seeded = await seedTrio('preset-isolation');
    await saveAllTrio(seeded);
    await t.mutation(api.machineConfigFavorites.setMachineConfigFavorites, {
      sessionId: seeded.sessionId as never,
      machineId: seeded.machineId,
      teamRoleKey: buildMachineFavoriteScopeKey('trio', 'builder'),
      favorites: [
        { agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE },
        { agentHarness: 'opencode-sdk', model: 'opencode/second' },
      ],
    });
    const readFavorites = () =>
      t.run((ctx) =>
        ctx.db
          .query('chatroom_machineConfigFavorites')
          .withIndex('by_user_machine_teamRole', (q) =>
            q.eq('userId', seeded.userId).eq('machineId', seeded.machineId)
          )
          .collect()
      );
    const before = await readFavorites();

    const written = await writePreset(seeded, 'Isolated');
    const presetId = (written as { presetId: PresetId }).presetId;
    await applyReviewed(seeded, presetId);
    await deletePreset(seeded, presetId);

    expect(await readFavorites()).toEqual(before);
  });
});
