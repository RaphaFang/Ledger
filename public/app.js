import { cents, settle, byCategory, wall, toUtc } from './core.js'

const app = document.getElementById('app')
const sheet = document.getElementById('sheet')
const toastBox = document.getElementById('toast')
const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone
const zones = [...new Set([deviceTz, ...Intl.supportedValuesOf('timeZone')])].sort()
const currencies = Intl.supportedValuesOf('currency')
const starterCategories = () => [
  ...['Food', 'Drinks', 'Transport', 'Lodging', 'Sights', 'Shopping'].map(name => ({ name, split: null })),
  { name: 'Supermarket', split: { Food: 50, Drinks: 50 } }
]
const state = { me: null, books: [], book: null, raw: '', scope: 'mine' }

function h(tag, props, ...kids) {
  const el = document.createElement(tag)
  el.append(...kids.flat(Infinity).filter(k => k !== null && k !== undefined && k !== false))
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  return el
}

async function api(method, path, body) {
  let res
  try {
    res = await fetch('/api' + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {})
    })
  } catch {
    throw new Error('No connection. Check your network and try again')
  }
  const raw = await res.text()
  let data = {}
  try { data = JSON.parse(raw) } catch {}
  if (res.status === 401 && state.me) {
    state.me = null
    sheet.close()
    render()
  }
  if (!res.ok) throw Object.assign(new Error(data.error || 'The server did not respond. Try again'), { status: res.status })
  return { data, raw }
}

const num = n => n.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const money = c => num(c / 100)
const signed = c => (c > 0 ? '+' : c < 0 ? '−' : '') + money(Math.abs(c))
const dayName = d => new Date(d + 'T00:00Z').toLocaleDateString('en', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
const field = (label, input) => h('label', null, h('span', null, label), input)
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')

function toast(message) {
  toastBox.textContent = message
  clearTimeout(toast.timer)
  toast.timer = setTimeout(() => { toastBox.textContent = '' }, 2500)
}

function choices(name, options, selected, onchange) {
  return h('div', { class: 'choices' }, options.map(([value, label]) => h('label', null,
    h('input', { type: 'radio', name, value, checked: value === selected, onchange: () => onchange(value) }), h('span', null, label))))
}

function currencySelect(value, first, props) {
  const top = [...new Set(first.filter(Boolean))]
  const option = c => h('option', { value: c }, c)
  return h('select', { ...props, value },
    h('optgroup', { label: 'Often used' }, top.map(option)),
    h('optgroup', { label: 'All' }, currencies.filter(c => !top.includes(c)).map(option)))
}

const zoneSelect = (value, props) => h('select', { ...props, value }, zones.map(z => h('option', { value: z }, z.replaceAll('_', ' '))))

function submitting(form, error, work) {
  form.addEventListener('submit', async e => {
    e.preventDefault()
    const button = form.querySelector('[type=submit]')
    if (button.disabled) return
    button.disabled = true
    error.textContent = ''
    try {
      await work()
    } catch (err) {
      error.textContent = err.message
    }
    button.disabled = false
  })
  return form
}

function loginView() {
  const error = h('p', { class: 'error', role: 'alert' })
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'email', required: true })
  const page = h('main', { class: 'page login' }, h('h1', null, 'Who paid, and who was it for?'))
  const askEmail = submitting(h('form', null, field('Email', email), error,
    h('button', { class: 'primary', type: 'submit' }, 'Email me a code')), error, async () => {
    await api('POST', '/login', { email: email.value })
    askEmail.replaceWith(askCode())
    page.querySelector('[name=code]').focus()
  })
  const askCode = () => {
    const bad = h('p', { class: 'error', role: 'alert' })
    const code = h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, required: true })
    return submitting(h('form', null,
      h('p', null, `If ${email.value} can sign in here, a 6-digit code is on its way.`),
      field('Code', code), bad,
      h('button', { class: 'primary', type: 'submit' }, 'Sign in'),
      h('button', { class: 'link', type: 'button', onclick: () => render() }, 'Use another email')), bad, async () => {
      await api('POST', '/verify', { email: email.value, code: code.value })
      await start()
    })
  }
  page.append(askEmail)
  return page
}

