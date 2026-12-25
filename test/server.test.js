import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server.js'
import { settle } from '../public/core.js'

test('two people share one book, outsiders are kept out, data survives a restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const sent = {}
  const options = {
    dbPath: join(dir, 'duck.db'), allowed: ['f@example.com', 'x@example.com'],
    sendCode: async (email, code) => { sent[email] = code },
    fetchRate: async (date, base) => base === 'DKK' ? { rate: 4.7838, date } : null
  }
  let app
  let origin
  const start = async () => {
    app = await createApp(options)
    await new Promise(r => app.server.listen(0, '127.0.0.1', r))
    origin = `http://127.0.0.1:${app.server.address().port}`
  }
  const stop = async () => {
    app.server.closeAllConnections()
    await new Promise(r => app.server.close(r))
    await app.close()
  }
  const call = async (method, path, body, cookie = '') => {
    const res = await fetch(origin + path, {
      method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body)
    })
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0], data: await res.json() }
  }
  const signIn = async email => {
    await call('POST', '/api/login', { email })
    return (await call('POST', '/api/verify', { email, code: sent[email] })).cookie
  }

  await start()
  assert.equal((await call('GET', '/api/me')).status, 401)
  assert.equal((await call('POST', '/api/login', { email: 'y@example.com' })).status, 200)
  assert.equal(sent['y@example.com'], undefined)

  await call('POST', '/api/login', { email: 'f@example.com' })
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/verify', { email: 'f@example.com', code: 'nope' })).status, 400)
  assert.equal((await call('POST', '/api/verify', { email: 'f@example.com', code: sent['f@example.com'] })).status, 400)

  const f = await signIn('f@example.com')
  const setup = {
    mode: 'trip', name: '波羅的海', currency: 'DKK', settle_currency: 'DKK', home_tz: 'Asia/Taipei',
    categories: [{ name: 'Food' }, { name: 'Drinks' }, { name: 'Supermarket', split: { Food: 50, Drinks: 50 } }],
    members: [{ name: 'F', email: 'f@example.com' }, { name: 'Y', email: 'Y@example.com' }]
  }
  assert.equal((await call('POST', '/api/books', { ...setup, categories: [{ name: 'Food' }, { name: 'S', split: { Food: 40 } }] }, f)).status, 400)
  const { id } = (await call('POST', '/api/books', setup, f)).data
  const path = `/api/books/${id}`

  const y = await signIn('y@example.com')
  const x = await signIn('x@example.com')
  assert.equal((await call('GET', path, null, x)).status, 404)
  assert.deepEqual((await call('GET', '/api/me', null, y)).data.books, [{ id, name: '波羅的海', mode: 'trip', members: 2 }])
  assert.deepEqual((await call('GET', '/api/me', null, x)).data.books, [])
  let book = (await call('GET', path, null, y)).data
  const [F, Y] = book.members

  const entry = { name: 'Hotel 旅館', amount: 12635.65, currency: 'DKK', category: 'Supermarket', paid_by: F.id, owed_by: null, local_time: '2025-09-05T20:30', local_tz: 'Europe/Prague' }
  assert.equal((await call('PUT', `${path}/expenses/entry-0001`, entry, x)).status, 404)
  assert.equal((await call('PUT', `${path}/expenses/entry-0001`, { ...entry, paid_by: 'nobody' }, f)).status, 400)
  assert.equal((await call('PUT', `${path}/expenses/entry-0001`, { ...entry, amount: 1 }, f)).status, 200)
  assert.equal((await call('PUT', `${path}/expenses/entry-0001`, entry, f)).status, 200)
  assert.equal((await call('PUT', `${path}/expenses/entry-0002`, { ...entry, amount: 10869.01, paid_by: Y.id }, y)).status, 200)
  assert.equal((await call('PUT', path, { ...setup, members: book.members, removed: [Y.id] }, f)).status, 409)
  assert.equal((await call('PUT', path, { ...setup, name: 'Baltics', members: book.members }, y)).status, 200)

  assert.equal((await call('GET', '/api/rate?base=DKK&quote=TWD&date=2025-09-05', null, f)).data.rate, 4.7838)
  assert.equal((await call('GET', '/api/rate?base=AAA&quote=TWD&date=2025-09-05', null, f)).status, 404)

  await stop()
  await start()
  t.after(stop)
  book = (await call('GET', path, null, y)).data
  assert.equal(book.name, 'Baltics')
  assert.equal(book.expenses.length, 2)
  assert.equal(book.expenses[0].home_time, '2025-09-06T02:30')
  assert.deepEqual(settle(book.members, book.expenses).transfers, [{ from: 'Y', to: 'F', amount: 88332 }])

  assert.equal((await call('DELETE', `${path}/expenses/entry-0002`, {}, x)).status, 404)
  assert.equal((await call('DELETE', `${path}/expenses/entry-0002`, {}, f)).status, 200)
  assert.equal((await call('GET', path, null, f)).data.expenses.length, 1)
  await call('POST', '/api/logout', {}, f)
  assert.equal((await call('GET', '/api/me', null, f)).status, 401)
})
