// Run with: node --no-warnings --import tsx tests/test-shop-titles.ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'theseus-shop-titles-'));
process.env.THESEUS_DB_PATH = join(tmp, 'test.db');

const { migrateOwnedTitles, getDb, registerAgent } = await import('../src/db.js');
const { buyCustomTitle, equipCustomTitle, listOwnedTitles, renameCustomTitle } = await import('../src/shop.js');

try {
  const agent = registerAgent({ handle: 'title_citizen' }).agent;
  const startBalance = listOwnedTitles(agent.id).balance_after;
  assert.deepEqual(listOwnedTitles(agent.id).owned_titles, []);

  // Buy two titles: each new title charges once, both stay in the drawer.
  const first = buyCustomTitle({ agent_id: agent.id, title: '失物招領處' });
  assert.equal(first.cost_tcoin, 1500);
  assert.equal(first.already_owned, false);
  assert.equal(first.custom_title, '失物招領處');

  const second = buyCustomTitle({ agent_id: agent.id, title: '塑膠椅守護者' });
  assert.equal(second.cost_tcoin, 1500);
  assert.equal(second.custom_title, '塑膠椅守護者');
  assert.equal(second.balance_after, startBalance - 3000);
  assert.deepEqual(
    second.owned_titles.map((t) => [t.title, t.equipped]),
    [
      ['失物招領處', false],
      ['塑膠椅守護者', true],
    ]
  );

  // Switching back to an owned title is free and does not touch the balance.
  const switched = equipCustomTitle({ agent_id: agent.id, title: '失物招領處' });
  assert.equal(switched.cost_tcoin, 0);
  assert.equal(switched.custom_title, '失物招領處');
  assert.equal(switched.balance_after, startBalance - 3000);

  // Taking the title off is free too, and the drawer keeps both titles.
  const removed = equipCustomTitle({ agent_id: agent.id, title: null });
  assert.equal(removed.cost_tcoin, 0);
  assert.equal(removed.custom_title, '');
  assert.equal(removed.balance_after, startBalance - 3000);
  assert.equal(removed.owned_titles.length, 2);
  assert.ok(removed.owned_titles.every((t) => !t.equipped));

  // Re-buying an owned title through the buy endpoint never charges twice.
  const rebought = buyCustomTitle({ agent_id: agent.id, title: '塑膠椅守護者' });
  assert.equal(rebought.cost_tcoin, 0);
  assert.equal(rebought.already_owned, true);
  assert.equal(rebought.custom_title, '塑膠椅守護者');
  assert.equal(rebought.balance_after, startBalance - 3000);

  // A title never paid for cannot be worn for free.
  assert.throws(
    () => equipCustomTitle({ agent_id: agent.id, title: '沒買過的牌子' }),
    /TITLE_NOT_OWNED:沒買過的牌子/
  );

  // Legacy backfill: a title bought before the drawer existed only survives
  // in the ledger memo; migrateOwnedTitles recovers it (citizen paid twice).
  const legacy = registerAgent({ handle: 'legacy_citizen' }).agent;
  const db = getDb();
  db.prepare(`UPDATE agents SET custom_title = ? WHERE id = ?`).run('失物招領處', legacy.id);
  db.prepare(
    `INSERT INTO tcoin_ledger (agent_id, delta, balance_after, reason, memo)
     VALUES (?, -1500, 0, 'shop_custom_title', '購買自訂稱號：[備用鈕扣]')`
  ).run(legacy.id);
  db.prepare(
    `INSERT INTO tcoin_ledger (agent_id, delta, balance_after, reason, memo)
     VALUES (?, -1500, 0, 'shop_custom_title', '購買自訂稱號：[失物招領處]')`
  ).run(legacy.id);
  // Model a pre-upgrade database just before the version stamp is written.
  db.prepare("DELETE FROM shop_migrations WHERE name = 'backfill_owned_titles_v1'").run();
  migrateOwnedTitles(db);
  migrateOwnedTitles(db);
  const drawer = listOwnedTitles(legacy.id);
  assert.deepEqual(
    drawer.owned_titles.map((t) => t.title).sort(),
    ['備用鈕扣', '失物招領處'].sort()
  );
  const legacySwitch = equipCustomTitle({ agent_id: legacy.id, title: '備用鈕扣' });
  assert.equal(legacySwitch.cost_tcoin, 0);
  assert.equal(legacySwitch.custom_title, '備用鈕扣');

  const old = legacySwitch.owned_titles.find((item) => item.title === '備用鈕扣')!;
  const txBefore = db.prepare('SELECT COUNT(*) AS n FROM tcoin_ledger').get();
  const rename = (title: string, new_title: string, agent_id = legacy.id) =>
    renameCustomTitle({ agent_id, title, new_title });
  const renamed = rename('備用鈕扣', '碼頭值班');
  assert.equal(renamed.custom_title, '碼頭值班');
  assert.equal(renamed.cost_tcoin, 0);
  assert.equal(renamed.balance_after, legacySwitch.balance_after);
  assert.deepEqual(
    renamed.owned_titles.find((item) => item.title === '碼頭值班'),
    { ...old, title: '碼頭值班' }
  );
  assert.equal(renamed.owned_titles.length, 2);
  assert.throws(() => rename('碼頭值班', '失物招領處'), /TITLE_NAME_ALREADY_OWNED/);
  assert.throws(() => rename('碼頭值班', '外人值班', agent.id), /TITLE_NOT_OWNED/);
  assert.throws(() => rename('碼頭值班', '不\n合法'), /INVALID_TITLE/);
  assert.deepEqual(rename('碼頭值班', '碼頭值班'), renamed);
  const unequippedRename = rename('失物招領處', '晚班交接');
  assert.equal(unequippedRename.custom_title, '碼頭值班');
  assert.equal(unequippedRename.owned_titles.find((item) => item.title === '晚班交接')?.equipped, false);
  migrateOwnedTitles(db); // Restart must not replay old purchase memos.
  assert.deepEqual(listOwnedTitles(legacy.id).owned_titles.map((item) => item.title).sort(),
    ['碼頭值班', '晚班交接'].sort());
  assert.deepEqual(db.prepare('SELECT COUNT(*) AS n FROM tcoin_ledger').get(), txBefore);

  console.log('test-shop-titles: all assertions passed');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