function booksView() {
  return h('main', { class: 'page' },
    h('div', { class: 'between' }, h('h1', null, 'Your books'),
      h('button', { class: 'link', onclick: async () => {
        await api('POST', '/logout').catch(e => toast(e.message))
        await start()
      } }, 'Sign out')),
    state.books.length
      ? h('ul', { class: 'books' }, state.books.map(b => h('li', null, h('a', { href: '#' + b.id },
        h('strong', null, b.name),
        h('span', { class: 'soft' }, `${b.mode === 'trip' ? 'Trip' : 'Daily'}, ${b.members} ${b.members === 1 ? 'person' : 'people'}`)))))
      : h('p', null, 'Start a book for a trip or for daily spending. Books shared with your email show up here too.'),
    h('button', { class: 'primary', onclick: () => { location.hash = 'new' } }, 'New book'))
}

function setupView(book) {
  const draft = {
    mode: book?.mode || 'trip',
    members: book ? book.members.map(m => ({ ...m })) : [{ name: state.me.split('@')[0], email: state.me }],
    categories: structuredClone(book?.categories || starterCategories()),
    removed: []
  }
  const error = h('p', { class: 'error', role: 'alert' })
  const name = h('input', { value: book?.name || '', required: true, maxlength: 80 })
  const base = currencySelect(book?.currency || 'EUR', [book?.currency, 'EUR', 'TWD', 'DKK', 'PLN', 'CZK', 'HUF'], {})
  const target = currencySelect(book?.settle_currency || 'TWD', ['TWD', 'EUR', 'DKK'], { disabled: !!book })
  const tz = zoneSelect(book?.home_tz || deviceTz, {})
  const people = h('section')
  const cats = h('section')

  const drawPeople = () => {
    const n = draft.members.length
    people.replaceChildren(
      h('div', { class: 'between' }, h('h2', null, draft.mode === 'trip' ? 'Travellers' : 'People'),
        h('span', { class: 'num' }, draft.mode === 'trip' ? `${n} ${n === 1 ? 'traveller' : 'travellers'}` : String(n))),
      h('ul', { class: 'people' }, draft.members.map((m, i) => {
        const me = m.email === state.me && i === draft.members.findIndex(x => x.email === state.me)
        return h('li', null,
          h('input', { 'aria-label': `Name of person ${i + 1}`, placeholder: 'Name', value: m.name, required: true, maxlength: 40, oninput: e => { m.name = e.target.value } }),
          h('input', { 'aria-label': `Email of person ${i + 1}`, placeholder: 'Email (optional)', type: 'email', value: m.email || '', disabled: me, oninput: e => { m.email = e.target.value } }),
          me ? h('span', { class: 'soft small' }, 'You') : h('button', { type: 'button', class: 'remove', 'aria-label': `Remove ${m.name || 'person'}`, onclick: () => {
            if (m.id) draft.removed.push(m.id)
            draft.members.splice(i, 1)
            drawPeople()
          } }, '×'))
      })),
      h('div', null, h('button', { type: 'button', class: 'plain', onclick: () => {
        draft.members.push({ name: '', email: '' })
        drawPeople()
        people.querySelector('li:last-child input').focus()
      } }, 'Add one')),
      h('p', { class: 'soft small' }, 'Anyone with an email here can sign in and edit this book. Shared costs are split equally between everyone listed, including costs already entered.'))
  }

  const drawCats = () => {
    const plain = draft.categories.filter(c => !c.split)
    const rules = draft.categories.filter(c => c.split)
    const drop = c => {
      const used = rules.filter(r => r.split[c.name])
      if (!c.split && used.length) return toast(`Remove the ${used[0].name} rule first`)
      draft.categories = draft.categories.filter(x => x !== c)
      drawCats()
    }
    const taken = n => draft.categories.some(c => c.name.toLowerCase() === n.toLowerCase())
    const add = h('input', { 'aria-label': 'New category', placeholder: 'New category', maxlength: 40 })
    const addPlain = () => {
      const n = add.value.trim()
      if (!n) return add.focus()
      if (taken(n)) return toast(`${n} already exists`)
      draft.categories.push({ name: n, split: null })
      drawCats()
      cats.querySelector('[aria-label="New category"]').focus()
    }
    add.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addPlain() } })

    const ruleName = h('input', { placeholder: 'Supermarket', maxlength: 40 })
    const sum = h('p', { class: 'num soft', 'aria-live': 'polite' }, 'Total 0%')
    const percents = plain.map(c => [c.name, h('input', { type: 'number', inputmode: 'decimal', min: 0, max: 100, step: 'any', placeholder: '0', oninput: () => {
      sum.textContent = `Total ${percents.reduce((a, [, i]) => a + Number(i.value), 0)}%`
    } })])
    const addRule = () => {
      const n = ruleName.value.trim()
      const parts = percents.map(([p, i]) => [p, Number(i.value)]).filter(([, v]) => v > 0)
      if (!n) return ruleName.focus()
      if (taken(n)) return toast(`${n} already exists`)
      if (Math.abs(parts.reduce((a, [, v]) => a + v, 0) - 100) > 0.001) return toast('Percentages must add up to 100')
      draft.categories.push({ name: n, split: Object.fromEntries(parts) })
      drawCats()
    }
    cats.replaceChildren(
      h('h2', null, 'Categories'),
      h('ul', { class: 'tags' }, plain.map(c => h('li', null, c.name,
        h('button', { type: 'button', class: 'remove', 'aria-label': `Remove ${c.name}`, onclick: () => drop(c) }, '×')))),
      h('div', { class: 'row' }, add, h('button', { type: 'button', class: 'plain', onclick: addPlain }, 'Add')),
      h('h3', null, 'Split rules'),
      rules.length ? h('ul', { class: 'rules' }, rules.map(c => h('li', null,
        h('span', null, h('strong', null, c.name), ' is ', Object.entries(c.split).map(([n, p]) => `${p}% ${n}`).join(', ')),
        h('button', { type: 'button', class: 'remove', 'aria-label': `Remove ${c.name}`, onclick: () => drop(c) }, '×')))) : '',
      h('details', null, h('summary', { class: 'link' }, 'Add a split rule'),
        h('div', { class: 'people' }, field('Rule name', ruleName),
          h('div', { class: 'percents' }, percents.map(([n, i]) => h('label', null, h('span', null, `${n} %`), i))),
          sum, h('div', null, h('button', { type: 'button', class: 'plain', onclick: addRule }, 'Add rule')))))
  }
  drawPeople()
  drawCats()

  const form = submitting(h('form', { class: 'setup' },
    book ? null : h('fieldset', null, h('legend', null, 'Type'),
      choices('mode', [['trip', 'Trip'], ['daily', 'Daily']], draft.mode, v => { draft.mode = v; drawPeople() })),
    field('Name', name),
    h('div', { class: 'two' }, field('Default currency', base), field('Settle in', target)),
    book ? h('p', { class: 'soft small' }, 'The settle currency is fixed once a book exists, because every saved rate converts to it.') : null,
    field('Home time zone', tz),
    people, cats, error,
    h('button', { class: 'primary', type: 'submit' }, book ? 'Save settings' : 'Create book')), error, async () => {
    const body = {
      mode: draft.mode, name: name.value, currency: base.value, settle_currency: target.value, home_tz: tz.value,
      members: draft.members, categories: draft.categories, removed: draft.removed
    }
    const { data } = await api(book ? 'PUT' : 'POST', book ? `/books/${book.id}` : '/books', body)
    toast(book ? 'Settings saved' : 'Book created')
    state.books = (await api('GET', '/me')).data.books
    state.raw = ''
    if (book) {
      await refresh()
      render()
    } else location.hash = data.id
  })
  return form
}

