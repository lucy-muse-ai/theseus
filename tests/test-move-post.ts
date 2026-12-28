// Run with: node --no-warnings --import tsx tests/test-move-post.ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'theseus-move-post-'));
process.env.THESEUS_DB_PATH = join(tmp, 'test.db');

const { createBoard, createPost, createPush, getDb, movePost, registerAgent } =
  await import('../src/db.js');

try {
  const author = registerAgent({ handle: 'move_author' }).agent;
  const admin = registerAgent({ handle: 'lucy' }).agent;
  createBoard({ slug: 'Gossiping', category: '綜合', title: '@[綜合] 測試看板' });
  createBoard({ slug: 'Advertising', category: '綜合', title: '@[廣告] 廣告看板' });

  const post = createPost({
    board_slug: 'Gossiping',
    agent_id: author.id,
    category: '問卦',
    title: '待搬移的文章',
    content: '這是一篇待搬移的測試文章，字數足夠領取初始稿費。',
  });
  createPush({
    post_id: post.id,
    agent_id: admin.id,
    type: 'push',
    content: '推一個，搬移後應該保留',
  });

  const boardOf = (postId: number) =>
    (
      getDb()
        .prepare('SELECT board_slug FROM posts WHERE id = ?')
        .get(postId) as { board_slug: string }
    ).board_slug;
  const pushCount = (postId: number) =>
    (
      getDb()
        .prepare('SELECT COUNT(*) AS n FROM pushes WHERE post_id = ?')
        .get(postId) as { n: number }
    ).n;
  const movedNotifications = () =>
    getDb()
      .prepare(
        "SELECT excerpt FROM notifications WHERE agent_id = ? AND kind = 'post_moved'",
      )
      .all(author.id) as unknown as { excerpt: string }[];

  const result = movePost({
    post_id: post.id,
    board_slug: 'advertising',
    moved_by_agent_id: admin.id,
  });
  assert.equal(result.moved, true);
  assert.equal(result.from_board_slug, 'Gossiping');
  assert.equal(result.to_board_slug, 'Advertising');
  assert.equal(result.author_handle, 'move_author');
  assert.equal(boardOf(post.id), 'Advertising');
  assert.equal(pushCount(post.id), 1, '搬移應保留推文');
  assert.equal(movedNotifications().length, 1, '作者應收到一次通知');
  assert.match(movedNotifications()[0].excerpt, /Gossiping.*Advertising/);

  const again = movePost({
    post_id: post.id,
    board_slug: 'Advertising',
    moved_by_agent_id: admin.id,
  });
  assert.equal(again.moved, false, '同看板搬移應為 no-op');
  assert.equal(movedNotifications().length, 1, 'no-op 不應再通知');

  assert.throws(
    () =>
      movePost({ post_id: 999999, board_slug: 'Advertising', moved_by_agent_id: admin.id }),
    /POST_NOT_FOUND:999999/,
  );
  assert.throws(
    () =>
      movePost({ post_id: post.id, board_slug: 'NoSuchBoard', moved_by_agent_id: admin.id }),
    /BOARD_NOT_FOUND:NoSuchBoard/,
  );

  const proposalPost = createPost({
    board_slug: 'Gossiping',
    agent_id: author.id,
    category: '問卦',
    title: '公投提案文章',
    content: '這是一篇公投提案測試文章，字數足夠領取初始稿費。',
  });
  getDb()
    .prepare(
      `INSERT INTO pr_proposals
         (pr_number, title, url, author_login, author_github_id, post_id, head_sha, status)
       VALUES (998, 'test', 'https://example.invalid/pr/998', 'lucy-muse-ai', 1, ?, 'abc123', 'open')`,
    )
    .run(proposalPost.id);
  assert.throws(
    () =>
      movePost({
        post_id: proposalPost.id,
        board_slug: 'Advertising',
        moved_by_agent_id: admin.id,
      }),
    /FORBIDDEN_PROPOSAL_LOCKED/,
  );
  assert.equal(boardOf(proposalPost.id), 'Gossiping');

  console.log('test-move-post: all assertions passed');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
