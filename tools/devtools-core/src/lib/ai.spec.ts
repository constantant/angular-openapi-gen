import { vi } from 'vitest';
import { extractJson, generateValue, isSelfContained, schemaForPrompt, usedComponents, type AiCall } from './ai';

const schema = { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' } } };
const components = {
  schemas: {
    Pet: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, category: { $ref: '#/components/schemas/Category' } } },
    Category: { type: 'object', properties: { id: { type: 'integer' } } },
    Unused: { type: 'string' },
  },
};

describe('generateValue', () => {
  it('sends the problems back and returns the corrected value', async () => {
    const call = vi.fn<AiCall>().mockResolvedValueOnce('```json\n{"id":"x","name":"Rex"}\n```').mockResolvedValueOnce('{"id":7,"name":"Rex"}');
    const result = await generateValue({ schema, prompt: 'a dog' }, call);
    expect(result).toEqual({ value: { id: 7, name: 'Rex' }, problems: [], attempts: 2 });
    const repair = call.mock.calls[1][0].messages;
    expect(repair).toHaveLength(3);
    expect(repair[2].content).toContain('- id:');
    expect(call.mock.calls[0][0].schema).toEqual(schema); // no $ref: providers may constrain with it
  });

  it('returns the last value with what still does not fit once the repairs run out', async () => {
    const call = vi.fn<AiCall>().mockResolvedValue('{"id":"x"}');
    const result = await generateValue({ schema, prompt: '', maxRepairs: 1 }, call);
    expect(call).toHaveBeenCalledTimes(2);
    expect(result.problems.length).toBeGreaterThan(0);
    expect(result.value).toEqual({ id: 'x' });
  });

  it('throws when the model never replies with JSON', async () => {
    const call = vi.fn<AiCall>().mockResolvedValue('sorry, no');
    await expect(generateValue({ schema, prompt: '', maxRepairs: 0 }, call)).rejects.toThrow(/not valid JSON/);
  });

  it('checks $refs against the pack components and sends only the ones used', async () => {
    const ref = { type: 'array', items: { $ref: '#/components/schemas/Pet' } };
    const call = vi.fn<AiCall>().mockResolvedValueOnce('[{"category":{}}]').mockResolvedValueOnce('[{"name":"Rex","category":{"id":1}}]');
    const result = await generateValue({ schema: ref, components, prompt: '', operation: 'GET /pets' }, call);
    expect(result.attempts).toBe(2);
    const first = call.mock.calls[0][0];
    expect(first.schema).toBeUndefined();
    expect(first.messages[0].content).toContain('Operation: GET /pets');
    expect(first.messages[0].content).toContain('"Category"');
    expect(first.messages[0].content).not.toContain('Unused');
  });

  it('sends an example only when one is given', async () => {
    const call = vi.fn<AiCall>().mockResolvedValue('{"id":1,"name":"a"}');
    await generateValue({ schema, prompt: 'x' }, call);
    expect(call.mock.calls[0][0].messages[0].content).not.toContain('style reference');
    await generateValue({ schema, prompt: 'x', example: { id: 9, name: 'Example' } }, call);
    expect(call.mock.calls[1][0].messages[0].content).toContain('"Example"');
  });
});

describe('helpers', () => {
  it('reads JSON out of prose and fences', () => {
    expect(extractJson('Here: {"a":1} done')).toEqual({ a: 1 });
    expect(extractJson('```\n[1]\n```')).toEqual([1]);
    expect(() => extractJson('nothing')).toThrow();
  });

  it('knows a self-contained schema, cuts a big one, and follows refs', () => {
    expect(isSelfContained(schema)).toBe(true);
    expect(isSelfContained({ $ref: '#/x' })).toBe(false);
    let deep: unknown = { type: 'string' };
    for (let i = 0; i < 40; i++) deep = { type: 'object', properties: { a: deep, b: 'x'.repeat(2000) } };
    expect(schemaForPrompt(deep, 5000).length).toBeLessThanOrEqual(5000);
    expect(Object.keys(usedComponents({ $ref: '#/definitions/Pet' }, components)).sort()).toEqual(['Category', 'Pet']);
  });
});