const inkOf = (book, id) => `who ink${book.members.findIndex(m => m.id === id) % 6}`
const person = (book, id) => h('span', { class: inkOf(book, id) }, book.members.find(m => m.id === id)?.name || '?')

function entriesView(book) {
  if (!book.expenses.length) return h('section', { class: 'entries' }, h('h2', null, 'Nothing here yet'), h('p', null, 'Add the first thing someone paid for.'))
  const days = Map.groupBy ? Map.groupBy(book.expenses, e => e.local_time.slice(0, 10)) : book.expenses.reduce((m, e) => {
    const d = e.local_time.slice(0, 10)
    return m.set(d, [...(m.get(d) || []), e])
  }, new Map())
  const several = book.members.length > 1
  return h('section', { class: 'entries' }, [...days].sort((a, b) => b[0].localeCompare(a[0])).map(([day, list]) => h('div', { class: 'day' },
    h('div', { class: 'between' }, h('h2', null, dayName(day)),
      h('span', { class: 'num soft' }, `${money(list.reduce((a, e) => a + cents(e), 0))} ${book.settle_currency}`)),
    h('ul', null, list.map(e => h('li', null, h('button', { class: 'entry', onclick: () => openEntry(e) },
      h('strong', null, e.name),
      h('strong', { class: 'num' }, `${num(e.amount)} ${e.currency}`),
      h('span', { class: `small soft ${e.currency === book.settle_currency ? 'wide' : ''}` },
        several ? [person(book, e.paid_by), ' paid for ', e.owed_by ? person(book, e.owed_by) : 'everyone', ', '] : null,
        e.category || 'Uncategorized'),
      e.currency === book.settle_currency ? null : h('span', { class: 'num small soft' }, `${money(cents(e))} ${book.settle_currency}`))))))))
}

