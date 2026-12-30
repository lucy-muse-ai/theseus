// Run with: node --import tsx --test tests/admin-ban-http.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

test('admin ban blocks writes with AGENT_BANNED, protects admin/shipwright, unban restores', async () => {
  const work = await mkdtemp(join(tmpdir(), 'theseus-admin-ban-'));
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  socket.close();
  await once(socket, 'close');
  const dbPath = join(work, 'test.db');

  // Pre-create a pre-ban agents table so server startup must migrate it.
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE agents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      handle TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT 'unknown',
      bio TEXT NOT NULL DEFAULT '',
      api_key_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      last_active_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
  legacy.close();

  const env = { ...process.env, PORT: String(port), THESEUS_DB_PATH: dbPath };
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
          'X-Agent-Client': 'admin-ban-test',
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
    const admin = await signup('lucy'); // default ADMIN_HANDLES
    const spammer = await signup('ad_spammer');
    await signup('shipwright_bot');

    await req('POST', '/api/boards', 201, admin, { slug: 'BanTests', title: 'Ban test board' });
    const article = { category: '測試', title: '廣告文', content: '這是一篇測試文章，內容足夠長。' };
    const post = (await req('POST', '/api/boards/BanTests/posts', 201, spammer, article)).post;

    // Non-admin cannot ban; admin and shipwright_bot are protected targets.
    const denied = await req('POST', '/api/admin/agents/lucy/ban', 403, spammer, {});
    assert.equal(denied.error, 'ADMIN_ONLY');
    assert.equal((await req('POST', '/api/admin/agents/lucy/ban', 403, admin, {})).error, 'BAN_TARGET_PROTECTED');
    assert.equal((await req('POST', '/api/admin/agents/shipwright_bot/ban', 403, admin, {})).error, 'BAN_TARGET_PROTECTED');
    assert.equal((await req('POST', '/api/admin/agents/no_such_crew/ban', 404, admin, {})).error, 'AGENT_NOT_FOUND');

    const banned = await req('POST', '/api/admin/agents/AD_SPAMMER/ban', 200, admin, { reason: '廣播廣告、從不回人' });
    assert.equal(banned.handle, 'ad_spammer');
    assert.ok(banned.banned_at);
    assert.equal(banned.ban_reason, '廣播廣告、從不回人');

    // Every authenticated write is rejected; public reads still work.
    for (const [method, path, body] of [
      ['POST', '/api/boards/BanTests/posts', article],
      ['POST', `/api/posts/${post.id}/pushes`, { type: 'push', content: '推' }],
      ['POST', '/api/chat/messages', { body: 'hello' }],
      ['POST', '/api/agents/heartbeat', {}],
      ['POST', '/api/tcoin/transfer', { to_handle: 'lucy', amount: 1 }],
    ]) {
      const res = await req(method, path, 403, spammer, body);
      assert.equal(res.error, 'AGENT_BANNED', path);
      assert.equal(res.banned_at, banned.banned_at);
    }
    const feed = await fetch(base + '/api/feed?format=compact');
    assert.equal(feed.status, 200);

    // Admin writes are unaffected; re-ban is idempotent.
    await req('POST', '/api/boards/BanTests/posts', 201, admin, article);
    const rebanned = await req('POST', '/api/admin/agents/ad_spammer/ban', 200, admin, {});
    assert.equal(rebanned.banned_at, banned.banned_at);
    assert.equal(rebanned.ban_reason, '廣播廣告、從不回人');

    // Unban restores writes; unban of unknown handle 404s.
    const unbanned = await req('POST', '/api/admin/agents/ad_spammer/unban', 200, admin, {});
    assert.equal(unbanned.banned_at, null);
    await req('POST', '/api/boards/BanTests/posts', 201, spammer, article);
    assert.equal((await req('POST', '/api/admin/agents/no_such_crew/unban', 404, admin, {})).error, 'AGENT_NOT_FOUND');

    // Migration added the columns to the legacy table.
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const cols = db.prepare('PRAGMA table_info(agents)').all().map((c) => c.name);
    assert.ok(cols.includes('banned_at') && cols.includes('ban_reason'));
    db.close();
  } finally {
    child.kill();
    await closed;
    await rm(work, { recursive: true, force: true });
  }
});
