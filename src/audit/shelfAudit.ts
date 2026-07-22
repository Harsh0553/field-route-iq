import { getAccounts, getVisits } from '../data'

export interface AccountAudit {
  accountId: string
  weightedScore: number | null
  trend: 'up' | 'down' | 'flat' | null
  daysSinceVisit: number | null
  overdue: boolean
  status: 'healthy' | 'watch' | 'critical' | 'unvisited'
}

// rounding helper (same logic as pricing)
function round2(n: number): number {
  if (!isFinite(n)) return n
  const sign = n < 0 ? -1 : 1
  const abs = Math.abs(n)
  const s = abs.toFixed(6)
  const [intPartStr, fracPart = '000000'] = s.split('.')
  const intPart = BigInt(intPartStr)
  const frac = fracPart.padEnd(6, '0')
  const cents = BigInt(frac.slice(0, 2))
  const third = parseInt(frac.charAt(2) || '0', 10)
  let totalCents = intPart * 100n + cents
  if (third >= 5) totalCents += 1n
  const out = Number(totalCents) / 100
  return sign * out
}

export function auditAccounts(asOf: string): AccountAudit[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error(`Invalid date: ${asOf}`)

  const accounts = getAccounts().slice().sort((a, b) => (a.id < b.id ? -1 : 1))
  const visits = getVisits()

  const result: AccountAudit[] = []

  for (const acct of accounts) {
    const counted = visits
      .filter((v) => v.accountId === acct.id && v.date <= asOf)
      .slice()
      .sort((a, b) => {
        if (a.date !== b.date) return a.date > b.date ? -1 : 1 // date desc
        return a.id > b.id ? -1 : 1 // id desc
      })

    let weightedScore: number | null = null
    if (counted.length > 0) {
      const top = counted.slice(0, 3)
      const weights = [3, 2, 1]
      let sumNum = 0
      let sumDen = 0
      for (let i = 0; i < top.length; i++) {
        sumNum += weights[i] * top[i].shelfScore
        sumDen += weights[i]
      }
      weightedScore = round2(sumNum / sumDen)
    }

    let trend: 'up' | 'down' | 'flat' | null = null
    if (counted.length >= 2) {
      const s1 = counted[0].shelfScore
      const s2 = counted[1].shelfScore
      if (s1 > s2) trend = 'up'
      else if (s1 < s2) trend = 'down'
      else trend = 'flat'
    }

    let daysSinceVisit: number | null = null
    if (counted.length > 0) {
      const latest = counted[0].date
      const dLatest = new Date(latest + 'T00:00:00Z')
      const dAsOf = new Date(asOf + 'T00:00:00Z')
      const diff = Math.floor((dAsOf.getTime() - dLatest.getTime()) / (24 * 60 * 60 * 1000))
      daysSinceVisit = diff
    }

    const overdue = daysSinceVisit === null || daysSinceVisit > 14

    let status: 'healthy' | 'watch' | 'critical' | 'unvisited'
    if (weightedScore === null) status = 'unvisited'
    else if (weightedScore < 2.5) status = 'critical'
    else if (weightedScore < 3.5) status = 'watch'
    else status = 'healthy'

    result.push({
      accountId: acct.id,
      weightedScore,
      trend,
      daysSinceVisit,
      overdue,
      status,
    })
  }

  return result
}