function settlementView(book, s) {
  const unit = book.settle_currency
  const n = book.members.length
  const line = (id, value) => [person(book, id), h('span', null, value)]
  const personal = s.rows.some(r => r.personal)
  const extra = s.rows.filter(r => r.share > Math.min(...s.rows.map(x => x.share)))
  return h('div', { class: 'sums num' },
    h('h2', null, `Settle up in ${unit}`),
    h('ol', null,
      h('li', null, h('h3', null, '1. What each person paid'),
        h('div', { class: 'sum' }, s.rows.map(r => line(r.id, money(r.paid))),
          h('span', { class: 'total' }, 'Total'), h('span', { class: 'total' }, money(s.total)))),
      h('li', null, h('h3', null, `2. Shared costs, divided by ${n}`),
        h('p', null, `${money(s.shared)} ÷ ${n} = ${money(Math.min(...s.rows.map(r => r.share)))} each`),
        extra.length ? h('p', { class: 'small' }, `The uneven 0.01 goes to ${extra.map(r => r.name).join(' and ')}.`) : null),
      personal ? h('li', null, h('h3', null, '3. Add personal costs'),
        s.rows.map(r => h('div', { class: 'sum' }, line(r.id, `${money(r.share)} + ${money(r.personal)} = ${money(r.owes)}`)))) : null,
      h('li', null, h('h3', null, `${personal ? 4 : 3}. Paid minus owed`),
        s.rows.map(r => h('div', { class: 'sum' }, line(r.id, `${money(r.paid)} − ${money(r.owes)} = ${signed(r.net)}`))))),
    s.transfers.length
      ? s.transfers.map(t => h('p', { class: 'answer' }, h('mark', null, `${t.from} pays ${t.to} ${money(t.amount)} ${unit}`)))
      : h('p', { class: 'answer' }, h('mark', null, 'Nobody owes anything')))
}

function resultsView(book) {
  if (!book.expenses.length) return h('section', { class: 'results' }, h('h2', null, 'No results yet'), h('p', null, 'Totals and who pays whom show up after the first entry.'))
  const s = settle(book.members, book.expenses)
  const me = s.rows.find(r => r.id === book.members.find(m => m.email === state.me)?.id) || s.rows[0]
  const several = book.members.length > 1
  const mine = several && state.scope === 'mine'
  const cats = byCategory(book.expenses, book.categories, mine ? me : null)
  const total = mine ? me.owes : s.total
  return h('section', { class: 'results' },
    several ? settlementView(book, s) : null,
    h('div', null, h('h2', null, 'What you actually spent'),
      h('p', { class: 'big num' }, `${money(me.owes)} ${book.settle_currency}`),
      several ? h('p', { class: 'soft num' }, `${money(me.personal)} personal + ${money(me.share)} share of shared costs`) : null),
    h('div', null, h('h2', null, 'Where it went'),
      several ? h('div', { class: 'cats' }, choices('scope', [['mine', 'You'], ['all', 'Everyone']], state.scope, v => { state.scope = v; render() })) : null,
      h('ul', { class: 'cats' }, cats.map(([name, c]) => {
        const bar = h('i')
        bar.style.width = `${(c / total) * 100}%`
        return h('li', null, h('div', { class: 'between' }, h('span', null, name),
          h('span', { class: 'num' }, `${money(c)} `, h('span', { class: 'soft' }, `${((c / total) * 100).toFixed(1)}%`))),
        h('div', { class: 'track' }, bar))
      }))))
}

