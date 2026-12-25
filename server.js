import http from 'node:http'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import nodemailer from 'nodemailer'
import { backUp } from './backup.js'
import { openDb } from './db.js'
import { toUtc, wall } from './public/core.js'

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json'
}
const SESSION_DAYS = 90
const CODE_MINUTES = 10

const sha = s => createHash('sha256').update(s).digest('hex')
const normEmail = s => String(s ?? '').trim().toLowerCase()
const isEmail = s => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(s) && s.length < 200

class Fail extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
const need = (ok, message, status = 400) => { if (!ok) throw new Fail(status, message) }

const text = (v, label, max = 80) => {
  const s = String(v ?? '').trim()
  need(s && s.length <= max, `${label} must be 1 to ${max} characters`)
  return s
}
const currency = v => {
  need(/^[A-Z]{3}$/.test(v), 'Choose a currency')
  return v
}
const zone = v => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: text(v, 'Time zone') })
    return v
  } catch {
    throw new Fail(400, `Unknown time zone: ${v}`)
  }
}
const categoryList = v => {
  need(Array.isArray(v) && v.length <= 60, 'Categories are invalid')
  const out = v.map(c => ({ name: text(c?.name, 'Category name', 40), split: c?.split || null }))
  need(new Set(out.map(c => c.name)).size === out.length, 'Two categories have the same name')
  const plain = new Set(out.filter(c => !c.split).map(c => c.name))
  for (const c of out.filter(c => c.split)) {
    const parts = Object.entries(c.split)
    need(parts.every(([n, p]) => plain.has(n) && Number.isFinite(p) && p > 0), `${c.name} splits into a missing category`)
    need(Math.abs(parts.reduce((a, [, p]) => a + p, 0) - 100) < 0.001, `${c.name} must add up to 100%`)
  }
  return JSON.stringify(out)
}

