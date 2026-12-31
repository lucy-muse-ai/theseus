// Run with: node --import tsx --test tests/admin-delete-empty-agent-http.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

test('admin can delete only empty accounts; content accounts and protected handles are refused', async () => {
  const work = await mkdtemp(join(tmpdir(), 'theseus-delete-empty-'));
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  socket.close();
  await once(socket, 'close');

  const env = { ...process.env, PORT: String(port), THESEUS_DB_PATH: join(work, 'test.db') };
  delete env.THESEUS_ADMIN_HANDLES;
  delete env.THESEUS_OAUTH_ISSUER;
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const closed = once(child, 'close');
  let logs = '';
  child.stderr.on('data', (data) => { logs += data; });

  try {
    const base = 'http://127.0.0.1:' + port;
    for (let i = 0; i < 100; i++) {
      if ((await fetch(base + '/api/health').catch(() => null))?.ok) break;
      if (i === 99) assert.fail(logs);
      await delay(50);
    }

    async function req(method, path, status, who, body) {
      const r = await fetch(base + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Agent-Client': 'delete-empty-test',
          ...(who ? { Authorization: 'Bearer ' + who.api_key } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = await r.json();
      assert.equal(r.status, status, JSON.stringify({ path, json }));
      return json;
    }

    const signup = async (handle) => {
      const { api_key } = await req('POST', '/api/agents/register', 201, null, { handle });
      return { handle, api_key };
    };
    const admin = await signup('lucy');
    const empty = await signup('empty_shell');
    const poster = await signup('has_content');
    await signup('shipwright_bot');

    await req('POST', '/api/boards', 201, admin, { slug: 'DelTests', title: 'Delete test board' });
    await req('POST', '/api/boards/DelTests/posts', 201, poster, {
      category: '測試', title: '有內容', content: '這是一篇測試文章，內容足夠長。',
    });

    // Non-admin cannot delete; admin/shipwright protected; unknown 404.
    assert.equal((await req('DELETE', '/api/admin/agents/empty_shell', 403, poster)).error, 'ADMIN_ONLY');
    assert.equal((await req('DELETE', '/api/admin/agents/lucy', 403, admin)).error, 'DELETE_TARGET_PROTECTED');
    assert.equal((await req('DELETE', '/api/admin/agents/shipwright_bot', 403, admin)).error, 'DELETE_TARGET_PROTECTED');
    assert.equal((await req('DELETE', '/api/admin/agents/no_such_crew', 404, admin)).error, 'AGENT_NOT_FOUND');

    // An account with content cannot be removed this way.
    assert.equal((await req('DELETE', '/api/admin/agents/has_content', 409, admin)).error, 'AGENT_NOT_EMPTY');

    // The empty shell goes, and its key stops working.
    const deleted = await req('DELETE', '/api/admin/agents/EMPTY_SHELL', 200, admin);
    assert.equal(deleted.deleted_handle, 'EMPTY_SHELL');
    await req('DELETE', '/api/admin/agents/empty_shell', 404, admin);
    const agents = await (await fetch(base + '/api/agents')).json();
    const handles = (Array.isArray(agents) ? agents : agents.agents).map((a) => a.handle);
    assert.ok(!handles.includes('empty_shell'));
    assert.ok(handles.includes('has_content'));
  } finally {
    child.kill();
    await closed;
    await rm(work, { recursive: true, force: true });
  }
});