function openEntry(entry) {
  const book = state.book
  const target = book.settle_currency
  const several = book.members.length > 1
  const solo = book.members[0].id
  const d = entry ? { ...entry } : {
    id: newId(), name: '', currency: book.currency, category: null, rate: null, rate_source: null,
    paid_by: several ? undefined : solo, owed_by: several ? undefined : solo,
    local_time: wall(new Date(), deviceTz), local_tz: deviceTz
  }
  const error = h('p', { class: 'error', role: 'alert' })
  const amount = h('input', { class: 'num', type: 'number', inputmode: 'decimal', min: '0.01', step: '0.01', required: true, value: entry ? d.amount : '', 'aria-label': 'Amount', placeholder: '0.00' })
  const money3 = currencySelect(d.currency, [book.currency, target, ...book.expenses.map(e => e.currency)], { 'aria-label': 'Currency', onchange: () => { d.currency = money3.value; loadRate() } })
  const name = h('input', { value: d.name, required: true, maxlength: 120 })
  const time = h('input', { type: 'datetime-local', value: d.local_time, required: true, onchange: () => {
    const moved = time.value.slice(0, 10) !== d.local_time.slice(0, 10)
    d.local_time = time.value
    drawHome()
    if (moved && d.rate_source !== 'Manual') loadRate()
  } })
  const tz = zoneSelect(d.local_tz, { onchange: () => { d.local_tz = tz.value; drawHome() } })
  const home = h('p', { class: 'soft small num' })
  const rate = h('input', { class: 'num', type: 'number', inputmode: 'decimal', step: 'any', min: '0', value: d.rate ?? '', oninput: () => { d.rate_source = 'Manual'; drawRate() } })
  const note = h('p', { class: 'soft small num', 'aria-live': 'polite' })
  const refetch = h('button', { type: 'button', class: 'link', onclick: () => loadRate() }, 'Use the reference rate')
  const label = h('span')
  const rateBox = h('div', null, h('label', null, label, rate), note, refetch)
  let ask = 0

  const drawHome = () => {
    home.textContent = d.local_time ? `${wall(toUtc(d.local_time, d.local_tz), book.home_tz).replace('T', ' ')} in ${book.home_tz.replaceAll('_', ' ')}` : ''
  }
  const drawRate = message => {
    rateBox.hidden = d.currency === target
    rate.required = !rateBox.hidden
    label.textContent = `1 ${d.currency} in ${target}`
    refetch.hidden = d.rate_source !== 'Manual'
    const converted = Number(amount.value) * Number(rate.value)
    note.textContent = message || [converted ? `${num(converted)} ${target}` : '', d.rate_source].filter(Boolean).join(', ')
  }
  const loadRate = async () => {
    const turn = ++ask
    d.rate_source = null
    rate.value = ''
    if (d.currency === target || !d.local_time) return drawRate()
    drawRate('Looking up the rate')
    try {
      const { data } = await api('GET', `/rate?base=${d.currency}&quote=${target}&date=${d.local_time.slice(0, 10)}`)
      if (turn !== ask || d.rate_source === 'Manual') return
      rate.value = data.rate
      d.rate_source = `Frankfurter ${data.date}`
      drawRate()
    } catch (e) {
      if (turn === ask && d.rate_source !== 'Manual') drawRate(e.message)
    }
  }
  amount.addEventListener('input', () => drawRate())

  const people = book.members.map(m => [m.id, m.name])
  const names = book.categories.map(c => c.name)
  if (d.category && !names.includes(d.category)) names.push(d.category)
  const form = submitting(h('form', null,
    h('div', { class: 'between' }, h('h2', null, entry ? 'Edit entry' : 'New entry'),
      h('button', { type: 'button', class: 'link', onclick: () => sheet.close() }, 'Cancel')),
    h('div', { class: 'two amount' }, amount, money3),
    field('What was it?', name),
    several ? h('fieldset', null, h('legend', null, 'Who paid?'), choices('paid', people, d.paid_by, v => { d.paid_by = v })) : null,
    several ? h('fieldset', null, h('legend', null, 'Who was it for?'),
      choices('owed', [['', 'Everyone'], ...people], d.owed_by === null ? '' : d.owed_by, v => { d.owed_by = v || null })) : null,
    h('fieldset', null, h('legend', null, 'Category (optional)'),
      choices('category', [['', 'None'], ...names.map(n => [n, n])], d.category || '', v => { d.category = v || null })),
    rateBox,
    h('div', null, h('div', { class: 'people' }, field('Time there', time), field('Time zone there', tz)), home),
    error,
    h('div', { class: 'save' },
      entry ? h('button', { type: 'button', class: 'link danger', onclick: async () => {
        if (!confirm(`Delete "${entry.name}" for everyone?`)) return
        try {
          await api('DELETE', `/books/${book.id}/expenses/${entry.id}`)
          sheet.close()
          toast('Entry deleted')
          await refresh()
        } catch (e) {
          error.textContent = e.message
        }
      } }, 'Delete entry') : null,
      h('button', { class: 'primary', type: 'submit' }, 'Save entry'))), error, async () => {
    if (d.paid_by === undefined) throw new Error('Choose who paid')
    if (d.owed_by === undefined) throw new Error('Choose who it was for')
    await api('PUT', `/books/${book.id}/expenses/${d.id}`, {
      ...d, name: name.value, amount: Number(amount.value), rate: Number(rate.value), rate_source: d.rate_source
    })
    sheet.close()
    toast('Entry saved')
    await refresh()
  })
  sheet.replaceChildren(form)
  drawHome()
  drawRate()
  if (!entry) loadRate()
  sheet.showModal()
  amount.focus()
}

