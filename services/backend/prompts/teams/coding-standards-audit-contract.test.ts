import type { TeamPresetId } from '@workspace/shared/domain/team-kind';
import { describe, expect, test } from 'vitest';

import { viewDocumentTemplate } from '../cli/document/view-template';
import { renderHandoffTemplate } from '../cli/handoff-templates';

type AuditFlow = {
  specifierBrief: string;
  builderHandback: string;
  packageReport: string;
  verifierRequest: string;
  verifierVerdict: string;
};

const PLANNING_AUDIT = 'planning-audit@2';
const BUILDER_AUDIT = 'implementation-audit@1';
const AUDIT_CITATION = /\b[a-z][a-z0-9-]*-audit@\d+/g;

function renderPair(teamId: TeamPresetId, fromRole: string, toRole: string): string {
  const text = renderHandoffTemplate({ teamId, fromRole, toRole }, { chatroomId: 'audit-test' });
  if (!text) throw new Error(`Missing template: ${teamId}:${fromRole} → ${toRole}`);
  return text;
}

function appendSection(text: string, heading: string, evidence: string): string {
  const start = text.indexOf(heading);
  if (start < 0) throw new Error(`Missing section: ${heading}`);
  const next = text.indexOf('\n## ', start + heading.length);
  const end = next < 0 ? text.length : next;
  return `${text.slice(0, end)}\n${evidence}${text.slice(end)}`;
}

function sectionBody(text: string, heading: string): string | null {
  const start = text.indexOf(heading);
  if (start < 0) return null;
  const contentStart = start + heading.length;
  const next = text.indexOf('\n## ', contentStart);
  return text.slice(contentStart, next < 0 ? text.length : next);
}

function citations(text: string | null): string[] {
  return text?.match(AUDIT_CITATION) ?? [];
}

/** Finds audit citations that disappear or appear without support in the handoff chain. */
function findAuditContinuityGaps(flow: AuditFlow): string[] {
  const gaps: string[] = [];
  if (!sectionBody(flow.specifierBrief, '## Coding standards audit')) {
    gaps.push('specifier brief is missing its audit section');
  }
  const brief = citations(sectionBody(flow.specifierBrief, '## Coding standards audit'));
  const handback = citations(sectionBody(flow.builderHandback, '## Coding standards audit'));
  const reportSection = sectionBody(flow.packageReport, '## Coding standards audit');
  const report = citations(reportSection);
  const requestSection = sectionBody(flow.verifierRequest, '## Coding standards audit');
  const request = citations(requestSection);

  if (!sectionBody(flow.builderHandback, '## Coding standards audit')) {
    gaps.push('builder hand-back is missing its audit section');
  }
  for (const citation of [...brief, ...handback]) {
    if (!report.includes(citation)) gaps.push(`package report omits ${citation}`);
  }
  for (const citation of report) {
    if (!request.includes(citation)) gaps.push(`verifier request omits ${citation}`);
  }
  for (const citation of request) {
    if (!report.includes(citation)) gaps.push(`verifier request cites uncarried ${citation}`);
  }
  if (!requestSection) gaps.push('verifier request is missing its audit section');
  return gaps;
}

function renderedFlow(): AuditFlow {
  const specifierBrief = appendSection(
    renderPair('trio', 'specifier', 'builder'),
    '## Coding standards audit',
    PLANNING_AUDIT
  );
  const builderHandback = appendSection(
    renderPair('trio', 'builder', 'specifier'),
    '## Coding standards audit',
    BUILDER_AUDIT
  );
  const packageReport = appendSection(
    renderPair('trio', 'specifier', 'coordinator'),
    '## Coding standards audit',
    `${PLANNING_AUDIT}\n${BUILDER_AUDIT}`
  );
  const verifierRequest = appendSection(
    renderPair('trio', 'coordinator', 'verifier'),
    '## Coding standards audit',
    `${PLANNING_AUDIT}\n${BUILDER_AUDIT}`
  );

  return {
    specifierBrief,
    builderHandback,
    packageReport,
    verifierRequest,
    verifierVerdict: renderPair('trio', 'verifier', 'coordinator'),
  };
}

describe('coding standards audit handoff contract', () => {
  test('carries planning and implementation audits through the verifier request', () => {
    const flow = renderedFlow();

    expect(flow.specifierBrief).toContain('Cite the applicable `coding-standards-audit` document');
    expect(flow.builderHandback).toContain('## Coding standards audit');
    expect(flow.packageReport).toContain('Relay each applicable `coding-standards-audit` citation');
    expect(flow.verifierRequest).toContain('## Coding standards audit');
    expect(flow.verifierVerdict).toContain('## Coding standards conformance');
    expect(findAuditContinuityGaps(flow)).toEqual([]);
  });

  test('rejects a verifier citation that the package report did not carry', () => {
    const flow = renderedFlow();
    const broken = {
      ...flow,
      verifierRequest: appendSection(
        flow.verifierRequest,
        '## Coding standards audit',
        'un-carried-audit@3'
      ),
    };

    expect(findAuditContinuityGaps(broken)).toContain(
      'verifier request cites uncarried un-carried-audit@3'
    );
  });

  test('rejects a builder hand-back without its audit section', () => {
    const flow = renderedFlow();
    const broken = {
      ...flow,
      builderHandback: flow.builderHandback.replace(
        /\n## Coding standards audit[\s\S]*?(?=\n## |$)/,
        ''
      ),
    };

    expect(findAuditContinuityGaps(broken)).toContain(
      'builder hand-back is missing its audit section'
    );
  });

  test('rejects a specifier brief without its audit section', () => {
    const flow = renderedFlow();
    const broken = {
      ...flow,
      specifierBrief: flow.specifierBrief.replace(
        /\n## Coding standards audit[\s\S]*?(?=\n## |$)/,
        ''
      ),
    };

    expect(findAuditContinuityGaps(broken)).toContain(
      'specifier brief is missing its audit section'
    );
  });

  test('rejects a verifier request that drops a package citation', () => {
    const flow = renderedFlow();
    const broken = {
      ...flow,
      verifierRequest: flow.verifierRequest.replace(BUILDER_AUDIT, ''),
    };

    expect(findAuditContinuityGaps(broken)).toContain(`verifier request omits ${BUILDER_AUDIT}`);
  });

  test('verdict uses missing, stale, and revised states', () => {
    const verdict = renderedFlow().verifierVerdict;
    expect(verdict).toContain('missing — <requirement or role>');
    expect(verdict).toContain('stale — <documentId>@<version> — current version <n>');
    expect(verdict).toContain('revised — <documentId>@<version> — needs a fresh citation');
  });

  test('template renderer returns the seven audit sections in order', () => {
    const text = viewDocumentTemplate('coding-standards-audit')?.text ?? '';
    expect(text.split('\n')[0]).toBe('# Coding standards audit: <title>');
    expect(text.split('\n').filter((line) => line.startsWith('## '))).toEqual([
      '## Scope and assumptions',
      '## Requirements and evidence',
      '## Verification actually run',
      '## Decisions and tradeoffs',
      '## Deviations',
      '## Tech debt',
      '## Unverified',
    ]);
  });
});
