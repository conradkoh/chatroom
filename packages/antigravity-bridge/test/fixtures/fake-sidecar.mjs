#!/usr/bin/env node
// Loaded by the binding's tests through the spawn port, never by a module import.
// fallow-ignore-file unused-file
// The fixture mirrors every sidecar protocol mode in one visible switch.
// fallow-ignore-file complexity
/**
 * Behavioural stand-in for `antigravity-sidecar.py`.
 *
 * Speaks newline-delimited JSON-RPC 2.0 on stdin/stdout so the binding can be
 * exercised against a real child process without Python, the SDK or the
 * network. Diagnostics are single-line `fixture:` messages on stderr.
 */

import { spawn } from 'node:child_process';

const ARGV = process.argv.slice(2);
const TURN_MODE = process.env.FAKE_TURN ?? 'complete';
const SHUTDOWN_MODE = process.env.FAKE_SHUTDOWN ?? 'graceful';
const SECRET = process.env.FAKE_SECRET ?? '';
const STOP_REASON = process.env.FAKE_STOP_REASON ?? 'QUOTA_EXHAUSTED';
const STOP_KIND = process.env.FAKE_ERROR_KIND ?? 'quota';
const ERROR_KIND = process.env.FAKE_ERROR_KIND ?? 'execution';
const SESSION_USABLE = process.env.FAKE_SESSION_USABLE === '1';
const STDERR_LINES = Number(process.env.FAKE_STDERR_LINES ?? 12);

function diagnostic(text) {
  process.stderr.write(`${text}\n`);
}

function writeLine(text, eol = '\n') {
  process.stdout.write(`${text}${eol}`);
}

function writeFrame(frame, eol = '\n') {
  writeLine(JSON.stringify(frame), eol);
}

