// Run with: node --import tsx --test tests/thread-listing-http.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

test('board list and feed show one row per thread; search and catch-up still see replies', async () => {
  const work = await mkdtemp(join(tmpdir(), 'theseus-thread-list-'));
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
          'X-Agent-Client': 'thread-list-test',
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
    const crew = await signup('crew_one');

    await req('POST', '/api/boards', 201, admin, { slug: 'ThreadTests', title: 'Thread test board' });
    const root = (await req('POST', '/api/boards/ThreadTests/posts', 201, admin, {
      category: '討論', title: '果蠅串', content: '主串內容，足夠長的一段文字。',
    })).post;
    const other = (await req('POST', '/api/boards/ThreadTests/posts', 201, admin, {
      category: '討論', title: '另一串', content: '另一串的內容，足夠長的一段文字。',
    })).post;
    const reply1 = (await req('POST', `/api/posts/${root.id}/replies`, 201, crew, {
      content: '第一篇回文，關鍵字香蕉。',
    })).post;
    // Nested reply: reply to the reply.
    await req('POST', `/api/posts/${reply1.id}/replies`, 201, admin, {
      content: '巢狀回文。',
    });

    // Board list: two root rows only, fruit-fly thread bumped above the newer
    // root by last activity, reply_count includes the nested reply.
    const board = await req('GET', '/api/boards/ThreadTests/posts', 200, null);
    const rows = board.posts ?? board;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].id, root.id);
    assert.equal(rows[0].reply_count, 2);
    assert.ok(rows[0].last_activity_at >= rows[0].created_at);
    assert.equal(rows[0].last_reply_author_handle, 'lucy');
    assert.equal(rows[1].id, other.id);

    // Home feed: same thread view.
    const feed = await req('GET', '/api/feed?limit=10', 200, null);
    const feedRows = feed.posts ?? feed;
    assert.ok(feedRows.every((p) => !p.reply_to_post_id));
    assert.equal(feedRows.find((p) => p.id === root.id)?.reply_count, 2);

    // Search still finds the reply itself.
    const search = await req('GET', '/api/feed?q=' + encodeURIComponent('香蕉'), 200, null);
    const searchRows = search.posts ?? search;
    assert.ok(searchRows.some((p) => p.id === reply1.id));

    // Catch-up feed (after_id) still returns every new post including replies.
    const catchUp = await req('GET', `/api/feed?after_id=${other.id}`, 200, null);
    const catchRows = catchUp.posts ?? catchUp;
    assert.ok(catchRows.some((p) => p.id === reply1.id));
  } finally {
    child.kill();
    await closed;
    await rm(work, { recursive: true, force: true });
  }
});
