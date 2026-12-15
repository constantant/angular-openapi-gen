import type { TrafficEntry } from '@constantant/openapi-resource-mocks/runtime';
import { REDACTED, Redactor, redactTraffic, summarizeRedactions } from './redact';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

const entry: TrafficEntry = {
  id: 't-1',
  ts: 1,
  method: 'POST',
  url: 'https://jane:hunter2@api.shop.test/v1/login?access_token=abc123&page=2&apiKey=k1',
  outcome: 'real',
  status: 200,
  request: {
    headers: { authorization: `Bearer ${JWT}`, cookie: 'sid=1', 'content-type': 'application/json', 'x-trace': 'trace-1' },
    body: { username: 'jane', password: 'hunter2', remember: true },
  },
  response: {
    contentType: 'application/json',
    value: {
      user: { id: 7, name: 'Jane Doe', email: 'jane@example.com', phoneNumber: '+31 6 1234 5678', tags: ['vip'] },
      sessionToken: 's3cr3t',
      note: 'Contact jane.doe@example.org or use Bearer abcdefghijklmnop',
      emptyEmail: null,
      settings: { theme: 'dark' },
    },
  },
};

describe('redactTraffic', () => {
  const { entries, redactions } = redactTraffic([entry]);
  const [out] = entries;

  it('takes out credential headers and keeps the rest', () => {
    expect(out.request.headers).toEqual({ authorization: REDACTED, cookie: REDACTED, 'content-type': 'application/json', 'x-trace': 'trace-1' });
  });

  it('takes sensitive query parameters and credentials out of the address', () => {
    expect(out.url).toBe(`https://api.shop.test/v1/login?access_token=${REDACTED}&page=2&apiKey=${REDACTED}`);
  });

  it('takes sensitive fields out of bodies, at any depth, and e-mail addresses and tokens out of any text', () => {
    expect(out.request.body).toEqual({ username: 'jane', password: REDACTED, remember: true });
    expect(out.response?.value).toEqual({
      user: { id: 7, name: 'Jane Doe', email: REDACTED, phoneNumber: REDACTED, tags: ['vip'] },
      sessionToken: REDACTED,
      note: `Contact ${REDACTED} or use ${REDACTED}`,
      emptyEmail: null,
      settings: { theme: 'dark' },
    });
  });

  it('does not change the entry it was given', () => {
    expect(entry.request.headers['authorization']).toBe(`Bearer ${JWT}`);
  });

  it('lists what it took out, by name and place, never the values', () => {
    expect(JSON.stringify(redactions)).not.toMatch(/hunter2|s3cr3t|jane@example|abc123/);
    expect(summarizeRedactions(redactions)).toEqual(
      expect.arrayContaining([
        { name: 'authorization', where: 'request header', count: 1 },
        { name: 'access_token', where: 'url', count: 1 },
        { name: 'credentials', where: 'url', count: 1 },
        { name: 'password', where: 'request body', count: 1 },
        { name: 'email', where: 'response body', count: 2 },
        { name: 'token', where: 'response body', count: 1 },
      ]),
    );
  });

  it('takes out the names it is given too', () => {
    const redactor = new Redactor({ names: ['customer-id'] });
    expect(redactor.json({ customerId: 'C-1', orderId: 'O-1' }, 'response body')).toEqual({ customerId: REDACTED, orderId: 'O-1' });
  });
});
