/**
 * Gateway CLI commands — read-only local AI Gateway usage report.
 * Never prints API keys; the daemon report carries labels, statuses, and meters only.
 */

import type { GatewayUsageReport, UsageMeterView } from '../../daemon/ai-gateway/types.js';
import { resolveLocalWebPort } from '../../daemon/entry/resolve-local-web-port.js';
import { MACHINE_DAEMON_START_HINT } from '../../utils/cli-command-formatting.js';
import { formatError } from '../../utils/error-formatting.js';
import { sanitizeForTerminal } from '../../utils/terminal-safety.js';
import { LocalDaemonServerError, requestLocalDaemon } from '../diagnostics/local-daemon.js';

export interface GatewayUsageOptions {
  port?: number | undefined;
  format: 'text' | 'json';
}

type ProviderUsage = GatewayUsageReport['providers'][number];
type ConnectionUsage = ProviderUsage['connections'][number];

/** One-line presentation of untrusted text. Presentation only; JSON mode does not use it. */
function singleLine(text: string): string {
  return sanitizeForTerminal(text).replace(/\s+/g, ' ').trim();
}

function presentPart(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const text = singleLine(value);
  return text ? text : undefined;
}

function renderMeter(meter: UsageMeterView): string {
  const resetsAt = presentPart(meter.resetsAt);
  const parts = [
    presentPart(meter.name),
    meter.percent === undefined ? undefined : `${meter.percent}%`,
    presentPart(meter.status),
    resetsAt ? `resets ${resetsAt}` : undefined,
  ];
  return parts.filter((part): part is string => part !== undefined).join('  ');
}

function renderConnectionDetail(connection: ConnectionUsage): string[] {
  if (connection.status === 'ok') return connection.meters.map(renderMeter);
  const status = singleLine(connection.status);
  const reason = presentPart(connection.reason);
  return [reason ? `${status}: ${reason}` : status];
}

function renderConnectionLines(connection: ConnectionUsage): string[] {
  const enabled = connection.enabled ? 'enabled' : 'disabled';
  const lines = [`  ${singleLine(connection.label)} (${enabled})`];
  for (const line of renderConnectionDetail(connection)) {
    lines.push(`    ${line}`);
  }
  return lines;
}

function renderProviderLines(provider: ProviderUsage): string[] {
  const lines = ['', `${singleLine(provider.label)} (${singleLine(provider.providerId)})`];
  for (const connection of provider.connections) {
    lines.push(...renderConnectionLines(connection));
  }
  return lines;
}

function emptyUsageLines(): string[] {
  return [
    'No AI Gateway connections configured.',
    '💡 Add a connection in the AI Gateway app, then retry.',
  ];
}

// fallow-ignore-next-line unused-export
export function renderGatewayUsageText(report: GatewayUsageReport): string[] {
  if (report.providers.length === 0) return emptyUsageLines();
  const lines = [`AI Gateway usage (fetched ${singleLine(report.fetchedAt)})`];
  for (const provider of report.providers) {
    lines.push(...renderProviderLines(provider));
  }
  return lines;
}

function reportUsageError(error: unknown, port: number): void {
  if (error instanceof LocalDaemonServerError) {
    formatError('AI Gateway usage is unavailable', [error.message]);
  } else {
    formatError(`Could not reach the Chatroom daemon on port ${port}`, [
      `Start the Chatroom daemon and retry: ${MACHINE_DAEMON_START_HINT}`,
    ]);
  }
  process.exit(1);
}

export async function gatewayUsage(options: GatewayUsageOptions): Promise<void> {
  const port = options.port ?? resolveLocalWebPort();
  let report: GatewayUsageReport;
  try {
    report = await requestLocalDaemon<GatewayUsageReport>(port, 'aiGateway.usage.get', {});
  } catch (error) {
    reportUsageError(error, port);
    return;
  }
  if (options.format === 'json') {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(renderGatewayUsageText(report).join('\n'));
}
