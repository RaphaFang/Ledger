import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { openDb } from './db.js'

const TABLES = { books: 'id', members: 'id', expenses: 'book_id, t.id' }
const DAY = 23.5 * 36e5

export async function dump(sql) {
  const columns = Object.entries(TABLES).map(([table, key]) =>
    `(SELECT to_json(list(t ORDER BY t.${key})) FROM (SELECT COLUMNS(*)::VARCHAR FROM ${table}) t) AS ${table}`)
  const [row] = await sql(`SELECT ${columns.join(', ')}`)
  return Object.fromEntries(Object.keys(TABLES).map(t => [t, JSON.parse(row[t] || '[]')]))
}

export async function restore(sql, data) {
  if ((await sql('SELECT 1 AS x FROM books LIMIT 1')).length) throw new Error('This database already has books. Restore into an empty one')
  await sql('BEGIN')
  try {
    for (const table of Object.keys(TABLES)) {
      const columns = await sql(`SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_name = '${table}' ORDER BY ordinal_position`)
      const slots = columns.map((c, i) => `$${i + 1}::${c.type}`).join(', ')
      for (const row of data[table]) await sql(`INSERT INTO ${table} VALUES (${slots})`, columns.map(c => row[c.name] ?? null))
    }
    await sql('COMMIT')
  } catch (e) {
    await sql('ROLLBACK')
    throw e
  }
}

export async function backUp(sql, send, now = Date.now()) {
  const [last] = await sql('SELECT hash, sent_at FROM backups')
  if (last && now - Number(last.sent_at) < DAY) return false
  const data = await dump(sql)
  if (!data.books.length) return false
  const json = JSON.stringify(data)
  const hash = createHash('sha256').update(json).digest('hex')
  if (hash === last?.hash) return false
  await send({
    date: new Date(now).toISOString().slice(0, 10), books: data.books.length, entries: data.expenses.length, file: gzipSync(json)
  })
  await sql('INSERT INTO backups VALUES (1, $1, $2::BIGINT) ON CONFLICT (id) DO UPDATE SET hash = excluded.hash, sent_at = excluded.sent_at', [hash, String(now)])
  return true
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let db
  try {
    const data = JSON.parse(gunzipSync(readFileSync(process.argv[2] || 0)))
    db = await openDb(process.env.DB_PATH || 'data/duck.db').catch(e => {
      throw new Error(/lock/i.test(e.message) ? 'The app is still running. Stop it first, then restore' : e.message)
    })
    await restore(db.sql, data)
    console.log(`Restored ${data.books.length} books and ${data.expenses.length} entries`)
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
  await db?.close()
}
