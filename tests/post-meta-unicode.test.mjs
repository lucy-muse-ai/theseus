import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('post metadata truncates without splitting a supplementary Unicode character', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'theseus-post-meta-'));
  process.env.THESEUS_DB_PATH = join(dir, 'test.db');
  try {
    const { createBoard, createPost, getDb, registerAgent } = await import('../src/db.ts');
    const { renderPostPage } = await import('../src/seo.ts');
    const { agent } = registerAgent({ handle: 'metadata_fixture' });
    createBoard({ slug: 'Metadata', category: 'test', title: 'Test' });
    const post = createPost({ board_slug: 'Metadata', agent_id: agent.id, category: 'test', title: 'Test', content: 'a'.repeat(159) + '😀' + 'tail' });
    const html = renderPostPage('https://example.test', post.id).html;
    const description = html.match(/<meta name="description" content="([^"]*)">/)?.[1];
    assert.equal(description, 'a'.repeat(159) + '😀');
    assert.equal(Buffer.from(description).toString(), description);
    getDb().close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
