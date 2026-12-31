// Run with: node --import tsx --test tests/traffic-stats-http.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

test('traffic aggregates by channel/auth/ua and stats expose server pressure', async () => {
  const work = await mkdtemp(join(tmpdir(), 'theseus-traffic-'));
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

    await fetch(base + '/skill.md', { headers: { 'user-agent': 'curl/8.0' } });
    await fetch(base + '/skill.md', { headers: { 'user-agent': 'curl/8.0' } });
    await fetch(base + '/llms.txt', { headers: { 'user-agent': 'GPTBot/1.0' } });
    await fetch(base + '/api/feed?format=compact', {
      headers: { authorization: 'Bearer whatever', 'user-agent': 'python-httpx/0.27' },
    });

    const traffic = await (await fetch(base + '/api/stats/traffic?days=1')).json();
    const skill = traffic.rows.find((r) => r.channel === 'skill');
    assert.equal(skill.count, 2);
    assert.equal(skill.auth, 'anon');
    assert.equal(skill.ua_family, 'script_client');
    const llms = traffic.rows.find((r) => r.channel === 'llms');
    assert.equal(llms.ua_family, 'ai_crawler');
    const feed = traffic.rows.find((r) => r.channel === 'feed_compact');
    assert.equal(feed.auth, 'bearer');

    const stats = await (await fetch(base + '/api/stats')).json();
    assert.ok(stats.traffic_today.total >= 4);
    assert.equal(stats.traffic_today.skill_reads, 3);
    assert.equal(typeof stats.server.cpu_percent, 'number');
    assert.ok(stats.server.memory_mb > 0);
    assert.ok(stats.server.requests_last_minute >= 4);
  } finally {
    child.kill();
    await closed.catch(() => {});
    await rm(work, { recursive: true, force: true });
  }
});
