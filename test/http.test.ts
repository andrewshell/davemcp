import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { answer } from '../src/http.ts';

async function listen(t: TestContext, listener: RequestListener) {
  const server = createServer(listener).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  return async (path: string) => {
    const req = request({ port, path, agent: false }).end();
    const [res] = await once(req, 'response');
    let body = '';
    for await (const chunk of res) body += chunk;
    return { status: res.statusCode as number, body };
  };
}

test('passes the parsed address to the handler', async (t) => {
  const get = await listen(t, answer(async (_req, res, url) => void res.end(`${url.pathname} ${url.searchParams.get('q')}`)));
  assert.deepEqual(await get('/a?q=b'), { status: 200, body: '/a b' });
});

test('answers 500 when the handler fails, and keeps serving', async (t) => {
  t.mock.method(console, 'error', () => {});
  const get = await listen(
    t,
    answer(async (_req, res, url) => {
      if (url.pathname === '/fail') throw new Error('search failed');
      res.end('ok');
    }),
  );
  assert.equal((await get('/fail')).status, 500);
  assert.equal((await get('/')).status, 200);
});

test('drops the connection when the handler fails partway through its answer', async (t) => {
  t.mock.method(console, 'error', () => {});
  const get = await listen(
    t,
    answer(async (_req, res, url) => {
      if (url.pathname !== '/partial') return void res.end('ok');
      res.write('partial');
      throw new Error('search failed');
    }),
  );
  await assert.rejects(get('/partial'));
  assert.equal((await get('/')).status, 200);
});
