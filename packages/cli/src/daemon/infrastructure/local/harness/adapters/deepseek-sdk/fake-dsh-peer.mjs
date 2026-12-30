#!/usr/bin/env node
// fallow-ignore-file complexity
// fallow-ignore-file unused-file
/**
 * Scripted DeepSeek Harness stdio peer for tests.
 *
 * Speaks newline-delimited JSON-RPC 2.0 on stdin/stdout. It reads every `--patch`
 * file and the child env, answers `initialize`, `session/prompt`, `session/resume`,
 * and `shutdown`, and emits `session.event` + `session.status` notifications.
 * Prompt text markers select a turn outcome (FAIL_TURN, ABORT_TURN, BLOCKED_TURN,
 * MAX_TOKENS, IDLE_FIRST, INTERRUPTED_TURN, TWO_STEPS, TOOL_ACTIVITY, ASK_APPROVAL,
 * EMIT_SYSTEM, NO_SYSTEM). It makes no network calls.
 */

import * as fs from 'node:fs';

import { parse } from 'yaml';

const argv = process.argv.slice(2);

if (argv.includes('--version') || argv.includes('-V')) {
  process.stdout.write('0.3.0-rc.4\n');
  process.exit(0);
}

function argValue(flag) {
  const index = argv.indexOf(flag);
  return index !== -1 && index + 1 < argv.length ? argv[index + 1] : undefined;
}

function argValues(flag) {
  const values = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === flag && index + 1 < argv.length) values.push(argv[index + 1]);
  }
  return values;
}

const recordPath = process.env.FAKE_DSH_RECORD_PATH;
const patchPaths = argValues('--patch');
const patchEntries = patchPaths.map((path) => {
  try {
    return { path, text: fs.readFileSync(path, 'utf8'), error: null };
  } catch (error) {
    return { path, text: null, error: error instanceof Error ? error.message : String(error) };
  }
});
const patchPath = patchPaths[0] ?? null;
const patchText = patchEntries[0]?.text ?? null;
const patchReadError = patchEntries[0]?.error ?? null;