function response(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function errorResponse(id, code, message, data) {
  const frame = { jsonrpc: '2.0', id, error: { code, message } };
  if (data !== undefined) frame.error.data = data;
  return frame;
}

function notification(method, params) {
  return { jsonrpc: '2.0', method, params };
}

function writeToolCall(turnId, eol = '\n') {
  writeFrame(
    notification('turn.toolCall', {
      turnId,
      name: 'run_command',
      callId: 'call-1',
      stepId: 'step-2',
    }),
    eol
  );
}

function writeUsage(turnId, eol = '\n') {
  writeFrame(
    notification('turn.usage', {
      turnId,
      usage: { promptTokens: 11, candidateTokens: 5, totalTokens: 16, serviceTier: 'standard' },
    }),
    eol
  );
}

function writeCompleted(turnId, eol = '\n') {
  writeFrame(notification('turn.completed', { turnId, stopReason: 'UNSPECIFIED' }), eol);
}

/**
 * The `close-stdout-then-exit` turn needs a wider margin than the rest: the fixture's
 * red-on-the-old-guard property depends on the parent observing the pipe EOF *before* the
 * process exit, and 20 ms is thin on a loaded host. 120 ms keeps that ordering and still
 * sits far inside the bridge's `STDOUT_CLOSE_GRACE_MS` (250 ms) window.
 */
const CLOSE_STDOUT_EXIT_DELAY_MS = 120;

function scheduleExit(code, delayMs = 20) {
  setTimeout(() => {
    process.exit(code);
  }, delayMs);
}

function runProbe() {
  const mode = process.env.FAKE_PROBE ?? 'installed';
  const version = process.env.FAKE_VERSION ?? '0.1.24';
  const reason = process.env.FAKE_REASON ?? '';
  if (mode === 'hang') {
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'garbage') {
    writeLine('not-json-at-all');
    scheduleExit(0);
    return;
  }
  if (mode === 'exit') {
    writeLine(JSON.stringify({ status: 'installed', version }));
    scheduleExit(3);
    return;
  }
  if (mode === 'unavailable') {
    writeFrame({ status: 'unavailable', reason });
    scheduleExit(0);
    return;
  }
  if (mode === 'error') {
    writeFrame({ status: 'error', reason });
    scheduleExit(0);
    return;
  }
  writeFrame({ status: 'installed', version });
  scheduleExit(0);
}

if (ARGV.includes('--probe')) {
  runProbe();
} else {
  runSession();
}

function runSession() {
  let buffer = '';
  let started = false;
  let activeTurn = null;
  let shutdown = false;

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      const index = buffer.indexOf('\n');
      if (index < 0) break;
      let line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.trim().length === 0) continue;
      handleRawLine(line);
    }
  });
  process.stdin.on('end', () => {
    if (!shutdown) scheduleExit(0);
  });

  function handleRawLine(line) {
    if (SECRET && line.includes(SECRET)) diagnostic('fixture:secret-leak');
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      scheduleExit(0);
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    const id = frame.id;
    const method = frame.method;
    const params = frame.params ?? {};
    if (method === 'session.start') {
      handleStart(id, params);
      return;
    }
    if (method === 'turn.start') {
      handleTurnStart(id, params);
      return;
    }
    if (method === 'turn.interrupt') {
      handleInterrupt(id, params);
      return;
    }
    if (method === 'session.shutdown') {
      handleShutdown(id);
    }
  }

  function handleStart(id, params) {
    const model = typeof params.model === 'string' ? params.model : '';
    const protocol = params.protocolVersion;
    const sessionDir = typeof params.sessionDir === 'string' ? params.sessionDir : '';
    const systemLength = typeof params.systemPrompt === 'string' ? params.systemPrompt.length : -1;
    diagnostic(
      `fixture:start model=${model} protocol=${protocol} dir=${sessionDir} system=${systemLength}`
    );
    if (SECRET) diagnostic(`fixture:secret=${SECRET}\u0007`);
    const mode = process.env.FAKE_START ?? 'ok';
    if (mode === 'exit') {
      scheduleExit(1);
      return;
    }
    if (mode === 'hang') return;
    if (mode === 'fail') {
      writeFrame(
        errorResponse(id, -32002, 'The Antigravity session could not start.', {
          kind: 'validation',
          message: 'Antigravity SDK requires GEMINI_API_KEY.',
        })
      );
      return;
    }
    if (mode === 'secret-fail') {
      writeFrame(
        errorResponse(id, -32002, 'The Antigravity session could not start.', {
          kind: 'validation',
          message: `Antigravity rejected API key ${SECRET}.`,
        })
      );
      return;
    }
    started = true;
    writeFrame(response(id, { protocolVersion: 1 }));
    if (process.env.FAKE_DESCENDANT === '1') {
      const descendant = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
        stdio: 'ignore',
      });
      diagnostic(`fixture:descendant ${descendant.pid}`);
      scheduleExit(0);
    }
  }

  function handleTurnStart(id, params) {
    const turnId = params.turnId;
    if (!started) {
      writeFrame(errorResponse(id, -32001, 'The Antigravity session is not started.'));
      return;
    }
    if (TURN_MODE === 'busy') {
      writeFrame(errorResponse(id, -32001, 'The Antigravity session is busy.'));
      return;
    }
    if (TURN_MODE === 'ack-mismatch' || TURN_MODE === 'ack-malformed') {
      // A mis-answered acknowledgement: the binding must fault, not stay busy.
      writeFrame(
        response(id, TURN_MODE === 'ack-mismatch' ? { turnId: turnId + 1 } : { turnId: 0 })
      );
      return;
    }
    diagnostic(`fixture:turn ${turnId}`);
    activeTurn = turnId;
    writeFrame(response(id, { turnId }));
    const requestId = id;
    setTimeout(() => {
      runTurnMode(turnId, requestId);
    }, 20);
  }

  function handleInterrupt(id, params) {
    const turnId = params.turnId;
    if (activeTurn !== turnId) {
      writeFrame(response(id, { requested: false }));
      return;
    }
    writeFrame(response(id, { requested: true }));
    if (TURN_MODE === 'startup-interrupt') {
      diagnostic(`fixture:startup-cancel ${turnId}`);
      activeTurn = null;
      writeFrame(
        notification('turn.failed', {
          turnId,
          status: 'aborted',
          error: { kind: 'cancelled', message: 'The Antigravity turn was cancelled.' },
          sessionUsable: true,
        })
      );
      return;
    }
    if (TURN_MODE === 'interrupt') {
      activeTurn = null;
      writeFrame(
        notification('turn.failed', {
          turnId,
          status: 'aborted',
          error: { kind: 'cancelled', message: 'The Antigravity turn was cancelled.' },
          sessionUsable: true,
        })
      );
    }
  }

  function handleShutdown(id) {
    shutdown = true;
    if (SHUTDOWN_MODE === 'ignore') return;
    writeFrame(response(id, {}));
    scheduleExit(0);
  }

  function emitComplete(turnId) {
    const delta = process.env.FAKE_DELTA ?? 'Hello';
    const middle = Math.floor(delta.length / 2);
    writeFrame(notification('turn.thought', { turnId, delta: 'Planning.' }));
    writeToolCall(turnId);
    writeFrame(notification('turn.text', { turnId, delta: delta.slice(0, middle) }));
    writeFrame(notification('turn.text', { turnId, delta: delta.slice(middle) }));
    writeUsage(turnId);
    writeCompleted(turnId);
    activeTurn = null;
  }

  function runTurnMode(turnId, requestId) {
    switch (TURN_MODE) {
      case 'fast-complete': {
        const payload = [
          JSON.stringify(response(requestId, { turnId })),
          JSON.stringify(notification('turn.text', { turnId, delta: 'Fast' })),
          JSON.stringify(notification('turn.completed', { turnId, stopReason: 'UNSPECIFIED' })),
        ].join('\n');
        process.stdout.write(`${payload}\n`);
        activeTurn = null;
        return;
      }
      case 'crlf': {
        writeFrame(notification('turn.thought', { turnId, delta: 'Planning.' }), '\r\n');
        writeToolCall(turnId, '\r\n');
        writeFrame(notification('turn.text', { turnId, delta: 'He' }), '\r\n');
        writeFrame(notification('turn.text', { turnId, delta: 'llo' }), '\r\n');
        writeUsage(turnId, '\r\n');
        writeCompleted(turnId, '\r\n');
        activeTurn = null;
        return;
      }
      case 'tool-thought-usage': {
        writeFrame(notification('turn.thought', { turnId, delta: 'Planning.' }));
        writeToolCall(turnId);
        writeUsage(turnId);
        writeCompleted(turnId);
        activeTurn = null;
        return;
      }
      case 'split-multibyte': {
        const delta = process.env.FAKE_DELTA ?? 'héllo 🌍';
        const payload = Buffer.from(
          `${JSON.stringify(notification('turn.text', { turnId, delta }))}\n`,
          'utf8'
        );
        let cut = Number(process.env.FAKE_CUT);
        if (!Number.isInteger(cut)) {
          const emojiByte = payload.indexOf(Buffer.from('🌍', 'utf8'));
          cut = emojiByte < 0 ? Math.floor(payload.length / 2) : emojiByte + 1;
        }
        process.stdout.write(payload.subarray(0, cut));
        setTimeout(() => {
          process.stdout.write(payload.subarray(cut));
          writeFrame(notification('turn.completed', { turnId, stopReason: 'UNSPECIFIED' }));
          activeTurn = null;
        }, 10);
        return;
      }
      case 'post-ack-fail': {
        writeFrame(
          notification('turn.failed', {
            turnId,
            status: 'failed',
            error: { kind: 'quota', message: 'Quota exhausted for this project.' },
            stopReason: 'QUOTA_EXHAUSTED',
            sessionUsable: true,
          })
        );
        activeTurn = null;
        return;
      }
      case 'secret-error': {
        writeFrame(
          notification('turn.failed', {
            turnId,
            status: 'failed',
            error: {
              kind: 'validation',
              message: `Provider rejected the request: API key ${SECRET} is invalid.`,
              httpStatus: 401,
            },
            sessionUsable: true,
          })
        );
        activeTurn = null;
        return;
      }
      case 'failed-terminal': {
        writeFrame(
          notification('turn.failed', {
            turnId,
            status: 'failed',
            error: { kind: ERROR_KIND, message: `The Antigravity turn failed (${ERROR_KIND}).` },
            sessionUsable: SESSION_USABLE,
          })
        );
        activeTurn = null;
        return;
      }
      case 'close-stdout': {
        // A live child that truncates its protocol stream mid-frame.
        process.stdout.write(
          '{"jsonrpc":"2.0","method":"turn.text","params":{"turnId":1,"delta":"half"'
        );
        process.stdout.end();
        setInterval(() => {}, 1000);
        return;
      }
      case 'close-stdout-then-exit': {
        // The stream EOF reaches the parent before the process exit is observed; the delay
        // keeps that ordering under load and stays inside the bridge's grace window, so a
        // bridge that waits for the exit still reports the real code.
        process.stdout.end();
        scheduleExit(4, CLOSE_STDOUT_EXIT_DELAY_MS);
        return;
      }
      case 'duplicate-terminal': {
        writeFrame(notification('turn.completed', { turnId, stopReason: 'UNSPECIFIED' }));
        writeFrame(notification('turn.completed', { turnId, stopReason: 'UNSPECIFIED' }));
        activeTurn = null;
        return;
      }
      case 'late-event': {
        writeFrame(notification('turn.completed', { turnId, stopReason: 'UNSPECIFIED' }));
        writeFrame(notification('turn.text', { turnId, delta: 'late' }));
        activeTurn = null;
        return;
      }
      case 'late-reply': {
        writeFrame(notification('turn.completed', { turnId, stopReason: 'UNSPECIFIED' }));
        writeFrame(response(requestId - 1, { turnId }));
        activeTurn = null;
        return;
      }
      case 'future-reply': {
        writeFrame(response(requestId + 100, { turnId }));
        return;
      }
      case 'malformed': {
        writeLine('{oops');
        return;
      }
      case 'oversize-line': {
        writeLine('x'.repeat(1024 * 1024 + 32));
        return;
      }
      case 'oversize-partial': {
        process.stdout.write('y'.repeat(1024 * 1024 + 32));
        return;
      }
      case 'unknown-method': {
        writeFrame(notification('turn.teleport', { turnId }));
        return;
      }
      case 'exit-mid-turn': {
        scheduleExit(4);
        return;
      }
      case 'truncate': {
        const line = JSON.stringify(notification('turn.text', { turnId, delta: 'half' }));
        process.stdout.write(line.slice(0, Math.floor(line.length / 2)));
        scheduleExit(5);
        return;
      }
      case 'interrupt': {
        return;
      }
      case 'startup-interrupt': {
        // The sidecar accepted the turn and `agent.chat` is still starting: no chunk
        // and no terminal until the client records its interrupt intent.
        diagnostic(`fixture:startup-pending ${turnId}`);
        return;
      }
      case 'stop-reason': {
        writeFrame(
          notification('turn.failed', {
            turnId,
            status: 'failed',
            error: {
              kind: STOP_KIND,
              message: 'The Antigravity turn stopped before it finished.',
            },
            stopReason: STOP_REASON,
            sessionUsable: true,
          })
        );
        activeTurn = null;
        return;
      }
      case 'nameless-tool': {
        // The fixed sidecar skips a tool chunk that carries no name.
        diagnostic(`fixture:tool-skip ${turnId}`);
        writeFrame(notification('turn.text', { turnId, delta: 'Hi' }));
        writeCompleted(turnId);
        activeTurn = null;
        return;
      }
      case 'stderr-tail': {
        for (let index = 1; index <= STDERR_LINES; index += 1) {
          diagnostic(`fixture:tail ${index}`);
        }
        scheduleExit(6);
        return;
      }
      default: {
        emitComplete(turnId);
      }
    }
  }
}
