import { DuckDBInstance } from '@duckdb/node-api'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export async function openDb(path) {
  mkdirSync(dirname(path), { recursive: true })
  const instance = await DuckDBInstance.create(path, { memory_limit: '96MB', threads: '1' })
  const conn = await instance.connect()
  let queue = Promise.resolve()
  const sql = (text, params = []) => {
    const job = queue.then(async () => (await conn.runAndReadAll(text, params)).getRowObjectsJson())
    queue = job.catch(() => {})
    return job
  }

  await sql(`CREATE TABLE IF NOT EXISTS books (
    id VARCHAR PRIMARY KEY, name VARCHAR, mode VARCHAR, currency VARCHAR,
    settle_currency VARCHAR, home_tz VARCHAR, categories VARCHAR, created_at TIMESTAMP DEFAULT now()::TIMESTAMP)`)
  await sql(`CREATE TABLE IF NOT EXISTS members (
    id VARCHAR PRIMARY KEY, book_id VARCHAR, name VARCHAR, email VARCHAR, position INTEGER)`)
  await sql(`CREATE TABLE IF NOT EXISTS expenses (
    book_id VARCHAR, id VARCHAR, name VARCHAR, amount DECIMAL(18,2), currency VARCHAR,
    rate DOUBLE, rate_source VARCHAR, category VARCHAR, paid_by VARCHAR, owed_by VARCHAR,
    local_time TIMESTAMP, local_tz VARCHAR, home_time TIMESTAMP, home_tz VARCHAR, utc_time TIMESTAMP,
    updated_by VARCHAR, PRIMARY KEY (book_id, id))`)
  await sql(`CREATE TABLE IF NOT EXISTS sessions (token VARCHAR PRIMARY KEY, email VARCHAR, expires BIGINT)`)
  await sql(`CREATE TABLE IF NOT EXISTS rates (
    date VARCHAR, base VARCHAR, quote VARCHAR, rate DOUBLE, rate_date VARCHAR, PRIMARY KEY (date, base, quote))`)

  await sql(`CREATE TABLE IF NOT EXISTS backups (id INTEGER PRIMARY KEY, hash VARCHAR, sent_at BIGINT)`)

  const close = async () => {
    await queue
    conn.closeSync()
    instance.closeSync()
  }
  return { sql, close }
}