function findPersonaText(texts) {
  for (const text of texts) {
    if (!text) continue;
    let parsed;
    try {
      parsed = parse(text, { logLevel: 'silent' });
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    for (const operation of parsed) {
      if (!operation || typeof operation !== 'object') continue;
      const rows = Array.isArray(operation.insert) ? operation.insert : [];
      for (const row of rows) {
        if (!row || typeof row !== 'object' || row.id !== 'chatroom-main-room-persona') continue;
        return row.config && typeof row.config.text === 'string' ? row.config.text : '';
      }
    }
  }
  return '';
}

const personaText = findPersonaText(patchEntries.map((entry) => entry.text));

function envValue(name) {
  return Object.prototype.hasOwnProperty.call(process.env, name) ? process.env[name] : null;
}

const record = {
  argv,
  profile: argValue('--profile') ?? null,
  patchPath,
  patchText,
  patchReadError,
  patchPaths,
  patchTexts: patchEntries.map((entry) => entry.text),
  personaText,
  cwd: process.cwd(),
  env: {
    DSH_HOME: envValue('DSH_HOME'),
    DSH_TELEMETRY_MODE: envValue('DSH_TELEMETRY_MODE'),
    hasPermissionMode: Object.prototype.hasOwnProperty.call(process.env, 'DSH_PERMISSION_MODE'),
    permissionMode: envValue('DSH_PERMISSION_MODE'),
    gatewayToken: envValue('CHATROOM_LOCAL_AI_GATEWAY_TOKEN'),
    gatewayApiKey: envValue('CHATROOM_LOCAL_AI_GATEWAY_API_KEY'),
    gatewaySessionId: envValue('CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID'),
    deepseekApiKey: envValue('DEEPSEEK_API_KEY'),
    deepseekBaseUrl: envValue('DEEPSEEK_BASE_URL'),
  },
  initialize: null,
  methods: [],
  prompts: [],
  resumes: [],
  clientResponses: [],
  shutdown: false,
};

function save() {
  if (!recordPath) return;
  fs.writeFileSync(recordPath, JSON.stringify(record, null, 2));
}

save();

function writeFrame(frame, callback) {
  const line = `${JSON.stringify(frame)}\n`;
  if (callback) process.stdout.write(line, callback);
  else process.stdout.write(line);
}

function respond(id, result) {
  writeFrame({ jsonrpc: '2.0', id, result });
}

function respondError(id, code, message) {
  writeFrame({ jsonrpc: '2.0', id, error: { code, message } });
}

function notify(method, params) {
  writeFrame({ jsonrpc: '2.0', method, params });
}

let promptCounter = 0;
let serverRequestCounter = 0;
const turnBySession = new Map();
const systemSentSessions = new Set();
const resumedSessions = new Set();
const pendingServerRequests = new Map();

const DEFAULT_ASSISTANT_CONTENT = [
  { type: 'reasoning', text: 'thinking about it' },
  { type: 'text', text: 'Hello ' },
  { type: 'text', text: '' },
  { type: 'text', text: 'world' },
];

function emitSystemMessage(sessionId, turn, counter) {
  notify('session.event', {
    sessionId,
    event: {
      type: 'system/message',
      seq: turn * 10,
      time: Date.now(),
      data: {
        turn,
        step: 1,
        message: {
          id: `msg-system-${counter}`,
          role: 'system',
          content: [
            { type: 'text', text: 'system' },
            { type: 'text', text: personaText },
          ],
          source: {
            kind: 'system-prompt',
            sections: [
              {
                name: 'deployment:persona-prefix',
                order: 0,
                state: 'active',
                contentIndex: 1,
              },
            ],
          },
        },
      },
    },
  });
}

function emitAssistantMessage(sessionId, turn, messageId, options = {}) {
  const step = options.step ?? 1;
  const seq = options.seq ?? turn * 10 + 1;
  const content = options.content ?? DEFAULT_ASSISTANT_CONTENT;
  notify('session.event', {
    sessionId,
    event: {
      type: 'assistant/message',
      seq,
      time: Date.now(),
      data: {
        turn,
        step,
        message: { id: messageId, role: 'assistant', content },
        stream: [],
      },
    },
  });
}

function sendServerRequest(method, params) {
  serverRequestCounter += 1;
  const id = `srv-${serverRequestCounter}`;
  return new Promise((resolve) => {
    pendingServerRequests.set(id, resolve);
    writeFrame({ jsonrpc: '2.0', id, method, params });
  });
}

function emitToolEvent(sessionId, turn, type, data, seqOffset) {
  notify('session.event', {
    sessionId,
    event: {
      type,
      seq: turn * 10 + seqOffset,
      time: Date.now(),
      data: { turn, step: 1, ...data },
    },
  });
}

function emitTurnEnd(sessionId, turn, reason, seqOffset = 2) {
  notify('session.event', {
    sessionId,
    event: {
      type: 'turn/end',
      seq: turn * 10 + seqOffset,
      time: Date.now(),
      data: { turn, reason },
    },
  });
}

function handlePrompt(id, params) {
  const sessionId = params.sessionId;
  const text = Array.isArray(params.contentBlocks)
    ? params.contentBlocks
        .map((block) => (block && typeof block.text === 'string' ? block.text : ''))
        .join('')
    : '';
  promptCounter += 1;
  const messageId = `msg-user-${promptCounter}`;
  const turn = (turnBySession.get(sessionId) ?? 0) + 1;
  turnBySession.set(sessionId, turn);
  record.prompts.push({ sessionId, text, contentBlocks: params.contentBlocks });
  save();

  respond(id, { messageId });
  void runTurn({ sessionId, turn, text, counter: promptCounter });
}

async function runTurn({ sessionId, turn, text, counter }) {
  notify('session.status', { sessionId, status: 'running' });

  const forceSystem = text.includes('EMIT_SYSTEM');
  const suppressSystem = text.includes('NO_SYSTEM');
  const shouldEmitSystem =
    forceSystem ||
    (!suppressSystem && !resumedSessions.has(sessionId) && !systemSentSessions.has(sessionId));
  if (shouldEmitSystem) {
    systemSentSessions.add(sessionId);
    emitSystemMessage(sessionId, turn, counter);
  }

  if (text.includes('FAIL_TURN')) {
    emitTurnEnd(sessionId, turn, {
      kind: 'error',
      error: { message: 'Provider exploded', code: 'PROVIDER_ERROR' },
    });
    notify('session.status', { sessionId, status: 'idle' });
    return;
  }
  if (text.includes('ABORT_TURN')) {
    emitTurnEnd(sessionId, turn, { kind: 'aborted', reason: { kind: 'user' } });
    notify('session.status', { sessionId, status: 'idle' });
    return;
  }
  if (text.includes('BLOCKED_TURN')) {
    emitTurnEnd(sessionId, turn, { kind: 'blocked' });
    notify('session.status', { sessionId, status: 'idle' });
    return;
  }
  if (text.includes('INTERRUPTED_TURN')) {
    emitTurnEnd(sessionId, turn, { kind: 'interrupted' });
    notify('session.status', { sessionId, status: 'idle' });
    return;
  }

  if (text.includes('TOOL_ACTIVITY')) {
    emitToolEvent(sessionId, turn, 'tool/call', { callId: 'call-1', name: 'bash' }, 0.5);
    emitToolEvent(sessionId, turn, 'tool/result', { callId: 'call-1' }, 0.6);
  }

  if (text.includes('ASK_APPROVAL')) {
    await sendServerRequest('approval/request', {
      sessionId,
      toolName: 'bash',
      callId: 'call-1',
      reason: 'test',
    });
  }

  const assistantMessageId = `msg-assistant-${counter}`;
  const twoSteps = text.includes('TWO_STEPS');
  if (twoSteps) {
    emitAssistantMessage(sessionId, turn, `${assistantMessageId}-step-1`, {
      step: 1,
      seq: turn * 10 + 1,
      content: [
        { type: 'reasoning', text: 'Step one reasoning' },
        { type: 'text', text: 'First step' },
      ],
    });
    emitAssistantMessage(sessionId, turn, `${assistantMessageId}-step-2`, {
      step: 2,
      seq: turn * 10 + 2,
      content: [
        { type: 'reasoning', text: 'Step two reasoning' },
        { type: 'text', text: 'Second step' },
      ],
    });
  } else {
    emitAssistantMessage(sessionId, turn, assistantMessageId);
  }

  if (text.includes('IDLE_FIRST')) {
    // Same session event order as the runtime, but report idle before turn/end.
    notify('session.status', { sessionId, status: 'idle' });
  }
  const reasonKind = text.includes('MAX_TOKENS') ? 'max-tokens' : 'completed';
  emitTurnEnd(sessionId, turn, { kind: reasonKind }, twoSteps ? 3 : 2);
  if (!text.includes('IDLE_FIRST')) {
    notify('session.status', { sessionId, status: 'idle' });
  }
}

function handleResume(id, params) {
  record.resumes.push(params);
  save();
  const sessionId = String(params.sessionId ?? '');
  if (sessionId.startsWith('missing-')) {
    respondError(id, -32603, `Session ${sessionId} not found`);
    return;
  }
  if (sessionId.startsWith('occupied-')) {
    respondError(id, -32603, `Session ${sessionId} is already owned`);
    return;
  }
  resumedSessions.add(sessionId);
  respond(id, {});
}

let inputBuffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  inputBuffer += chunk;
  let newline = inputBuffer.indexOf('\n');
  while (newline !== -1) {
    const line = inputBuffer.slice(0, newline).trim();
    inputBuffer = inputBuffer.slice(newline + 1);
    newline = inputBuffer.indexOf('\n');
    if (!line) continue;

    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof frame !== 'object' || frame === null) continue;

    const hasId = frame.id !== undefined && frame.id !== null;
    const method = typeof frame.method === 'string' ? frame.method : undefined;

    if (method && hasId) {
      record.methods.push(method);
      save();
      if (method === 'initialize') {
        record.initialize = frame.params ?? null;
        save();
        respond(frame.id, {
          serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' },
        });
      } else if (method === 'session/prompt') {
        handlePrompt(frame.id, frame.params ?? {});
      } else if (method === 'session/resume') {
        handleResume(frame.id, frame.params ?? {});
      } else if (method === 'session/wait') {
        respond(frame.id, {});
      } else if (method === 'session/working-directory/get') {
        respond(frame.id, { cwd: process.cwd() });
      } else if (method === 'session/working-directory/set') {
        respond(frame.id, { cwd: process.cwd() });
      } else if (method === 'shutdown') {
        record.shutdown = true;
        save();
        writeFrame({ jsonrpc: '2.0', id: frame.id, result: {} }, () => process.exit(0));
      } else {
        respondError(frame.id, -32601, `Method not found: ${method}`);
      }
    } else if (hasId && method === undefined) {
      record.clientResponses.push(frame);
      save();
      const resolver = pendingServerRequests.get(frame.id);
      if (resolver) {
        pendingServerRequests.delete(frame.id);
        resolver(frame);
      }
    }
  }
});

process.stdin.on('end', () => {
  process.exit(0);
});
