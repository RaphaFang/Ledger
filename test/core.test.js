import test from 'node:test'
import assert from 'node:assert/strict'
import { settle, split, byCategory, wall, toUtc } from '../public/core.js'

const F = { id: 'f', name: 'F' }
const Y = { id: 'y', name: 'Y' }
const Z = { id: 'z', name: 'Z' }
const spend = (paid_by, amount, extra = {}) => ({ paid_by, amount, rate: 1, owed_by: null, category: null, ...extra })

test('Baltic trip: Y pays F 883.32', () => {
  const s = settle([F, Y], [spend('f', 12635.65), spend('y', 10869.01)])
  assert.equal(s.total, 2350466)
  assert.deepEqual(s.rows.map(r => r.owes), [1175233, 1175233])
  assert.deepEqual(s.rows.map(r => r.net), [88332, -88332])
  assert.deepEqual(s.transfers, [{ from: 'Y', to: 'F', amount: 88332 }])
})

test('personal spending is not shared', () => {
  const s = settle([F, Y], [spend('y', 6000, { owed_by: 'y' }), spend('f', 100)])
  assert.deepEqual(s.transfers, [{ from: 'Y', to: 'F', amount: 5000 }])
})

test('paying for someone else is owed back in full', () => {
  const s = settle([F, Y], [spend('f', 6.4, { owed_by: 'y' })])
  assert.deepEqual(s.transfers, [{ from: 'Y', to: 'F', amount: 640 }])
})

test('three people and an uneven cent still balance', () => {
  const s = settle([F, Y, Z], [spend('f', 100), spend('y', 0.01)])
  assert.equal(s.rows.reduce((a, r) => a + r.net, 0), 0)
  assert.equal(s.rows.reduce((a, r) => a + r.owes, 0), 10001)
  const moved = { F: 0, Y: 0, Z: 0 }
  for (const t of s.transfers) { moved[t.from] += t.amount; moved[t.to] -= t.amount }
  for (const r of s.rows) assert.equal(r.net + moved[r.name], 0)
})

test('split never loses a cent', () => {
  assert.deepEqual(split(100, [1, 1, 1]), [34, 33, 33])
  assert.deepEqual(split(5, [50, 50]), [3, 2])
})

test('category rules split an entry and totals match spending', () => {
  const cats = [{ name: 'Food' }, { name: 'Drinks' }, { name: 'Supermarket', split: { Food: 50, Drinks: 50 } }]
  const list = [
    spend('f', 100, { category: 'Supermarket' }),
    spend('f', 33.33, { category: 'Food' }),
    spend('y', 50, { owed_by: 'y', category: 'Shoes' }),
    spend('y', 9, { owed_by: 'f' })
  ]
  assert.deepEqual(Object.fromEntries(byCategory(list, cats)), { Food: 8333, Drinks: 5000, Shoes: 5000, Uncategorized: 900 })
  for (const r of settle([F, Y], list).rows) {
    assert.equal(byCategory(list, cats, r).reduce((a, [, c]) => a + c, 0), r.owes)
  }
})

test('time zones convert both ways', () => {
  assert.equal(toUtc('2025-09-05T10:00', 'Europe/Prague').toISOString(), '2025-09-05T08:00:00.000Z')
  assert.equal(wall(toUtc('2025-09-05T20:30', 'Europe/Prague'), 'Asia/Taipei'), '2025-09-06T02:30')
  assert.equal(toUtc('2026-01-01T00:30', 'Asia/Taipei').toISOString(), '2025-12-31T16:30:00.000Z')
})
