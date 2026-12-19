// fallow-ignore-file code-duplication complexity
/**
 * End-to-end proof for the same-machine local handoff wake (Phase P2).
 *
 * Run against a disposable Convex deployment with the CLI built:
 *   CHATROOM_CONVEX_URL=http://127.0.0.1:3220 pnpm --filter chatroom-cli proof:local-handoff-wake
 *
 * Prerequisites: a live Convex deployment with this repository's backend pushed,
 * the `opencode` CLI on PATH, and no other daemon sharing that exact URL (the
 * daemon start path reaps same-URL daemon processes). The proof uses a temporary
 * HOME, a fake local OpenAI-compatible model server, and a disposable daemon, so
 * it never touches the developer's login, machine identity or real models.
 *
 * It proves both phases with real `messages.handoff` and real daemon delivery:
 * - flag on: the local wake delivers the target task once
 *   (`local-wake delivered=<taskId>` and `source=handoff`), a later status-feed
 *   emit is deduplicated, and there is still exactly one delivery receipt;
 * - flag off: no local wake runs, the placement-derived status feed delivers
 *   the target task once (`source=feed-changed`), and there is exactly one
 *   delivery receipt.
 */

import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { api } from '@workspace/backend/convex/_generated/api.js';
import { ConvexHttpClient } from 'convex/browser';

const cliRoot = join(import.meta.dir, '..');
const backendDir = join(cliRoot, '..', '..', 'services', 'backend');
const cliEntry = join(cliRoot, 'dist', 'index.js');

function resolveNodeBinary(): string {
  const configured = process.env['CHATROOM_NODE_BIN'];
  if (configured !== undefined && configured.length > 0) return configured;
  const result = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' });
  const resolved = result.stdout?.trim();
  return result.status === 0 && resolved !== undefined && resolved.length > 0 ? resolved : 'node';
}
const nodeBinary = resolveNodeBinary();

function resolveConvexUrl(): string {
  const configured = process.env['CHATROOM_CONVEX_URL'] ?? process.env['CONVEX_URL'];
  if (configured !== undefined && configured.trim().length > 0) {
    const url = new URL(configured.trim());
    return `http://${url.host}`;
  }
  const configPath = join(backendDir, '.convex', 'local', 'default', 'config.json');
  assert(existsSync(configPath), `CHATROOM_CONVEX_URL is unset and ${configPath} is missing`);
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
    ports?: { cloud?: number };
  };
  const port = config.ports?.cloud;
  assert(typeof port === 'number' && port > 0, 'the local Convex config has no cloud port');
  return `http://127.0.0.1:${port}`;
}

function ensureCliBuild(): void {
  console.log('Building the CLI bundle...');
  const built = spawnSync('bun', ['run', 'build'], { cwd: cliRoot, stdio: 'inherit' });
  assert(built.status === 0, 'CLI build failed');
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncate(text: string, limit = 4_000): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

async function findFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert(port > 0, 'could not allocate a free port');
  return port;
}

interface FakeLlm {
  readonly port: number;
  readonly calls: () => number;
  close(): void;
}

/**
 * Minimal OpenAI-compatible streaming server. It holds real agent turns open
 * after the first delta so the fake agent does not end its turn and trigger an
 * unrelated uncovered-turn redelivery; delivery is confirmed by the receipt.
 */
async function startFakeLlm(): Promise<FakeLlm> {
  let calls = 0;
  const held = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      if (request.method === 'GET' && request.url?.startsWith('/v1/models')) {
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({
            object: 'list',
            data: [{ id: 'echo', object: 'model', created: 1, owned_by: 'local' }],
          })
        );
        return;
      }
      if (request.method !== 'POST' || !request.url?.includes('/chat/completions')) {
        response.statusCode = 404;
        response.end('not found');
        return;
      }
      calls += 1;
      const parsed = JSON.parse(body) as {
        model?: string;
        stream?: boolean;
        messages?: { content?: unknown }[];
      };
      const model = parsed.model ?? 'echo';
      const id = `chatcmpl-${calls}`;
      const systemText = (parsed.messages ?? [])
        .map((message) => (typeof message.content === 'string' ? message.content : ''))
        .join('\n');
      const isAgentTurn = systemText.includes('You are an AI agent running in OpenCode');
      if (parsed.stream) {
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        const send = (payload: unknown) => {
          response.write(`data: ${JSON.stringify(payload)}\n\n`);
        };
        send({
          id,
          object: 'chat.completion.chunk',
          created: 1,
          model,
          choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }],
        });
        if (isAgentTurn) {
          held.add(response);
          response.on('close', () => held.delete(response));
          return;
        }
        send({
          id,
          object: 'chat.completion.chunk',
          created: 1,
          model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        });
        response.write('data: [DONE]\n\n');
        response.end();
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          id,
          object: 'chat.completion',
          created: 1,
          model,
          choices: [
            { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  assert(port > 0, 'fake LLM did not bind a port');
  return {
    port,
    calls: () => calls,
    close: () => {
      for (const response of held) response.destroy();
      held.clear();
      server.close();
    },
  };
}

interface PhaseSummary {
  readonly phase: 'on' | 'off';
  readonly machineId: string;
  readonly chatroomId: string;
  readonly builderTaskId: string;
  readonly builderReceiptCount: number;
  readonly builderInboxEvents: { eventType: string; status: string; taskStatus?: string }[];
  readonly wakeLines: string[];
  readonly triggerLines: string[];
  readonly llmCalls: number;
  readonly daemonLogPath: string;
}

interface DaemonLogSnapshot {
  readonly text: string;
}

async function readLog(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return '';
  }
}

