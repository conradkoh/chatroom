import { describe, expect, test } from 'vitest';

import {
  CODING_STANDARDS_AUDIT_HEADING,
  getCodingStandardsAuditCitationBlock,
  getCodingStandardsAuditRelayBlock,
} from './coding-standards-audit';

describe('coding standards audit handoff blocks', () => {
  test('cites a role-owned audit', () => {
    expect(getCodingStandardsAuditCitationBlock()).toBe(
      `${CODING_STANDARDS_AUDIT_HEADING}\nCite the applicable \`coding-standards-audit\` document as \`<documentId>@<version>\`, or write exactly \`Not Applicable.\` when this task plans or writes no code.`
    );
  });

  test('relays each received audit citation', () => {
    expect(getCodingStandardsAuditRelayBlock()).toBe(
      `${CODING_STANDARDS_AUDIT_HEADING}\nRelay each applicable \`coding-standards-audit\` citation as \`<documentId>@<version> — <role> — <what it covers>\`, or write exactly \`Not Applicable.\` when the work produces no code.`
    );
  });
});
