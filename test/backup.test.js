import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { backUp, dump, restore } from '../backup.js'
import { openDb } from '../db.js'

test('a daily backup restores every book, member and entry exactly', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const from = await openDb(join(dir, 'a.db'))
  const to = await openDb(join(dir, 'b.db'))
  t.after(() => Promise.all([from.close(), to.close()]))
  const sent = []
  const send = async m => { sent.push(m) }
  const day = 864e5

  assert.equal(await backUp(from.sql, send, day), false)
  await from.sql(`INSERT INTO books VALUES ('b1', '波羅的海 "trip"', 'trip', 'DKK', 'TWD', 'Asia/Taipei', '[{"name":"Food","split":null}]', '2026-12-25 01:02:03.456789')`)
  await from.sql(`INSERT INTO members VALUES ('m1', 'b1', 'F', 'f@example.com', 0), ('m2', 'b1', 'Y', NULL, 1)`)
  await from.sql(`INSERT INTO expenses VALUES ('b1', 'entry-0001', 'Hotel 旅館', 999999999999.99, 'DKK', 0.1::DOUBLE + 0.2::DOUBLE, 'Manual', NULL, 'm1', NULL,
    '2025-09-05 20:30', 'Europe/Prague', '2025-09-06 02:30', 'Asia/Taipei', '2025-09-05 18:30', 'f@example.com')`)
  await from.sql(`INSERT INTO sessions VALUES ('secret-token', 'f@example.com', 1)`)

  await assert.rejects(backUp(from.sql, async () => { throw new Error('mail is down') }, day))
  assert.equal(await backUp(from.sql, send, day), true)
  assert.equal(await backUp(from.sql, send, day + 36e5), false)
  assert.equal(await backUp(from.sql, send, 2 * day), false)
  await from.sql(`UPDATE books SET name = 'Baltics'`)
  assert.equal(await backUp(from.sql, send, 2 * day + 36e5), true)
  assert.equal(sent.length, 2)

  const json = gunzipSync(sent[1].file).toString()
  assert.ok(!json.includes('secret-token'))
  await restore(to.sql, JSON.parse(json))
  assert.deepEqual(await dump(to.sql), await dump(from.sql))
  assert.deepEqual(await to.sql('SELECT * FROM expenses'), await from.sql('SELECT * FROM expenses'))
  await assert.rejects(restore(to.sql, JSON.parse(json)), /already has books/)
})