async function waitFor<T>(
  deadlineMs: number,
  intervalMs: number,
  probe: () => Promise<T | undefined> | T | undefined,
  label: string
): Promise<T> {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== undefined) return value;
    await delay(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

interface SessionAuth {
  readonly sessionId: string;
}

async function createCliSession(
  client: ConvexHttpClient,
  phase: 'on' | 'off'
): Promise<SessionAuth> {
  const webSessionId = `lw-web-${phase}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await client.mutation(api.auth.loginAnon, { sessionId: webSessionId as never });
  const request = await client.mutation(api.cliAuth.createAuthRequest, {
    deviceName: `lw-proof-${phase}`,
  });
  const approved = await client.mutation(api.cliAuth.approveAuthRequest, {
    requestId: request.requestId,
    sessionId: webSessionId as never,
  });
  assert(approved.success, `approveAuthRequest failed: ${approved.error}`);
  const status = await client.query(api.cliAuth.getAuthRequestStatus, {
    requestId: request.requestId,
  });
  assert(status.status === 'approved', `auth request status is ${status.status}`);
  return { sessionId: status.sessionId };
}

interface DebugSnapshot {
  readonly models: {
    readonly chatroom_tasks: {
      readonly rows: {
        _id: string;
        _creationTime: number;
        assignedTo?: string;
        status: string;
      }[];
    };
    readonly chatroomWorkspaceTaskInbox: {
      readonly rows: {
        taskId: string;
        eventType: string;
        status: string;
        task?: { status?: string };
      }[];
    };
    readonly chatroom_taskDeliveryReceipts: {
      readonly rows: { taskId: string; role: string; deliveryKind: string }[];
    };
  };
}

async function runPhase(
  flagOn: boolean,
  convexUrl: string,
  client: ConvexHttpClient
): Promise<PhaseSummary> {
  const phase = flagOn ? 'on' : 'off';
  const root = await mkdtemp(join(tmpdir(), `chatroom-lw-proof-${phase}-`));
  const home = join(root, 'home');
  const work = join(root, 'work');
  const daemonLogPath = join(root, 'daemon.log');
  const llm = await startFakeLlm();
  const webPort = await findFreePort();
  let daemonPid: number | undefined;
  try {
    await mkdir(join(home, '.config', 'opencode'), { recursive: true });
    await mkdir(join(home, '.chatroom'), { recursive: true });
    await mkdir(work, { recursive: true });
    await writeFile(
      join(home, '.config', 'opencode', 'opencode.jsonc'),
      JSON.stringify(
        {
          $schema: 'https://opencode.ai/config.json',
          provider: {
            local: {
              npm: '@ai-sdk/openai-compatible',
              name: 'Local',
              options: {
                baseURL: `http://127.0.0.1:${llm.port}/v1`,
                apiKey: 'local-key',
              },
              models: { echo: { name: 'Echo', limit: { context: 100_000, output: 1_000 } } },
            },
          },
        },
        null,
        2
      )
    );

    const { sessionId } = await createCliSession(client, phase);
    const auth = {
      version: 2,
      sessions: { [convexUrl]: { sessionId, createdAt: new Date().toISOString() } },
    };
    await writeFile(
      join(home, '.chatroom', 'auth.jsonc'),
      `// temporary proof session\n${JSON.stringify(auth, null, 2)}\n`,
      { mode: 0o600 }
    );

    const nodeDir = join(nodeBinary, '..');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      PATH: `${nodeDir}:${process.env['PATH'] ?? ''}`,
      CHATROOM_CONVEX_URL: convexUrl,
      CHATROOM_LOCAL_WEB_PORT: String(webPort),
    };
    delete env['CHATROOM_LOCAL_HANDOFF_WAKE'];
    if (flagOn) env['CHATROOM_LOCAL_HANDOFF_WAKE'] = '1';

    const outFd = openSync(daemonLogPath, 'a');
    const daemon = spawn(nodeBinary, [cliEntry, 'machine', 'daemon', 'start'], {
      cwd: work,
      env,
      stdio: ['ignore', outFd, outFd],
      detached: true,
    });
    closeSync(outFd);
    daemonPid = daemon.pid;
    assert(daemonPid !== undefined && daemonPid > 0, 'daemon did not start');

    const machineConfigPath = join(home, '.chatroom', 'machine.json');
    const machineId = await waitFor(
      60_000,
      250,
      async () => {
        if (!existsSync(machineConfigPath)) return undefined;
        const config = JSON.parse(await readFile(machineConfigPath, 'utf8')) as {
          machines?: Record<string, { machineId?: string }>;
        };
        return config.machines?.[convexUrl]?.machineId;
      },
      'machine registration'
    );
    await waitFor(
      60_000,
      250,
      async () => ((await readLog(daemonLogPath)).includes('Local web UI') ? true : undefined),
      'daemon local web UI'
    );
    console.log(`[proof ${phase}] daemon machineId=${machineId}`);

    const created = (await client.mutation(api.chatrooms.create, {
      sessionId: sessionId as never,
      teamStructureId: 'duo@1',
    })) as { chatroomId?: string } | string;
    const chatroomId = typeof created === 'string' ? created : created.chatroomId;
    assert(typeof chatroomId === 'string', `unexpected chatroom result ${JSON.stringify(created)}`);
    const sid = sessionId as never;
    const cid = chatroomId as never;
    const workspaceId = await client.mutation(api.workspaces.registerWorkspace, {
      sessionId: sid,
      chatroomId: cid,
      machineId,
      workingDir: work,
      hostname: 'lw-proof-host',
      registeredBy: 'planner',
    });
    await client.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
      sessionId: sid,
      chatroomId: cid,
      workspaceId,
    });
    for (const role of ['planner', 'builder']) {
      await client.mutation(api.agents.saveConfig, {
        sessionId: sid,
        chatroomId: cid,
        workspaceId,
        role,
        machineId,
        agentHarness: 'opencode-sdk',
        model: 'local/echo',
        workingDir: work,
      });
    }
    await delay(500);
    for (const role of ['planner', 'builder']) {
      await client.mutation(api.agents.requestStart, {
        sessionId: sid,
        chatroomId: cid,
        workspaceId,
        machineId,
        role,
        agentHarness: 'opencode-sdk',
        model: 'local/echo',
        workingDir: work,
      });
    }
    await waitFor(
      60_000,
      500,
      async () => {
        const statuses = (await client.query(api.agents.listStatus, {
          sessionId: sid,
          chatroomId: cid,
        })) as { role: string; isRunning: boolean; error?: string | null }[];
        const running = statuses.filter(
          (status) => ['planner', 'builder'].includes(status.role) && status.isRunning
        );
        return running.length === 2 ? true : undefined;
      },
      'planner and builder agents running'
    ).catch(async (error: unknown) => {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nDaemon log:\n${truncate(await readLog(daemonLogPath))}`
      );
    });

    await client.mutation(api.messages.sendMessage, {
      sessionId: sid,
      chatroomId: cid,
      senderRole: 'user',
      content: 'start planner work for local wake proof',
      type: 'message',
    });
    await delay(1_000);

    const handoff = spawnSync(
      nodeBinary,
      [cliEntry, 'handoff', `--chatroom-id=${chatroomId}`, '--role=planner', '--next-role=builder'],
      {
        cwd: work,
        env,
        input: '---MESSAGE---\n## Summary\nLocal wake disposable daemon proof handoff.\n',
        encoding: 'utf8',
        timeout: 30_000,
      }
    );
    assert(
      handoff.status === 0,
      `handoff exited ${String(handoff.status)}\nstdout:\n${truncate(handoff.stdout ?? '')}\nstderr:\n${truncate(handoff.stderr ?? '')}\nDaemon log:\n${truncate(await readLog(daemonLogPath))}`
    );

    const target = await waitFor(
      45_000,
      500,
      async () => {
        const snapshot = (await client.query(api.daemon.chatroom.debug, {
          sessionId: sid,
          machineId,
          chatroomId: cid,
          limit: 100,
        })) as DebugSnapshot;
        const builderTask = snapshot.models.chatroom_tasks.rows
          .filter((row) => row.assignedTo?.toLowerCase() === 'builder')
          .sort((left, right) => right._creationTime - left._creationTime)[0];
        if (!builderTask) return undefined;
        const receipts = snapshot.models.chatroom_taskDeliveryReceipts.rows.filter(
          (row) => row.taskId === builderTask._id
        );
        return receipts.length >= 1 ? builderTask : undefined;
      },
      'target builder delivery'
    ).catch(async (error: unknown) => {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nDaemon log:\n${truncate(await readLog(daemonLogPath))}`
      );
    });

    // Give delayed status-feed updates time to process before checking for duplicates.
    await delay(5_000);
    const snapshot = (await client.query(api.daemon.chatroom.debug, {
      sessionId: sid,
      machineId,
      chatroomId: cid,
      limit: 100,
    })) as DebugSnapshot;
    const builderReceipts = snapshot.models.chatroom_taskDeliveryReceipts.rows.filter(
      (row) => row.taskId === target._id
    );
    const builderInboxEvents = snapshot.models.chatroomWorkspaceTaskInbox.rows.filter(
      (row) => row.taskId === target._id
    );
    const log: DaemonLogSnapshot = { text: await readLog(daemonLogPath) };
    const wakeLines = log.text.split('\n').filter((line) => line.includes('local-wake'));
    const triggerLines = log.text
      .split('\n')
      .filter(
        (line) =>
          line.includes('[NativeDelivery:trigger]') && line.includes(`builder@${chatroomId}`)
      );
    const summary: PhaseSummary = {
      phase,
      machineId,
      chatroomId,
      builderTaskId: target._id,
      builderReceiptCount: builderReceipts.length,
      builderInboxEvents: builderInboxEvents.map((row) => ({
        eventType: row.eventType,
        status: row.status,
        ...(row.task?.status !== undefined ? { taskStatus: row.task.status } : {}),
      })),
      wakeLines,
      triggerLines,
      llmCalls: llm.calls(),
      daemonLogPath,
    };
    console.log(JSON.stringify(summary, null, 2));

    assert(
      builderReceipts.length === 1,
      `expected exactly one builder receipt, got ${builderReceipts.length}`
    );
    assert(
      builderInboxEvents.length === 0,
      `expected no legacy task inbox events, got ${builderInboxEvents.length}`
    );
    if (flagOn) {
      assert(
        wakeLines.some((line) => line.includes(`local-wake delivered=${target._id}`)),
        `missing local-wake delivered log: ${JSON.stringify(wakeLines)}`
      );
      assert(
        triggerLines.some((line) => line.includes('source=handoff')),
        `missing source=handoff trigger: ${JSON.stringify(triggerLines)}`
      );
    } else {
      assert(wakeLines.length === 0, `unexpected local-wake log: ${JSON.stringify(wakeLines)}`);
      assert(
        triggerLines.some((line) => line.includes('source=feed-changed')),
        `missing source=feed-changed trigger: ${JSON.stringify(triggerLines)}`
      );
    }
    console.log(
      `PASS phase=${phase} receipts=${builderReceipts.length} wake=${wakeLines.length} triggers=${triggerLines.length}`
    );
    return summary;
  } finally {
    if (daemonPid !== undefined) {
      try {
        process.kill(-daemonPid, 'SIGTERM');
      } catch {
        // The daemon may already have exited.
      }
      await delay(1_000);
      try {
        process.kill(-daemonPid, 'SIGKILL');
      } catch {
        // The daemon may already have exited.
      }
    }
    llm.close();
    if (process.env['KEEP_PROOF_TMP'] === undefined) {
      await rm(root, { recursive: true, force: true });
    } else {
      console.log(`[proof ${phase}] preserved temp dir ${root}`);
    }
  }
}

const convexUrl = resolveConvexUrl();
ensureCliBuild();
assert(
  spawnSync('opencode', ['--version'], { encoding: 'utf8' }).status === 0,
  'the opencode CLI must be on PATH for the disposable daemon proof'
);
const client = new ConvexHttpClient(convexUrl);
const summaries = [
  await runPhase(false, convexUrl, client),
  await runPhase(true, convexUrl, client),
];
console.log(
  JSON.stringify(
    {
      convexUrl,
      phases: summaries.map((summary) => ({
        phase: summary.phase,
        builderTaskId: summary.builderTaskId,
        builderReceiptCount: summary.builderReceiptCount,
        wakeLines: summary.wakeLines,
        triggerLines: summary.triggerLines,
      })),
    },
    null,
    2
  )
);