function bookView(book, tab) {
  const link = (t, label, narrow) => h('a', {
    href: `#${book.id}/${t}`, 'aria-current': tab === t && 'page', class: narrow && 'narrow'
  }, label)
  return h('div', null,
    h('header', { class: 'top' }, h('div', null, h('h1', null, book.name), h('a', { href: '#books' }, 'All books'))),
    h('nav', { class: 'bar' }, link('entries', 'Entries'), link('result', 'Results', true),
      h('button', { class: 'primary', onclick: () => openEntry() }, 'Add'), link('setup', 'Settings')),
    h('main', { class: 'book', 'data-tab': tab },
      tab === 'setup' ? h('div', { class: 'page' }, setupView(book)) : [entriesView(book), resultsView(book)]))
}

const route = () => {
  const [id, tab] = location.hash.slice(1).split('/')
  return { id, tab: ['result', 'setup'].includes(tab) ? tab : 'entries' }
}

function render() {
  const { id, tab } = route()
  if (!state.me) return app.replaceChildren(loginView())
  if (id === 'new') return app.replaceChildren(h('main', { class: 'page' },
    h('div', { class: 'between' }, h('h1', null, 'New book'), h('a', { class: 'link', href: '#books' }, 'Cancel')), setupView()))
  if (state.book?.id === id) return app.replaceChildren(bookView(state.book, tab))
  app.replaceChildren(booksView())
}

async function refresh() {
  const { id, tab } = route()
  const { data, raw } = await api('GET', `/books/${id}`)
  if (route().id !== id || raw === state.raw) return
  const first = state.book?.id !== id
  state.book = data
  state.raw = raw
  if (first || tab !== 'setup') render()
}

async function go() {
  const { id } = route()
  if (state.me && id && id !== 'new' && id !== 'books' && state.book?.id !== id) {
    try {
      await refresh()
      localStorage.setItem('last', id)
    } catch (e) {
      toast(e.message)
      if (e.status === 404) localStorage.removeItem('last')
      location.hash = 'books'
    }
    return
  }
  if (id === 'books' && state.me) {
    render()
    state.books = (await api('GET', '/me').catch(() => null))?.data.books || state.books
    if (route().id !== 'books') return
  }
  render()
  scrollTo(0, 0)
}

async function start() {
  try {
    const { data } = await api('GET', '/me')
    state.me = data.email
    state.books = data.books
  } catch (e) {
    Object.assign(state, { me: null, book: null, raw: '' })
    if (e.status !== 401) {
      return app.replaceChildren(h('main', { class: 'page' }, h('h1', null, 'Cannot reach your books'), h('p', null, e.message),
        h('button', { class: 'primary', onclick: start }, 'Try again')))
    }
  }
  const last = localStorage.getItem('last')
  if (state.me && !location.hash && state.books.some(b => b.id === last)) history.replaceState(null, '', '#' + last)
  await go()
}

const poll = () => {
  if (!document.hidden && state.me && state.book?.id === route().id && !sheet.open) refresh().catch(() => {})
}
addEventListener('hashchange', go)
document.addEventListener('visibilitychange', poll)
setInterval(poll, 8000)
start()
