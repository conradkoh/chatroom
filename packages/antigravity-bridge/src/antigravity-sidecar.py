#!/usr/bin/env python3
"""Chatroom Antigravity sidecar.

Speaks newline-delimited JSON-RPC 2.0 on stdio with the TypeScript binding in
this package. ``--probe`` performs offline detection and exits; otherwise the
process hosts exactly one google-antigravity SDK session.

Keep this module parseable by Python 3.9: standard library only at import time,
no ``match`` statements, no PEP 604 annotations and no ``X[Y]`` from builtins,
so a too-old interpreter reports a typed result instead of a SyntaxError.
"""

import asyncio
import importlib
import importlib.metadata
import importlib.resources
import json
import os
import signal
import sys
import threading

PROTOCOL_VERSION = 1
REQUIRED_SDK_VERSION = "0.1.24"
MIN_PYTHON = (3, 10)
MAX_LINE_BYTES = 1024 * 1024
MAX_DELTA_CHARS = 16384
MAX_OUTSTANDING_MESSAGES = 8
SHUTDOWN_WATCHDOG_SECONDS = 2.0
SDK_TEARDOWN_TIMEOUT_SECONDS = 1.5
MAX_ERROR_CHARS = 400

RPC_PARSE_ERROR = -32700
RPC_INVALID_REQUEST = -32600
RPC_METHOD_NOT_FOUND = -32601
RPC_INVALID_PARAMS = -32602
RPC_INVALID_STATE = -32001
RPC_STARTUP_FAILED = -32002

STOP_REASONS = (
    "UNSPECIFIED",
    "QUOTA_EXHAUSTED",
    "MAX_MODEL_CALLS_EXCEEDED",
    "MAX_TOOL_CALLS_EXCEEDED",
    "MAX_INPUT_TOKENS_EXCEEDED",
    "MAX_OUTPUT_TOKENS_EXCEEDED",
    "MAX_TOTAL_TOKENS_EXCEEDED",
)

DISABLED_TOOL_NAMES = (
    "ASK_QUESTION",
    "RUN_WORKFLOW",
    "SCHEDULE",
    "IMAGE_GENERATION",
    "SUBAGENT",
    "SUBAGENTS",
)

SESSION_USABLE_KINDS = frozenset(("quota", "budget", "validation", "cancelled"))
# A tool that raises inside a live turn is an isolated failure: the SDK handled it
# and keeps serving, so the session stays. Any other execution error leaves the
# runtime unusable and the sidecar closes.
ISOLATED_TOOL_ERROR_NAMES = frozenset(("ToolExecutionError",))


class _RpcError(Exception):
    def __init__(self, code, message, data=None):
        Exception.__init__(self, message)
        self.code = code
        self.message = message
        self.data = data


class _Writer(object):
    """Writes one JSON frame per call on the dedicated protocol fd."""

    def __init__(self, fd):
        self._fd = fd
        self._lock = threading.Lock()

    def write(self, frame):
        payload = (json.dumps(frame, separators=(",", ":")) + "\n").encode("utf-8")
        with self._lock:
            _write_all(self._fd, payload)


def _write_all(fd, payload):
    written = 0
    while written < len(payload):
        written += os.write(fd, payload[written:])


