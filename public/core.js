export const cents = e => Math.round(e.amount * e.rate * 100)

export function split(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0)
  if (!sum) return weights.map(() => 0)
  const exact = weights.map(w => (total * w) / sum)
  const out = exact.map(Math.floor)
  let left = total - out.reduce((a, b) => a + b, 0)
  const order = exact.map((x, i) => [x - out[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1])
  for (const [, i] of order) if (left-- > 0) out[i]++
  return out
}

export function settle(members, expenses) {
  const rows = members.map(m => ({ id: m.id, name: m.name, paid: 0, personal: 0 }))
  const byId = Object.fromEntries(rows.map(r => [r.id, r]))
  let total = 0
  let shared = 0
  for (const e of expenses) {
    const c = cents(e)
    total += c
    byId[e.paid_by].paid += c
    if (e.owed_by) byId[e.owed_by].personal += c
    else shared += c
  }
  const shares = split(shared, rows.map(() => 1))
  rows.forEach((r, i) => {
    r.share = shares[i]
    r.owes = r.share + r.personal
    r.net = r.paid - r.owes
  })

  const open = rows.map(r => ({ id: r.id, name: r.name, net: r.net }))
  const transfers = []
  for (;;) {
    open.sort((a, b) => a.net - b.net)
    const from = open[0]
    const to = open.at(-1)
    const amount = Math.min(-from.net, to.net)
    if (amount <= 0) break
    transfers.push({ from: from.name, to: to.name, amount })
    from.net += amount
    to.net -= amount
  }
  return { total, shared, rows, transfers }
}

export function byCategory(expenses, categories, member) {
  const rules = new Map(categories.map(c => [c.name, c.split]))
  const shared = new Map()
  const own = new Map()
  for (const e of expenses) {
    if (member && e.owed_by && e.owed_by !== member.id) continue
    const target = member && e.owed_by ? own : shared
    const name = e.category || 'Uncategorized'
    const parts = Object.entries(rules.get(name) || { [name]: 100 })
    split(cents(e), parts.map(p => p[1])).forEach((c, i) =>
      target.set(parts[i][0], (target.get(parts[i][0]) || 0) + c))
  }
  const names = [...shared.keys()]
  const amounts = member ? split(member.share, [...shared.values()]) : [...shared.values()]
  names.forEach((n, i) => own.set(n, (own.get(n) || 0) + amounts[i]))
  return [...own].filter(([, c]) => c).sort((a, b) => b[1] - a[1])
}

export function wall(date, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }).formatToParts(date).map(x => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

export function toUtc(local, tz) {
  const want = Date.parse(local + 'Z')
  let t = want
  for (let i = 0; i < 2; i++) t += want - Date.parse(wall(new Date(t), tz) + 'Z')
  return new Date(t)
}