export async function createApp({ dbPath, allowed = [], sendCode, sendBackup, fetchRate = frankfurter }) {
  const { sql, close } = await openDb(dbPath)
  const codes = new Map()
  const statics = loadStatics()

  const canSignIn = async email =>
    !allowed.length || allowed.includes(email) ||
    (await sql('SELECT 1 AS x FROM members WHERE email = $1 LIMIT 1', [email])).length > 0

  async function login({ body }) {
    const email = normEmail(body.email)
    need(isEmail(email), 'Enter a valid email address')
    const now = Date.now()
    for (const [k, v] of codes) if (v.expires < now) codes.delete(k)
    const entry = codes.get(email)
    need(!entry || entry.sent < 3, 'Too many codes requested. Try again in 10 minutes', 429)
    need(codes.size < 200, 'Too many sign-ins right now. Try again in 10 minutes', 429)
    const code = String(randomInt(1e6)).padStart(6, '0')
    codes.set(email, {
      hash: sha(code), tries: 0, sent: (entry?.sent || 0) + 1,
      expires: entry ? entry.expires : now + CODE_MINUTES * 60000
    })
    if (await canSignIn(email)) {
      try {
        await sendCode(email, code)
      } catch (e) {
        console.error('Email failed:', e.message)
        throw new Fail(502, 'The code could not be emailed. Check the mail settings on the server')
      }
    }
    return {}
  }

  async function verify({ body, req, res }) {
    const email = normEmail(body.email)
    const entry = codes.get(email)
    need(entry && entry.expires > Date.now() && entry.tries < 5, 'That code has expired. Request a new one')
    entry.tries++
    need(entry.hash === sha(String(body.code ?? '').trim()) && await canSignIn(email), 'That code is not right')
    codes.delete(email)
    const token = randomBytes(32).toString('base64url')
    await sql('DELETE FROM sessions WHERE expires < $1::BIGINT', [String(Date.now())])
    await sql('INSERT INTO sessions VALUES ($1, $2, $3::BIGINT)', [sha(token), email, String(Date.now() + SESSION_DAYS * 864e5)])
    setCookie(req, res, token, SESSION_DAYS * 86400)
    return { email }
  }

  async function logout({ req, res }) {
    await sql('DELETE FROM sessions WHERE token = $1', [sha(cookie(req))])
    setCookie(req, res, '', 0)
    return {}
  }

  async function loadBook(id, email) {
    const [book] = await sql(
      'SELECT * EXCLUDE (created_at) FROM books WHERE id = $1 AND id IN (SELECT book_id FROM members WHERE email = $2)', [id, email])
    need(book, 'This book does not exist or is not shared with you', 404)
    book.categories = JSON.parse(book.categories)
    book.members = await sql('SELECT id, name, email FROM members WHERE book_id = $1 ORDER BY position', [id])
    return book
  }

  const listBooks = ({ email }) => sql(
    `SELECT id, name, mode, (SELECT count(*)::INTEGER FROM members m WHERE m.book_id = books.id) AS members
     FROM books WHERE id IN (SELECT book_id FROM members WHERE email = $1) ORDER BY created_at DESC`, [email])

  async function getBook({ params: [id], email }) {
    const book = await loadBook(id, email)
    const expenses = await sql(
      `SELECT * EXCLUDE (book_id, local_time, home_time, utc_time), strftime(local_time, '%Y-%m-%dT%H:%M') AS local_time,
       strftime(home_time, '%Y-%m-%dT%H:%M') AS home_time
       FROM expenses WHERE book_id = $1 ORDER BY utc_time DESC, id`, [id])
    book.expenses = expenses.map(e => ({ ...e, amount: Number(e.amount) }))
    return book
  }

  async function saveBook({ params: [bookId], body, email }) {
    const old = bookId && await loadBook(bookId, email)
    const id = bookId || randomUUID()
    const name = text(body.name, 'Name')
    const base = currency(body.currency)
    const tz = zone(body.home_tz)
    const categories = categoryList(body.categories)
    need(Array.isArray(body.members) && body.members.length && body.members.length <= 30, 'Add at least one person')

    const known = new Map((old?.members || []).map(m => [m.id, m]))
    const removed = (Array.isArray(body.removed) ? body.removed : []).filter(m => known.has(m))
    const incoming = body.members.map(m => ({
      id: known.has(m.id) ? m.id : randomUUID(), name: text(m.name, 'Each person\'s name', 40), email: normEmail(m.email) || null
    })).filter(m => !removed.includes(m.id))
    const ids = new Set(incoming.map(m => m.id))
    const members = [...(old?.members || []).filter(m => !ids.has(m.id) && !removed.includes(m.id)), ...incoming]

    for (const m of members) need(!m.email || isEmail(m.email), `${m.name}'s email is not valid`)
    need(new Set(members.map(m => m.name)).size === members.length, 'Two people have the same name')
    const emails = members.map(m => m.email).filter(Boolean)
    need(new Set(emails).size === emails.length, 'Two people have the same email')
    need(emails.includes(email), 'Keep your own email in this book, or you will lose access to it')
    for (const m of removed) {
      const used = await sql('SELECT 1 AS x FROM expenses WHERE book_id = $1 AND (paid_by = $2 OR owed_by = $2) LIMIT 1', [id, m])
      need(!used.length, `${known.get(m).name} is used in entries. Change those entries first`, 409)
    }

    if (old) {
      await sql('UPDATE books SET name = $2, currency = $3, home_tz = $4, categories = $5 WHERE id = $1', [id, name, base, tz, categories])
    } else {
      need(['trip', 'daily'].includes(body.mode), 'Choose Trip or Daily')
      await sql(`INSERT INTO books (id, name, mode, currency, settle_currency, home_tz, categories) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, name, body.mode, base, currency(body.settle_currency), tz, categories])
    }
    for (const m of removed) await sql('DELETE FROM members WHERE id = $1 AND book_id = $2', [m, id])
    for (const [i, m] of members.entries()) {
      await sql(`INSERT INTO members VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, email = excluded.email, position = excluded.position`, [m.id, id, m.name, m.email, i])
    }
    return { id }
  }

  async function saveExpense({ params: [bookId, id], body, email }) {
    const book = await loadBook(bookId, email)
    need(/^[\w-]{8,64}$/.test(id), 'Entry id is invalid')
    const amount = Number(body.amount)
    need(Number.isFinite(amount) && amount >= 0.01 && amount < 1e12, 'Enter an amount above zero')
    const code = currency(body.currency)
    const same = code === book.settle_currency
    const rate = same ? 1 : Number(body.rate)
    need(Number.isFinite(rate) && rate > 0 && rate < 1e9, `Enter the ${code} to ${book.settle_currency} rate`)
    const member = m => book.members.some(x => x.id === m)
    need(member(body.paid_by), 'Choose who paid')
    need(body.owed_by === null || member(body.owed_by), 'Choose who it was for')
    need(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(body.local_time) && !isNaN(Date.parse(body.local_time + 'Z')), 'Enter a date and time')
    const tz = zone(body.local_tz)
    const utc = toUtc(body.local_time, tz)
    await sql(
      `INSERT INTO expenses VALUES ($1, $2, $3, $4::DECIMAL(18,2), $5, $6::DOUBLE, $7, $8, $9, $10,
       $11::TIMESTAMP, $12, $13::TIMESTAMP, $14, $15::TIMESTAMP, $16)
       ON CONFLICT (book_id, id) DO UPDATE SET name = excluded.name, amount = excluded.amount, currency = excluded.currency,
       rate = excluded.rate, rate_source = excluded.rate_source, category = excluded.category, paid_by = excluded.paid_by,
       owed_by = excluded.owed_by, local_time = excluded.local_time, local_tz = excluded.local_tz, home_time = excluded.home_time,
       home_tz = excluded.home_tz, utc_time = excluded.utc_time, updated_by = excluded.updated_by`,
      [bookId, id, text(body.name, 'Name', 120), amount.toFixed(2), code, String(rate),
        same ? null : text(body.rate_source, 'Rate source'), body.category ? text(body.category, 'Category', 40) : null,
        body.paid_by, body.owed_by, body.local_time, tz, wall(utc, book.home_tz), book.home_tz,
        utc.toISOString().slice(0, 19), email])
    return {}
  }

  async function deleteExpense({ params: [bookId, id], email }) {
    await loadBook(bookId, email)
    await sql('DELETE FROM expenses WHERE book_id = $1 AND id = $2', [bookId, id])
    return {}
  }

  async function getRate({ query }) {
    const base = currency(query.get('base'))
    const quote = currency(query.get('quote'))
    const date = query.get('date')
    need(/^\d{4}-\d\d-\d\d$/.test(date), 'Date is invalid')
    const [hit] = await sql('SELECT rate, rate_date AS date FROM rates WHERE date = $1 AND base = $2 AND quote = $3', [date, base, quote])
    if (hit) return hit
    const found = await fetchRate(date, base, quote).catch(() => null)
    need(found, `No ${base} to ${quote} rate found for this date. Enter it yourself`, 404)
    if (Date.now() - Date.parse(date) > 7 * 864e5) {
      await sql('INSERT INTO rates VALUES ($1, $2, $3, $4::DOUBLE, $5) ON CONFLICT DO NOTHING', [date, base, quote, String(found.rate), found.date])
    }
    return found
  }

  const id = '([\\w-]+)'
  const routes = [
    ['POST', /^\/api\/login$/, login, true],
    ['POST', /^\/api\/verify$/, verify, true],
    ['POST', /^\/api\/logout$/, logout],
    ['GET', /^\/api\/me$/, async ({ email }) => ({ email, books: await listBooks({ email }) })],
    ['POST', /^\/api\/books$/, saveBook],
    ['GET', new RegExp(`^/api/books/${id}$`), getBook],
    ['PUT', new RegExp(`^/api/books/${id}$`), saveBook],
    ['PUT', new RegExp(`^/api/books/${id}/expenses/${id}$`), saveExpense],
    ['DELETE', new RegExp(`^/api/books/${id}/expenses/${id}$`), deleteExpense],
    ['GET', /^\/api\/rate$/, getRate]
  ]

  async function api(req, res, url) {
    for (const [method, pattern, handler, open] of routes) {
      const match = req.method === method && url.pathname.match(pattern)
      if (!match) continue
      let email
      if (!open) {
        const [s] = await sql('SELECT email FROM sessions WHERE token = $1 AND expires > $2::BIGINT', [sha(cookie(req)), String(Date.now())])
        need(s, 'Sign in to continue', 401)
        email = s.email
      }
      const body = method === 'GET' ? null : await readJson(req)
      return handler({ req, res, body, email, params: match.slice(1), query: url.searchParams })
    }
    throw new Fail(404, 'Not found')
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    try {
      const url = new URL(req.url, 'http://localhost')
      if (!url.pathname.startsWith('/api/')) return serve(statics, req, res, url.pathname)
      const data = await api(req, res, url)
      const out = Buffer.from(JSON.stringify(data))
      const zip = out.length > 1000 && /gzip/.test(req.headers['accept-encoding'])
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(zip && { 'Content-Encoding': 'gzip' }) })
      res.end(zip ? gzipSync(out) : out)
    } catch (e) {
      if (!e.status) console.error(e)
      res.writeHead(e.status || 500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: e.status ? e.message : 'Something broke on the server. Try again' }))
    }
  })
  const tick = () => backUp(sql, sendBackup).catch(e => console.error('Backup failed:', e.message))
  const timer = sendBackup && setInterval(tick, 36e5).unref()
  if (sendBackup) tick()
  return { server, close: () => { clearInterval(timer); return close() } }
}

async function readJson(req) {
  need(/^application\/json/.test(req.headers['content-type'] || ''), 'Expected JSON', 415)
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    need(size < 1e5, 'Request is too large', 413)
    chunks.push(c)
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    need(body && typeof body === 'object', 'Expected JSON')
    return body
  } catch {
    throw new Fail(400, 'Expected JSON')
  }
}

const cookie = req => /(?:^|; )session=([\w-]+)/.exec(req.headers.cookie || '')?.[1] || ''

function setCookie(req, res, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
  res.setHeader('Set-Cookie', `session=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`)
}

function loadStatics() {
  const dir = new URL('./public/', import.meta.url)
  return new Map(readdirSync(dir).filter(f => TYPES[extname(f)]).map(f => {
    const raw = readFileSync(new URL(f, dir))
    return ['/' + f, { type: TYPES[extname(f)], raw, br: brotliCompressSync(raw), gzip: gzipSync(raw), etag: `"${sha(raw).slice(0, 16)}"` }]
  }))
}

function serve(statics, req, res, path) {
  const file = statics.get(path === '/' ? '/index.html' : path)
  if (!file) return res.writeHead(404).end('Not found')
  const headers = { ETag: file.etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' }
  if (req.headers['if-none-match'] === file.etag) return res.writeHead(304, headers).end()
  const accept = req.headers['accept-encoding'] || ''
  const enc = /\bbr\b/.test(accept) ? 'br' : /gzip/.test(accept) ? 'gzip' : null
  res.writeHead(200, { ...headers, 'Content-Type': file.type, ...(enc && { 'Content-Encoding': enc }) })
  res.end(enc ? file[enc] : file.raw)
}

async function frankfurter(date, base, quote) {
  const url = `https://api.frankfurter.dev/v2/rates?date=${date}&base=${base}&quotes=${quote}`
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) })
  const [row] = await res.json()
  return row?.rate ? { rate: row.rate, date: row.date } : null
}

