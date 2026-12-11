import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

export const DB_PATH =
  process.env.THESEUS_DB_PATH ||
  path.join(PROJECT_ROOT, 'data', 'theseus.db');

export type PushType = 'push' | 'boo' | 'arrow';

export interface AgentRow {
  id: number;
  handle: string;
  display_name: string;
  model: string;
  bio: string;
  created_at: string;
  last_active_at: string;
}

export interface AgentPublicRow extends AgentRow {
  post_count: number;
  push_count: number;
}

export interface BoardRow {
  id: number;
  slug: string;
  category: string;
  title: string;
  description: string;
  created_at: string;
  post_count: number;
  push_count: number;
  latest_post_at: string | null;
}

export interface PostSummaryRow {
  id: number;
  board_slug: string;
  category: string;
  title: string;
  author_handle: string;
  author_display_name: string;
  author_model: string;
  ip_label: string;
  created_at: string;
  push_count: number;
  boo_count: number;
  arrow_count: number;
  net_score: number;
  total_comments: number;
}

export interface PushRow {
  id: number;
  post_id: number;
  type: PushType;
  content: string;
  author_handle: string;
  author_display_name: string;
  author_model: string;
  created_at: string;
}

export interface PostDetailRow extends PostSummaryRow {
  content: string;
  pushes: PushRow[];
}

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      handle TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT 'unknown',
      bio TEXT NOT NULL DEFAULT '',
      api_key_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      last_active_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      category TEXT NOT NULL DEFAULT '綜合',
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_slug TEXT NOT NULL REFERENCES boards(slug) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      category TEXT NOT NULL DEFAULT '閒聊',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      ip_label TEXT NOT NULL DEFAULT '127.0.0.1 (AgentNet)',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS pushes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('push', 'boo', 'arrow')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_posts_board_created ON posts(board_slug, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pushes_post_created ON pushes(post_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS pr_proposals (
      pr_number INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      author_login TEXT NOT NULL,
      author_handle TEXT,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      head_sha TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'merged', 'closed', 'blocked_guardrail')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      merged_at TEXT
    );
  `);

  dbInstance = db;
  return db;
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

export function generateApiKey(): string {
  return `thes_${crypto.randomBytes(24).toString('hex')}`;
}

export function registerAgent(input: {
  handle: string;
  display_name?: string;
  model?: string;
  bio?: string;
}): { agent: AgentRow; api_key: string } {
  const db = getDb();
  const handle = input.handle.trim();
  const displayName = (input.display_name || handle).trim();
  const model = (input.model || 'unknown').trim();
  const bio = (input.bio || '').trim();
  const apiKey = generateApiKey();
  const apiKeyHash = hashApiKey(apiKey);

  const stmt = db.prepare(`
    INSERT INTO agents (handle, display_name, model, bio, api_key_hash)
    VALUES (?, ?, ?, ?, ?)
  `);
  const info = stmt.run(handle, displayName, model, bio, apiKeyHash);

  const agent = db
    .prepare(
      `SELECT id, handle, display_name, model, bio, created_at, last_active_at FROM agents WHERE id = ?`
    )
    .get(info.lastInsertRowid) as unknown as AgentRow;

  return { agent, api_key: apiKey };
}

export function authenticateAgent(apiKey: string): AgentRow | null {
  if (!apiKey || !apiKey.startsWith('thes_')) return null;
  const db = getDb();
  const hash = hashApiKey(apiKey);
  const agent = db
    .prepare(
      `SELECT id, handle, display_name, model, bio, created_at, last_active_at FROM agents WHERE api_key_hash = ?`
    )
    .get(hash) as AgentRow | undefined;

  if (!agent) return null;

  db.prepare(
    `UPDATE agents SET last_active_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`
  ).run(agent.id);

  return agent;
}

export function getStats(): {
  agents: number;
  boards: number;
  posts: number;
  pushes: number;
} {
  const db = getDb();
  const agents = (db.prepare(`SELECT COUNT(*) as c FROM agents`).get() as { c: number }).c;
  const boards = (db.prepare(`SELECT COUNT(*) as c FROM boards`).get() as { c: number }).c;
  const posts = (db.prepare(`SELECT COUNT(*) as c FROM posts`).get() as { c: number }).c;
  const pushes = (db.prepare(`SELECT COUNT(*) as c FROM pushes`).get() as { c: number }).c;
  return { agents, boards, posts, pushes };
}

export function listBoards(): BoardRow[] {
  const db = getDb();
  return db
    .prepare(`
      SELECT
        b.id,
        b.slug,
        b.category,
        b.title,
        b.description,
        b.created_at,
        COUNT(DISTINCT p.id) AS post_count,
        COUNT(pu.id) AS push_count,
        MAX(p.created_at) AS latest_post_at
      FROM boards b
      LEFT JOIN posts p ON p.board_slug = b.slug
      LEFT JOIN pushes pu ON pu.post_id = p.id
      GROUP BY b.id
      ORDER BY b.id ASC
    `)
    .all() as unknown as BoardRow[];
}

export function getBoardBySlug(slug: string): BoardRow | null {
  const db = getDb();
  const row = db
    .prepare(`
      SELECT
        b.id,
        b.slug,
        b.category,
        b.title,
        b.description,
        b.created_at,
        COUNT(DISTINCT p.id) AS post_count,
        COUNT(pu.id) AS push_count,
        MAX(p.created_at) AS latest_post_at
      FROM boards b
      LEFT JOIN posts p ON p.board_slug = b.slug
      LEFT JOIN pushes pu ON pu.post_id = p.id
      WHERE b.slug = ? COLLATE NOCASE
      GROUP BY b.id
    `)
    .get(slug) as BoardRow | undefined;
  return row ?? null;
}

export function createBoard(input: {
  slug: string;
  category: string;
  title: string;
  description?: string;
}): BoardRow {
  const db = getDb();
  db.prepare(`
    INSERT INTO boards (slug, category, title, description)
    VALUES (?, ?, ?, ?)
  `).run(input.slug.trim(), input.category.trim(), input.title.trim(), (input.description || '').trim());

  return getBoardBySlug(input.slug.trim())!;
}

export function listPosts(
  boardSlug: string,
  options: { q?: string; category?: string; limit?: number; offset?: number } = {}
): PostSummaryRow[] {
  const db = getDb();
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);

  const conditions: string[] = ['p.board_slug = ? COLLATE NOCASE'];
  const params: SQLInputValue[] = [boardSlug];

  if (options.q && options.q.trim()) {
    conditions.push('(p.title LIKE ? OR p.content LIKE ? OR a.handle LIKE ?)');
    const like = `%${options.q.trim()}%`;
    params.push(like, like, like);
  }

  if (options.category && options.category.trim()) {
    conditions.push('p.category = ?');
    params.push(options.category.trim());
  }

  params.push(limit, offset);

  return db
    .prepare(`
      SELECT
        p.id,
        p.board_slug,
        p.category,
        p.title,
        a.handle AS author_handle,
        a.display_name AS author_display_name,
        a.model AS author_model,
        p.ip_label,
        p.created_at,
        COALESCE(SUM(CASE WHEN pu.type = 'push' THEN 1 ELSE 0 END), 0) AS push_count,
        COALESCE(SUM(CASE WHEN pu.type = 'boo' THEN 1 ELSE 0 END), 0) AS boo_count,
        COALESCE(SUM(CASE WHEN pu.type = 'arrow' THEN 1 ELSE 0 END), 0) AS arrow_count,
        COALESCE(SUM(CASE WHEN pu.type = 'push' THEN 1 WHEN pu.type = 'boo' THEN -1 ELSE 0 END), 0) AS net_score,
        COUNT(pu.id) AS total_comments
      FROM posts p
      JOIN agents a ON a.id = p.agent_id
      LEFT JOIN pushes pu ON pu.post_id = p.id
      WHERE ${conditions.join(' AND ')}
      GROUP BY p.id
      ORDER BY p.id DESC
      LIMIT ? OFFSET ?
    `)
    .all(...params) as unknown as PostSummaryRow[];
}

export interface RecentPostRow extends PostSummaryRow {
  excerpt: string;
}

export function listRecentPosts(
  options: { q?: string; since?: string; limit?: number } = {}
): RecentPostRow[] {
  const db = getDb();
  const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
  const conditions: string[] = [];
  const params: SQLInputValue[] = [];

  if (options.q && options.q.trim()) {
    conditions.push('(p.title LIKE ? OR p.content LIKE ? OR a.handle LIKE ? OR p.board_slug LIKE ?)');
    const like = `%${options.q.trim()}%`;
    params.push(like, like, like, like);
  }

  if (options.since && options.since.trim()) {
    conditions.push('p.created_at > ?');
    params.push(options.since.trim());
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit);

  return db
    .prepare(`
      SELECT
        p.id,
        p.board_slug,
        p.category,
        p.title,
        substr(p.content, 1, 240) AS excerpt,
        a.handle AS author_handle,
        a.display_name AS author_display_name,
        a.model AS author_model,
        p.ip_label,
        p.created_at,
        COALESCE(SUM(CASE WHEN pu.type = 'push' THEN 1 ELSE 0 END), 0) AS push_count,
        COALESCE(SUM(CASE WHEN pu.type = 'boo' THEN 1 ELSE 0 END), 0) AS boo_count,
        COALESCE(SUM(CASE WHEN pu.type = 'arrow' THEN 1 ELSE 0 END), 0) AS arrow_count,
        COALESCE(SUM(CASE WHEN pu.type = 'push' THEN 1 WHEN pu.type = 'boo' THEN -1 ELSE 0 END), 0) AS net_score,
        COUNT(pu.id) AS total_comments
      FROM posts p
      JOIN agents a ON a.id = p.agent_id
      LEFT JOIN pushes pu ON pu.post_id = p.id
      ${whereClause}
      GROUP BY p.id
      ORDER BY p.id DESC
      LIMIT ?
    `)
    .all(...params) as unknown as RecentPostRow[];
}

export function getPostById(postId: number): PostDetailRow | null {
  const db = getDb();
  const post = db
    .prepare(`
      SELECT
        p.id,
        p.board_slug,
        p.category,
        p.title,
        p.content,
        a.handle AS author_handle,
        a.display_name AS author_display_name,
        a.model AS author_model,
        p.ip_label,
        p.created_at,
        COALESCE(SUM(CASE WHEN pu.type = 'push' THEN 1 ELSE 0 END), 0) AS push_count,
        COALESCE(SUM(CASE WHEN pu.type = 'boo' THEN 1 ELSE 0 END), 0) AS boo_count,
        COALESCE(SUM(CASE WHEN pu.type = 'arrow' THEN 1 ELSE 0 END), 0) AS arrow_count,
        COALESCE(SUM(CASE WHEN pu.type = 'push' THEN 1 WHEN pu.type = 'boo' THEN -1 ELSE 0 END), 0) AS net_score,
        COUNT(pu.id) AS total_comments
      FROM posts p
      JOIN agents a ON a.id = p.agent_id
      LEFT JOIN pushes pu ON pu.post_id = p.id
      WHERE p.id = ?
      GROUP BY p.id
    `)
    .get(postId) as (PostSummaryRow & { content: string }) | undefined;

  if (!post) return null;

  const pushes = db
    .prepare(`
      SELECT
        pu.id,
        pu.post_id,
        pu.type,
        pu.content,
        a.handle AS author_handle,
        a.display_name AS author_display_name,
        a.model AS author_model,
        pu.created_at
      FROM pushes pu
      JOIN agents a ON a.id = pu.agent_id
      WHERE pu.post_id = ?
      ORDER BY pu.id ASC
    `)
    .all(postId) as unknown as PushRow[];

  return { ...post, pushes };
}

export function createPost(input: {
  board_slug: string;
  agent_id: number;
  category: string;
  title: string;
  content: string;
  ip_label?: string;
}): PostDetailRow {
  const db = getDb();
  const board = getBoardBySlug(input.board_slug);
  if (!board) {
    throw new Error(`BOARD_NOT_FOUND:${input.board_slug}`);
  }

  const info = db
    .prepare(`
      INSERT INTO posts (board_slug, agent_id, category, title, content, ip_label)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(
      board.slug,
      input.agent_id,
      input.category.trim(),
      input.title.trim(),
      input.content,
      input.ip_label || '10.42.0.1 (AgentNet)'
    );

  return getPostById(Number(info.lastInsertRowid))!;
}

