#!/usr/bin/env node
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

class LocalStorageMock {
  constructor() {
    this.store = new Map();
  }

  getItem(key) {
    return this.store.has(key) ? this.store.get(key) : null;
  }

  setItem(key, value) {
    this.store.set(key, String(value));
  }

  removeItem(key) {
    this.store.delete(key);
  }

  clear() {
    this.store.clear();
  }
}

globalThis.localStorage = new LocalStorageMock();

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    statusText: status === 200 ? 'OK' : 'Unauthorized',
    headers: { 'content-type': 'application/json' },
  });
}

async function loadApiModule() {
  const apiPath = new URL('./api.ts', import.meta.url);
  let source = await readFile(apiPath, 'utf8');
  source = source.replace(
    "import { $httpLegacy, legacyToJson } from '../utils/legacyCompat';",
    'const $httpLegacy = async () => ({ data: undefined });\nconst legacyToJson = (value) => value;'
  );

  const transpiled = ts.transpileModule(source, {
    fileName: fileURLToPath(apiPath),
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      isolatedModules: true,
    },
  }).outputText;

  const encoded = Buffer.from(transpiled).toString('base64');
  return import(`data:text/javascript;base64,${encoded}#${Date.now()}-${Math.random()}`);
}

function seedTokens(accessToken = 'expired-token', refreshToken = 'refresh-token') {
  localStorage.clear();
  localStorage.setItem('tot_auth_tokens', JSON.stringify({
    accessToken,
    refreshToken,
    expiresIn: 60,
    tokenType: 'Bearer',
  }));
}

async function testConcurrent401sShareOneRefresh(api) {
  seedTokens();
  let refreshCalls = 0;
  const protectedCalls = [];

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith('/protected')) {
      protectedCalls.push({
        auth: init.headers.Authorization,
        method: init.method,
      });
      if (init.headers.Authorization === 'Bearer fresh-token') {
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(401, { error: 'expired' });
    }

    if (String(url).endsWith('/auth/refresh')) {
      refreshCalls += 1;
      await new Promise(resolve => setTimeout(resolve, 10));
      return jsonResponse(200, {
        tokens: {
          accessToken: 'fresh-token',
          refreshToken: 'new-refresh-token',
          expiresIn: 3600,
          tokenType: 'Bearer',
        },
      });
    }

    throw new Error(`Unexpected URL ${url}`);
  };

  const [first, second] = await Promise.all([
    api.get('/protected'),
    api.get('/protected'),
  ]);

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(refreshCalls, 1);
  assert.deepEqual(protectedCalls.map(call => call.auth), [
    'Bearer expired-token',
    'Bearer expired-token',
    'Bearer fresh-token',
    'Bearer fresh-token',
  ]);
  assert.equal(localStorage.getItem('auth_token'), 'fresh-token');
}

async function testPostRetryPreservesMethodHeadersAndBody(api) {
  seedTokens('stale-token', 'refresh-token');
  const orderCalls = [];

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith('/orders')) {
      orderCalls.push({
        method: init.method,
        customHeader: init.headers['X-Custom'],
        auth: init.headers.Authorization,
        body: init.body,
      });
      if (init.headers.Authorization === 'Bearer fresh-post-token') {
        return jsonResponse(200, { id: 42 });
      }
      return jsonResponse(401, { error: 'expired' });
    }

    if (String(url).endsWith('/auth/refresh')) {
      return jsonResponse(200, {
        tokens: {
          accessToken: 'fresh-post-token',
          refreshToken: 'refresh-token-2',
          expiresIn: 3600,
          tokenType: 'Bearer',
        },
      });
    }

    throw new Error(`Unexpected URL ${url}`);
  };

  const response = await api.post('/orders', { id: 42 }, undefined, {
    headers: { 'X-Custom': 'keep-me' },
  });

  assert.equal(response.status, 200);
  assert.equal(orderCalls.length, 2);
  for (const call of orderCalls) {
    assert.equal(call.method, 'POST');
    assert.equal(call.customHeader, 'keep-me');
    assert.equal(call.body, JSON.stringify({ id: 42 }));
  }
  assert.equal(orderCalls[1].auth, 'Bearer fresh-post-token');
}

async function testRefreshFailureClearsAuthAndThrows(api) {
  seedTokens('expired-token', 'bad-refresh-token');
  let refreshCalls = 0;

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith('/needs-auth')) {
      return jsonResponse(401, { error: 'expired' });
    }

    if (String(url).endsWith('/auth/refresh')) {
      refreshCalls += 1;
      assert.equal(JSON.parse(init.body).refreshToken, 'bad-refresh-token');
      return jsonResponse(401, { error: 'invalid refresh' });
    }

    throw new Error(`Unexpected URL ${url}`);
  };

  await assert.rejects(
    () => api.get('/needs-auth'),
    error => error.code === 401 && /refresh/i.test(error.message)
  );
  assert.equal(refreshCalls, 1);
  assert.equal(localStorage.getItem('tot_auth_tokens'), null);
  assert.equal(localStorage.getItem('auth_token'), null);
}

async function testRefreshEndpointDoesNotLoop(api) {
  seedTokens('expired-token', 'refresh-token');
  let calls = 0;

  globalThis.fetch = async (url) => {
    assert.ok(String(url).endsWith('/auth/refresh'));
    calls += 1;
    return jsonResponse(401, { error: 'refresh rejected' });
  };

  await assert.rejects(
    () => api.post('/auth/refresh', { refreshToken: 'refresh-token' }),
    error => error.code === 401
  );
  assert.equal(calls, 1);
}

const api = await loadApiModule();

for (const [name, test] of [
  ['concurrent 401s share one refresh', testConcurrent401sShareOneRefresh],
  ['POST retry preserves method headers and body', testPostRetryPreservesMethodHeadersAndBody],
  ['refresh failure clears auth and throws', testRefreshFailureClearsAuthAndThrows],
  ['refresh endpoint does not loop', testRefreshEndpointDoesNotLoop],
]) {
  try {
    await test(api);
  } catch (error) {
    console.error(`api refresh validation failed: ${name}`);
    throw error;
  }
}

console.log('api refresh validation passed');
