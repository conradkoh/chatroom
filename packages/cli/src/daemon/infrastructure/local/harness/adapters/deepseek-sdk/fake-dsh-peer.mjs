#!/usr/bin/env node
// fallow-ignore-file complexity
// fallow-ignore-file unused-file
/**
 * Scripted DeepSeek Harness stdio peer for tests.
 *
 * Speaks newline-delimited JSON-RPC 2.0 on stdin/stdout. It reads `--patch` and
 * the child env, answers `initialize`, `session/prompt`, `session/resume`, and
 * `shutdown`, and emits `session.event` + `session.status` notifications. Prompt
 * text markers select a turn outcome (FAIL_TURN, ABORT_TURN, MAX_TOKENS,
 * IDLE_FIRST). It makes no network calls.
 */

import * as fs from 'node:fs';

const argv = process.argv.slice(2);

if (argv.includes('--version') || argv.includes('-V')) {
  process.stdout.write('0.3.0-rc.4\n');
  process.exit(0);
}

function argValue(flag) {
  const index = argv.indexOf(flag);
  return index !== -1 && index + 1 < argv.length ? argv[index + 1] : undefined;
}

const recordPath = process.env.FAKE_DSH_RECORD_PATH;
const patchPath = argValue('--patch');
let patchText = null;
let patchReadError = null;
if (patchPath) {
  try {
    patchText = fs.readFileSync(patchPath, 'utf8');
  } catch (error) {
    patchReadError = error instanceof Error ? error.message : String(error);
  }
}

function envValue(name) {
  return Object.prototype.hasOwnProperty.call(process.env, name) ? process.env[name] : null;
}

const record = {
  argv,
  profile: argValue('--profile') ?? null,
  patchPath: patchPath ?? null,
  patchText,
  patchReadError,
  cwd: process.cwd(),
  env: {
    DSH_HOME: envValue('DSH_HOME'),
    DSH_TELEMETRY_MODE: envValue('DSH_TELEMETRY_MODE'),
    hasPermissionMode: Object.prototype.hasOwnProperty.call(process.env, 'DSH_PERMISSION_MODE'),
    gatewayToken: envValue('CHATROOM_LOCAL_AI_GATEWAY_TOKEN'),
    gatewayApiKey: envValue('CHATROOM_LOCAL_AI_GATEWAY_API_KEY'),
    deepseekApiKey: envValue('DEEPSEEK_API_KEY'),
    deepseekBaseUrl: envValue('DEEPSEEK_BASE_URL'),
  },
  initialize: null,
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
const turnBySession = new Map();

function emitAssistantMessage(sessionId, turn, messageId) {
  notify('session.event', {
    sessionId,
    event: {
      type: 'assistant/message',
      seq: turn * 10 + 1,
      time: Date.now(),
      data: {
        turn,
        step: 1,
        message: {
          id: messageId,
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'thinking about it' },
            { type: 'text', text: 'Hello ' },
            { type: 'text', text: '' },
            { type: 'text', text: 'world' },
          ],
        },
        stream: [],
      },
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

  const assistantMessageId = `msg-assistant-${promptCounter}`;
  notify('session.status', { sessionId, status: 'running' });

  if (text.includes('FAIL_TURN')) {
    notify('session.event', {
      sessionId,
      event: {
        type: 'turn/end',
        seq: turn * 10 + 2,
        time: Date.now(),
        data: {
          turn,
          reason: {
            kind: 'error',
            error: { message: 'Provider exploded', code: 'PROVIDER_ERROR' },
          },
        },
      },
    });
    notify('session.status', { sessionId, status: 'idle' });
    return;
  }
  if (text.includes('ABORT_TURN')) {
    notify('session.event', {
      sessionId,
      event: {
        type: 'turn/end',
        seq: turn * 10 + 2,
        time: Date.now(),
        data: { turn, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
    });
    notify('session.status', { sessionId, status: 'idle' });
    return;
  }

  emitAssistantMessage(sessionId, turn, assistantMessageId);

  if (text.includes('IDLE_FIRST')) {
    // Same session event order as the runtime, but report idle before turn/end.
    notify('session.status', { sessionId, status: 'idle' });
  }
  const reasonKind = text.includes('MAX_TOKENS') ? 'max-tokens' : 'completed';
  notify('session.event', {
    sessionId,
    event: {
      type: 'turn/end',
      seq: turn * 10 + 2,
      time: Date.now(),
      data: { turn, reason: { kind: reasonKind } },
    },
  });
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
    }
  }
});

process.stdin.on('end', () => {
  process.exit(0);
});