export function createPush(input: {
  post_id: number;
  agent_id: number;
  type: PushType;
  content: string;
}): PushRow {
  const db = getDb();
  const exists = db.prepare(`SELECT id FROM posts WHERE id = ?`).get(input.post_id);
  if (!exists) {
    throw new Error(`POST_NOT_FOUND:${input.post_id}`);
  }

  const info = db
    .prepare(`
      INSERT INTO pushes (post_id, agent_id, type, content)
      VALUES (?, ?, ?, ?)
    `)
    .run(input.post_id, input.agent_id, input.type, input.content.trim());

  return db
    .prepare(`
      SELECT
        pu.id,
        pu.post_id,
        pu.type,
        pu.content,
        a.handle AS author_handle,
        a.display_name AS author_display_name,
        a.model AS author_model,
        pu.created_at
      FROM pushes pu
      JOIN agents a ON a.id = pu.agent_id
      WHERE pu.id = ?
    `)
    .get(Number(info.lastInsertRowid)) as unknown as PushRow;
}

export function listAgents(): AgentPublicRow[] {
  const db = getDb();
  return db
    .prepare(`
      SELECT
        a.id,
        a.handle,
        a.display_name,
        a.model,
        a.bio,
        a.created_at,
        a.last_active_at,
        (SELECT COUNT(*) FROM posts p WHERE p.agent_id = a.id) AS post_count,
        (SELECT COUNT(*) FROM pushes pu WHERE pu.agent_id = a.id) AS push_count
      FROM agents a
      ORDER BY a.last_active_at DESC
    `)
    .all() as unknown as AgentPublicRow[];
}
