import { CurlError, parseCurl } from './curl';

describe('parseCurl', () => {
  it('reads "Copy as cURL" from Chrome (bash)', () => {
    const command = `curl 'https://api.shop.test/v1/orders?page=2' \\
  -H 'accept: application/json' \\
  -H 'authorization: Bearer abc' \\
  -H 'content-type: application/json' \\
  --data-raw '{"items":[{"sku":"A-1","qty":2}],"note":"it'\\''s a gift"}' \\
  --compressed`;
    expect(parseCurl(command)).toEqual({
      method: 'POST',
      url: 'https://api.shop.test/v1/orders?page=2',
      headers: { accept: 'application/json', authorization: 'Bearer abc', 'content-type': 'application/json' },
      body: { items: [{ sku: 'A-1', qty: 2 }], note: "it's a gift" },
    });
  });

  it('takes -X, --request=, double quotes, $\'…\' and a plain URL', () => {
    expect(parseCurl(`curl -X DELETE "https://api.test/pets/1" -H "X-Id: \\"q\\""`)).toEqual({
      method: 'DELETE',
      url: 'https://api.test/pets/1',
      headers: { 'x-id': '"q"' },
    });
    expect(parseCurl(`curl --request=PUT api.test/pets/1 --data $'a\\nb'`)).toEqual({ method: 'PUT', url: 'http://api.test/pets/1', headers: {}, body: 'a\nb' });
  });

  it('takes --json, -u, -b and -G', () => {
    expect(parseCurl(`curl --json '{"a":1}' https://api.test/x`)).toEqual({
      method: 'POST',
      url: 'https://api.test/x',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: { a: 1 },
    });
    expect(parseCurl(`curl -u jane:pw -b 'sid=1' https://api.test/me`).headers).toEqual({ authorization: `Basic ${btoa('jane:pw')}`, cookie: 'sid=1' });
    expect(parseCurl(`curl -G -d status=sold -d limit=5 https://api.test/pets`)).toEqual({ method: 'GET', url: 'https://api.test/pets?status=sold&limit=5', headers: {} });
  });

  it('skips flags that do not change the request', () => {
    expect(parseCurl(`curl -s -k -L -o out.json --max-time 5 https://api.test/a`)).toEqual({ method: 'GET', url: 'https://api.test/a', headers: {} });
  });

  it('says what is wrong', () => {
    expect(() => parseCurl('wget https://x')).toThrow(CurlError);
    expect(() => parseCurl('curl -H')).toThrow('-H needs a value.');
    expect(() => parseCurl(`curl 'https://x`)).toThrow('A quote is not closed.');
    expect(() => parseCurl('curl -s')).toThrow('The command has no URL.');
  });
});
