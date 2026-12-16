import { describe, expect, it } from 'vitest';

import { precedenceApplySchema } from './schema.js';

describe('precedenceApplySchema', () => {
  it('accepts the atomic apply input shape', () => {
    const input = {
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceConnectionIds: ['c1', 'c2'],
      targetBaseModels: ['gpt-5.6-luna', 'qwen-3'],
    };
    expect(precedenceApplySchema.parse(input)).toEqual(input);
  });

  it('rejects missing fields and invalid value types', () => {
    expect(
      precedenceApplySchema.safeParse({
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: ['c1'],
      }).success
    ).toBe(false);
    expect(
      precedenceApplySchema.safeParse({
        sourceBaseModel: 42,
        sourceConnectionIds: ['c1'],
        targetBaseModels: [],
      }).success
    ).toBe(false);
    expect(
      precedenceApplySchema.safeParse({
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: [1],
        targetBaseModels: [],
      }).success
    ).toBe(false);
    expect(
      precedenceApplySchema.safeParse({
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: ['c1'],
        targetBaseModels: 'gpt-5.6-luna',
      }).success
    ).toBe(false);
  });
});