def _write_raw(frame):
    """Probe output: the real stdout, one frame, flushed."""
    sys.stdout.write(json.dumps(frame, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def _bounded_text(value):
    text = str(value).replace("\r", " ").replace("\n", " ")
    cleaned = "".join(ch for ch in text if 32 <= ord(ch) != 127)
    cleaned = cleaned.strip()
    if len(cleaned) > MAX_ERROR_CHARS:
        cleaned = cleaned[: MAX_ERROR_CHARS - 1] + "\u2026"
    return cleaned


def _redact(text, secret):
    if secret:
        return text.replace(secret, "[redacted]")
    return text


def _split_delta(text):
    value = text if isinstance(text, str) else str(text)
    if not value:
        return ()
    return tuple(
        value[start : start + MAX_DELTA_CHARS]
        for start in range(0, len(value), MAX_DELTA_CHARS)
    )


def _check_environment():
    """Returns ``(status, detail)`` for offline detection, never touching the network."""
    if sys.version_info < MIN_PYTHON:
        return ("unavailable", "Python 3.10 or newer is required.")
    try:
        version = importlib.metadata.version("google-antigravity")
    except importlib.metadata.PackageNotFoundError:
        return ("unavailable", "google-antigravity is not installed.")
    except Exception:
        return ("error", "The google-antigravity installation could not be inspected.")
    if version != REQUIRED_SDK_VERSION:
        return ("unavailable", "google-antigravity 0.1.24 is required.")
    try:
        from google.antigravity import Agent, LocalAgentConfig

        _ = (Agent, LocalAgentConfig)
    except Exception:
        return ("error", "The google-antigravity installation could not be imported.")
    try:
        resource = importlib.resources.files("google.antigravity").joinpath(
            "bin/localharness"
        )
        path = str(resource)
    except Exception:
        return ("unavailable", "The google-antigravity runtime binary is missing.")
    if not os.path.isfile(path) or not os.access(path, os.X_OK):
        return ("unavailable", "The google-antigravity runtime binary is missing.")
    return ("installed", version)


def _isolate_stdout():
    protocol_fd = os.dup(1)
    os.set_inheritable(protocol_fd, False)
    os.dup2(2, 1)
    return protocol_fd


def _run_probe():
    status, detail = _check_environment()
    if status == "installed":
        _write_raw({"status": "installed", "version": detail})
    else:
        _write_raw({"status": status, "reason": detail})
    return 0


class _Reader(threading.Thread):
    """Reads stdin on a thread and hands whole lines to the event loop."""

    def __init__(self, loop, session):
        threading.Thread.__init__(self)
        self.daemon = True
        self._loop = loop
        self._session = session
        self._slots = threading.Semaphore(MAX_OUTSTANDING_MESSAGES)

    def run(self):
        buffer = b""
        while True:
            try:
                chunk = os.read(0, 65536)
            except OSError:
                chunk = b""
            if not chunk:
                self._request_eof_shutdown()
                return
            buffer += chunk
            while True:
                index = buffer.find(b"\n")
                if index < 0:
                    break
                line = buffer[:index]
                buffer = buffer[index + 1 :]
                if line.endswith(b"\r"):
                    line = line[:-1]
                if not line:
                    continue
                self._slots.acquire()
                self._loop.call_soon_threadsafe(self._deliver, line)
            if len(buffer) > MAX_LINE_BYTES:
                self._request_eof_shutdown()
                return

    def _deliver(self, raw_line):
        async def run():
            try:
                await _on_line(self._session, raw_line, self._loop)
            finally:
                self._slots.release()

        asyncio.ensure_future(run())

    def _request_eof_shutdown(self):
        try:
            self._loop.call_soon_threadsafe(self._on_eof)
        except RuntimeError:
            pass
        timer = threading.Timer(SHUTDOWN_WATCHDOG_SECONDS, _force_kill_group)
        timer.daemon = True
        timer.start()

    def _on_eof(self):
        asyncio.ensure_future(self._session.dispose_and_stop(self._loop))


def _force_kill_group():
    """Daemon-died-during-blocking-SDK route: kill the whole group, then exit."""
    try:
        pgid = os.getpgid(0)
    except OSError:
        os._exit(1)
    if pgid != os.getpid():
        os._exit(1)
    try:
        os.killpg(pgid, signal.SIGKILL)
    except OSError:
        pass
    os._exit(1)


def _read_field(source, names):
    if source is None:
        return None
    for name in names:
        value = None
        if isinstance(source, dict):
            value = source.get(name)
        else:
            value = getattr(source, name, None)
        if value is not None:
            return value
    return None


def _snapshot_usage(metadata):
    if metadata is None:
        return None
    usage = {}
    for wire_key, names in (
        ("promptTokens", ("prompt_token_count", "prompt_tokens", "promptTokenCount")),
        (
            "cachedPromptTokens",
            (
                "cached_content_token_count",
                "cached_prompt_tokens",
                "cachedPromptTokens",
            ),
        ),
        (
            "candidateTokens",
            ("candidates_token_count", "candidate_tokens", "candidateTokens"),
        ),
        ("thoughtTokens", ("thoughts_token_count", "thought_tokens", "thoughtTokens")),
        ("totalTokens", ("total_token_count", "total_tokens", "totalTokens")),
    ):
        value = _read_field(metadata, names)
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            usage[wire_key] = value
    tier = _read_field(metadata, ("service_tier", "serviceTier"))
    if isinstance(tier, str) and tier:
        usage["serviceTier"] = tier
    if not usage:
        return None
    return usage


def _snapshot_stop_reason(value):
    if value is None:
        return None
    name = getattr(value, "name", None)
    text = (name if isinstance(name, str) else str(value)).upper()
    if text in STOP_REASONS:
        return text
    for reason in STOP_REASONS:
        if text.endswith(reason):
            return reason
    return None


def _step_type(step):
    return str(getattr(step, "type", "") or "").upper()


def _step_status(step):
    return str(getattr(step, "status", "") or "").upper()


def _step_source(step):
    return str(getattr(step, "source", "") or "").upper()


def _step_target(step):
    return str(getattr(step, "target", "") or "").upper()


def _extract_http_status(step):
    for attribute in ("http_status", "status_code"):
        value = getattr(step, attribute, None)
        if isinstance(value, int) and not isinstance(value, bool):
            return value
    error = getattr(step, "error", None)
    if isinstance(error, dict):
        for key in ("httpStatus", "http_status", "status_code"):
            value = error.get(key)
            if isinstance(value, int) and not isinstance(value, bool):
                return value
    elif error is not None:
        for attribute in ("http_status", "status_code", "code"):
            value = getattr(error, attribute, None)
            if isinstance(value, int) and not isinstance(value, bool):
                return value
    return None


def _classify_http_status(http_status, message):
    lowered = (message or "").lower()
    if "quota" in lowered or "resource_exhausted" in lowered:
        return "quota"
    if http_status in (400, 401, 403):
        return "validation"
    return "connection"


def _classify_error(error):
    name = type(error).__name__
    if name == "AntigravityValidationError":
        return "validation"
    if name == "AntigravityConnectionError":
        return "connection"
    if name == "AntigravityExecutionError":
        return "execution"
    if name in ("AntigravityCancelledError", "CancelledError"):
        return "cancelled"
    if isinstance(error, asyncio.CancelledError):
        return "cancelled"
    return "execution"


def _session_usable(kind, error_name=None):
    """The design keeps the session for a drained idle SDK and closes it otherwise."""
    if kind in SESSION_USABLE_KINDS:
        return True
    return kind == "execution" and error_name in ISOLATED_TOOL_ERROR_NAMES


def _stop_reason_error(stop_reason):
    """QUOTA_EXHAUSTED is a quota stop; the MAX_* reasons are budget stops."""
    if stop_reason == "QUOTA_EXHAUSTED":
        return {
            "kind": "quota",
            "message": "The Antigravity quota for this account is exhausted.",
        }
    return {
        "kind": "budget",
        "message": "The Antigravity turn stopped before it finished.",
    }


def _require_string(params, key):
    value = params.get(key)
    if not isinstance(value, str) or not value:
        raise _RpcError(RPC_INVALID_PARAMS, "Invalid params.")
    return value


def _require_turn_id(params):
    value = params.get("turnId")
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise _RpcError(RPC_INVALID_PARAMS, "Invalid params.")
    return value


def _resolve_disabled_tools(builtin_tools):
    resolved = []
    for name in DISABLED_TOOL_NAMES:
        value = getattr(builtin_tools, name, None)
        if value is None:
            value = getattr(builtin_tools, name.lower(), None)
        if value is not None:
            resolved.append(value)
    return resolved


class _Session(object):
    def __init__(self, writer, api_key):
        self._writer = writer
        self._api_key = api_key
        self._agent = None
        self._started = False
        self._active_turn = None
        self._response = None
        self._turn_task = None
        self._exit_requested = False
        self._interrupt_used = False
        self._cancel_sent = False

    async def handle(self, method, params):
        if method == "session.start":
            return await self._start(params)
        if method == "turn.start":
            return await self._start_turn(params)
        if method == "turn.interrupt":
            return await self._interrupt(params)
        if method == "session.shutdown":
            return await self._shutdown(params)
        raise _RpcError(RPC_METHOD_NOT_FOUND, "Method not found.")

    def send(self, method, params):
        self._writer.write({"jsonrpc": "2.0", "method": method, "params": params})

    def _sidecar_error(self, error):
        return {
            "kind": _classify_error(error),
            "message": _redact(_bounded_text(error), self._api_key),
        }

    async def _start(self, params):
        if self._started:
            raise _RpcError(
                RPC_INVALID_STATE, "The Antigravity session is already started."
            )
        if params.get("protocolVersion") != PROTOCOL_VERSION:
            raise _RpcError(RPC_INVALID_PARAMS, "Unsupported protocol version.")
        model = _require_string(params, "model")
        system_prompt = params.get("systemPrompt")
        if not isinstance(system_prompt, str):
            raise _RpcError(RPC_INVALID_PARAMS, "Invalid params.")
        session_dir = _require_string(params, "sessionDir")
        status, detail = _check_environment()
        if status != "installed":
            kind = "validation" if status == "unavailable" else "execution"
            raise _RpcError(
                RPC_STARTUP_FAILED,
                "The Antigravity session could not start.",
                {"kind": kind, "message": detail},
            )
        if not self._api_key:
            raise _RpcError(
                RPC_STARTUP_FAILED,
                "The Antigravity session could not start.",
                {
                    "kind": "validation",
                    "message": "Antigravity SDK requires GEMINI_API_KEY.",
                },
            )
        try:
            from google.antigravity import (
                Agent,
                BuiltinTools,
                CapabilitiesConfig,
                LocalAgentConfig,
            )

            save_dir = os.path.join(session_dir, "save")
            app_data_dir = os.path.join(session_dir, "app-data")
            os.makedirs(save_dir, exist_ok=True)
            os.makedirs(app_data_dir, exist_ok=True)
            policy_module = importlib.import_module("google.antigravity.policy")
            config = LocalAgentConfig(
                model=model,
                system_instructions=system_prompt or None,
                workspaces=[os.getcwd()],
                env=None,
                vertex=False,
                api_key=self._api_key,
                save_dir=save_dir,
                app_data_dir=app_data_dir,
                policies=[policy_module.allow_all()],
                capabilities=CapabilitiesConfig(
                    enable_subagents=False,
                    disabled_tools=_resolve_disabled_tools(BuiltinTools),
                ),
            )
            agent = Agent(config)
            await agent.__aenter__()
        except asyncio.CancelledError as error:
            raise _RpcError(
                RPC_STARTUP_FAILED,
                "The Antigravity session could not start.",
                self._sidecar_error(error),
            )
        except Exception as error:
            raise _RpcError(
                RPC_STARTUP_FAILED,
                "The Antigravity session could not start.",
                self._sidecar_error(error),
            )
        self._agent = agent
        self._started = True
        return {"protocolVersion": PROTOCOL_VERSION}

    async def _start_turn(self, params):
        if not self._started or self._agent is None:
            raise _RpcError(
                RPC_INVALID_STATE, "The Antigravity session is not started."
            )
        if self._active_turn is not None:
            raise _RpcError(RPC_INVALID_STATE, "The Antigravity session is busy.")
        turn_id = _require_turn_id(params)
        prompt = _require_string(params, "prompt")
        self._active_turn = turn_id
        self._response = None
        self._interrupt_used = False
        self._cancel_sent = False
        asyncio.get_running_loop().call_soon(self._launch_turn, turn_id, prompt)
        return {"turnId": turn_id}

    def _launch_turn(self, turn_id, prompt):
        self._turn_task = asyncio.ensure_future(self._run_turn(turn_id, prompt))

    async def _run_turn(self, turn_id, prompt):
        try:
            response = await self._agent.chat(prompt)
        except asyncio.CancelledError:
            await self._emit_aborted(turn_id)
            return
        except Exception as error:
            await self._emit_failure(turn_id, error)
            return
        self._response = response
        # An interrupt that arrived while `agent.chat` was still starting is applied
        # now that the response exists; its iterator supplies the terminal state.
        self._apply_recorded_cancel()
        try:
            async for chunk in response.chunks:
                if self._active_turn != turn_id:
                    break
                await self._emit_chunk(turn_id, chunk)
        except asyncio.CancelledError:
            await self._emit_aborted(turn_id)
            return
        except Exception as error:
            await self._emit_failure(turn_id, error)
            return
        usage = _snapshot_usage(getattr(response, "usage_metadata", None))
        if usage is not None:
            self.send("turn.usage", {"turnId": turn_id, "usage": usage})
        stop_reason = _snapshot_stop_reason(getattr(response, "stop_reason", None))
        recovered = self._unrecovered_system_error()
        if self._cancel_sent:
            # A cancel the SDK accepted ends the turn as aborted, even when the
            # iterator exhausts without raising.
            await self._emit_aborted(turn_id)
        elif recovered is not None:
            await self._finish_turn(
                turn_id, recovered, stop_reason, _session_usable(recovered["kind"])
            )
        elif stop_reason is not None and stop_reason != "UNSPECIFIED":
            stop_error = _stop_reason_error(stop_reason)
            await self._finish_turn(
                turn_id, stop_error, stop_reason, _session_usable(stop_error["kind"])
            )
        else:
            await self._complete_turn(turn_id)
        self._clear_history()

    async def _emit_chunk(self, turn_id, chunk):
        from google.antigravity import types as ag_types

        if isinstance(chunk, ag_types.Text):
            for part in _split_delta(chunk.text):
                self.send("turn.text", {"turnId": turn_id, "delta": part})
                await asyncio.sleep(0)
            return
        if isinstance(chunk, ag_types.Thought):
            for part in _split_delta(chunk.text):
                self.send("turn.thought", {"turnId": turn_id, "delta": part})
                await asyncio.sleep(0)
            return
        if isinstance(chunk, ag_types.ToolCall):
            name = str(getattr(chunk, "name", "") or "").strip()
            if not name:
                # A nameless chunk is not a tool call; an empty name is a protocol
                # fault for the binding, so the frame is skipped.
                return
            frame = {"turnId": turn_id, "name": name}
            call_id = getattr(chunk, "call_id", None)
            step_id = getattr(chunk, "step_id", None)
            server_name = getattr(chunk, "server_name", None)
            if isinstance(call_id, str) and call_id:
                frame["callId"] = call_id
            if isinstance(step_id, str) and step_id:
                frame["stepId"] = step_id
            if isinstance(server_name, str) and server_name:
                frame["serverName"] = server_name
            self.send("turn.toolCall", frame)
            await asyncio.sleep(0)
            return

    def _apply_recorded_cancel(self):
        """Cancels the active response once it exists; the interrupt intent may predate it."""
        if not self._interrupt_used or self._cancel_sent:
            return
        response = self._response
        if response is None:
            return
        self._cancel_sent = True
        try:
            response.cancel()
        except Exception:
            pass

    async def _interrupt(self, params):
        turn_id = _require_turn_id(params)
        if self._active_turn != turn_id:
            return {"requested": False}
        self._interrupt_used = True
        self._apply_recorded_cancel()
        return {"requested": True}

    async def _shutdown(self, params):
        if self._active_turn is not None:
            await self._interrupt({"turnId": self._active_turn})
        await self._close_agent()
        self._exit_requested = True
        return {}

    async def _close_agent(self):
        agent = self._agent
        if agent is None:
            return
        try:
            await asyncio.wait_for(
                agent.__aexit__(None, None, None), timeout=SDK_TEARDOWN_TIMEOUT_SECONDS
            )
        except BaseException:
            pass
        finally:
            self._agent = None

    async def dispose(self):
        task = self._turn_task
        self._turn_task = None
        if task is not None and not task.done():
            task.cancel()
            try:
                await asyncio.wait_for(task, timeout=SDK_TEARDOWN_TIMEOUT_SECONDS)
            except BaseException:
                pass
        await self._close_agent()

    async def dispose_and_stop(self, loop):
        await self.dispose()
        self._exit_requested = True
        loop.stop()

    async def _complete_turn(self, turn_id):
        self.send("turn.completed", {"turnId": turn_id, "stopReason": "UNSPECIFIED"})
        self._active_turn = None
        self._response = None

    async def _finish_turn(self, turn_id, error, stop_reason, session_usable):
        frame = {
            "turnId": turn_id,
            "status": "failed",
            "error": error,
            "sessionUsable": session_usable,
        }
        if stop_reason is not None:
            frame["stopReason"] = stop_reason
        self.send("turn.failed", frame)
        self._active_turn = None
        self._response = None

    async def _emit_failure(self, turn_id, error):
        kind = _classify_error(error)
        await self._finish_turn(
            turn_id,
            self._sidecar_error(error),
            None,
            _session_usable(kind, type(error).__name__),
        )

    async def _emit_aborted(self, turn_id):
        self.send(
            "turn.failed",
            {
                "turnId": turn_id,
                "status": "aborted",
                "error": {
                    "kind": "cancelled",
                    "message": "The Antigravity turn was cancelled.",
                },
                "sessionUsable": True,
            },
        )
        self._active_turn = None
        self._response = None

    def _unrecovered_system_error(self):
        if self._agent is None:
            return None
        conversation = getattr(self._agent, "conversation", None)
        if conversation is None:
            return None
        steps = None
        for attribute in ("client_history", "history", "steps"):
            value = getattr(conversation, attribute, None)
            if callable(value):
                try:
                    value = value()
                except Exception:
                    continue
            if isinstance(value, (list, tuple)):
                steps = value
                break
        if steps is None:
            return None
        pending = None
        for step in steps:
            if "SYSTEM" in _step_type(step) and "ERROR" in _step_status(step):
                pending = step
                continue
            if (
                bool(getattr(step, "is_complete_response", False))
                and "MODEL" in _step_source(step)
                and "USER" in _step_target(step)
            ):
                pending = None
        if pending is None:
            return None
        http_status = _extract_http_status(pending)
        content = getattr(pending, "content", None) or getattr(pending, "error", None)
        message = _redact(
            _bounded_text(content if content else "The model call failed."),
            self._api_key,
        )
        error = {
            "kind": _classify_http_status(http_status, message),
            "message": message,
        }
        if http_status is not None:
            error["httpStatus"] = http_status
        return error

    def _clear_history(self):
        try:
            if self._agent is not None:
                self._agent.conversation.clear_history()
        except Exception:
            pass


def _error_frame(request_id, error):
    frame = {
        "jsonrpc": "2.0",
        "error": {"code": error.code, "message": error.message},
    }
    if request_id is not None:
        frame["id"] = request_id
    if error.data is not None:
        frame["error"]["data"] = error.data
    return frame


async def _on_line(session, raw_line, loop):
    try:
        message = json.loads(raw_line.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        session._writer.write(
            _error_frame(None, _RpcError(RPC_PARSE_ERROR, "Parse error."))
        )
        session._exit_requested = True
        loop.stop()
        return
    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
        session._writer.write(
            _error_frame(None, _RpcError(RPC_INVALID_REQUEST, "Invalid request."))
        )
        session._exit_requested = True
        loop.stop()
        return
    request_id = message.get("id")
    method = message.get("method")
    if (
        not isinstance(request_id, int)
        or isinstance(request_id, bool)
        or request_id < 1
        or not isinstance(method, str)
    ):
        session._writer.write(
            _error_frame(None, _RpcError(RPC_INVALID_REQUEST, "Invalid request."))
        )
        session._exit_requested = True
        loop.stop()
        return
    params = message.get("params", {})
    if not isinstance(params, dict):
        session._writer.write(
            _error_frame(request_id, _RpcError(RPC_INVALID_PARAMS, "Invalid params."))
        )
        session._exit_requested = True
        loop.stop()
        return
    try:
        result = await session.handle(method, params)
    except _RpcError as error:
        session._writer.write(_error_frame(request_id, error))
        return
    except Exception:
        session._writer.write(
            _error_frame(
                request_id, _RpcError(RPC_INVALID_STATE, "The request failed.")
            )
        )
        return
    session._writer.write({"jsonrpc": "2.0", "id": request_id, "result": result})
    if session._exit_requested:
        loop.stop()


def _run_session():
    protocol_fd = _isolate_stdout()
    writer = _Writer(protocol_fd)
    api_key = (os.environ.pop("GEMINI_API_KEY", "") or "").strip()
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    session = _Session(writer, api_key)
    reader = _Reader(loop, session)
    reader.start()
    try:
        loop.run_forever()
    finally:
        try:
            loop.run_until_complete(session.dispose())
        except BaseException:
            pass
        loop.close()
    return 0


def main(argv):
    if "--probe" in argv[1:]:
        return _run_probe()
    return _run_session()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
