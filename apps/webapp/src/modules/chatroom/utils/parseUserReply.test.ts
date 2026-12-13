import { describe, expect, it } from 'vitest';

import { hasUserReplySection, parseUserReply } from './parseUserReply';

const FULL_REPLY = [
  'Shipped the export fix.',
  '',
  '## Decisions',
  '- [high] Keep retry state in the client.',
  '- [low] Reused the existing retry control.',
  '',
  '## Risks',
  '- [medium] Large rooms still export slowly.',
  '',
  'Full report: abc@1',
].join('\n');

describe('parseUserReply', () => {
  it('splits the outcome, both sections, and the citation lines', () => {
    const parsed = parseUserReply(FULL_REPLY);

    expect(parsed.outcome).toBe('Shipped the export fix.');
    expect(parsed.decisions.items).toEqual([
      { severity: 'high', text: 'Keep retry state in the client.' },
      { severity: 'low', text: 'Reused the existing retry control.' },
    ]);
    expect(parsed.risks.items).toEqual([
      { severity: 'medium', text: 'Large rooms still export slowly.' },
    ]);
    expect(parsed.citations).toEqual(['Full report: abc@1']);
  });

  it('matches section headings case-insensitively', () => {
    const parsed = parseUserReply('Outcome.\n\n## risks\n- [high] A risk.');

    expect(parsed.outcome).toBe('Outcome.');
    expect(parsed.risks.items).toEqual([{ severity: 'high', text: 'A risk.' }]);
  });

  it('treats ### Decisions and ##Decisions as outcome text', () => {
    const content = ['Outcome.', '### Decisions', '- [high] A.', '##Decisions', '- [low] B.'].join(
      '\n'
    );
    const parsed = parseUserReply(content);

    expect(parsed.outcome).toContain('### Decisions');
    expect(parsed.outcome).toContain('##Decisions');
    expect(hasUserReplySection(parsed.decisions)).toBe(false);
    expect(hasUserReplySection(parsed.risks)).toBe(false);
  });

  it('keeps an empty section empty', () => {
    const parsed = parseUserReply('Outcome.\n\n## Decisions\n\n## Risks\n');

    expect(parsed.decisions).toEqual({ prose: null, items: [] });
    expect(parsed.risks).toEqual({ prose: null, items: [] });
    expect(hasUserReplySection(parsed.decisions)).toBe(false);
  });

  it('keeps authored order for high, medium, low', () => {
    const parsed = parseUserReply(
      ['## Risks', '- [high] A', '- [medium] B', '- [low] C'].join('\n')
    );

    expect(parsed.risks.items.map((item) => item.severity)).toEqual(['high', 'medium', 'low']);
  });

  it('sorts a shuffled list from high to low and preserves authored order within a rank', () => {
    const parsed = parseUserReply(
      [
        '## Risks',
        '- [low] low',
        '- [high] high one',
        '- [medium] medium',
        '- [high] high two',
      ].join('\n')
    );

    expect(parsed.risks.items).toEqual([
      { severity: 'high', text: 'high one' },
      { severity: 'high', text: 'high two' },
      { severity: 'medium', text: 'medium' },
      { severity: 'low', text: 'low' },
    ]);
  });

  it('keeps an unmarked bullet with no severity', () => {
    const parsed = parseUserReply('## Decisions\n- plain item');

    expect(parsed.decisions.items).toHaveLength(1);
    expect(parsed.decisions.items[0]?.severity).toBeNull();
    expect(parsed.decisions.items[0]?.text).toContain('plain item');
  });

  it('does not extract a citation inside a fenced block and keeps it in the section body', () => {
    const parsed = parseUserReply(
      ['## Risks', '```text', 'Full report: x@1', '```', '', 'Full report: y@2'].join('\n')
    );

    expect(parsed.citations).toEqual(['Full report: y@2']);
    expect(parsed.risks.prose).toContain('Full report: x@1');
  });

  it('does not treat a heading inside a fenced block as a section', () => {
    const parsed = parseUserReply(
      ['Outcome.', '', '```markdown', '## Decisions', '- [high] example only', '```'].join('\n')
    );

    expect(parsed.decisions).toEqual({ prose: null, items: [] });
    expect(parsed.risks).toEqual({ prose: null, items: [] });
    expect(parsed.outcome).toContain('## Decisions');
  });

  it('keeps a legacy bold heading in the outcome and finds no sections', () => {
    const parsed = parseUserReply(
      ['Shipped the fix.', '', '**Decisions and risks**', '- one line'].join('\n')
    );

    expect(parsed.outcome).toBe(
      ['Shipped the fix.', '', '**Decisions and risks**', '- one line'].join('\n')
    );
    expect(hasUserReplySection(parsed.decisions)).toBe(false);
    expect(hasUserReplySection(parsed.risks)).toBe(false);
  });

  it('returns null outcome and empty sections for an empty string', () => {
    expect(parseUserReply('')).toEqual({
      outcome: null,
      decisions: { prose: null, items: [] },
      risks: { prose: null, items: [] },
      citations: [],
    });
  });
});