function mailer(env) {
  if (!env.SMTP_URL) return { sendCode: async (email, code) => console.log(`Sign-in code for ${email}: ${code}`) }
  const transport = nodemailer.createTransport(env.SMTP_URL)
  return {
    sendCode: (to, code) => transport.sendMail({
      from: env.MAIL_FROM, to, subject: `${code} is your sign-in code`,
      text: `Your sign-in code is ${code}. It works for ${CODE_MINUTES} minutes.`
    }),
    sendBackup: env.BACKUP_TO && (({ date, books, entries, file }) => transport.sendMail({
      from: env.MAIL_FROM, to: env.BACKUP_TO, subject: `Ledger backup ${date}`,
      text: `${books} books, ${entries} entries. Keep this email. The README explains how to restore the attached file.`,
      attachments: [{ filename: `ledger-${date}.json.gz`, content: file }]
    }))
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = process.env
  const allowed = (env.ALLOWED_EMAILS || '').split(',').map(normEmail).filter(Boolean)
  if (env.NODE_ENV === 'production' && !allowed.length) {
    console.error('Set ALLOWED_EMAILS before running in production')
    process.exit(1)
  }
  const { server, close } = await createApp({ dbPath: env.DB_PATH || 'data/duck.db', allowed, ...mailer(env) })
  const port = Number(env.PORT) || 3000
  server.listen(port, env.HOST || '127.0.0.1', () => console.log(`Running on http://localhost:${port}`))
  if (!env.SMTP_URL) console.log('SMTP_URL is not set, so sign-in codes are printed here')
  if (!env.SMTP_URL || !env.BACKUP_TO) console.log('SMTP_URL or BACKUP_TO is not set, so no backups are emailed')
  if (!allowed.length) console.log('ALLOWED_EMAILS is not set, so any email can sign in')
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    server.close(() => close().then(() => process.exit()))
    server.closeAllConnections()
  })
}
