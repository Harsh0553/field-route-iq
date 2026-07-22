import { getPromotions, getProduct, getAccount } from '../data'
import type { Promotion } from '../data'

// Types from SPEC.md
export interface CartLine { productId: string; qty: number }
export interface PriceOrderInput {
  lines: CartLine[]
  accountId: string
  date: string
}

export interface PricedLine {
  productId: string
  qty: number
  unitPrice: number
  gross: number
  appliedPromoId: string | null
  discount: number
  net: number
}

export interface PricedOrder {
  lines: PricedLine[]
  orderLevel: { appliedPromoId: string | null; discount: number }
  subtotal: number
  total: number
}

// Helpers
function isInteger(n: number) {
  return Number.isInteger(n)
}

// round to 2dp half-up, float-safe
function round2(n: number): number {
  if (!isFinite(n)) return n
  const sign = n < 0 ? -1 : 1
  const abs = Math.abs(n)
  // Use fixed decimal to avoid binary artifacts, inspect 3rd decimal to decide half-up
  const s = abs.toFixed(6)
  const [intPartStr, fracPart = "000000"] = s.split('.')
  const intPart = BigInt(intPartStr)
  const frac = fracPart.padEnd(6, '0')
  const cents = BigInt(frac.slice(0, 2))
  const third = parseInt(frac.charAt(2) || '0', 10)
  let totalCents = intPart * 100n + cents
  if (third >= 5) totalCents += 1n
  const out = Number(totalCents) / 100
  return sign * out
}

function clampAtZero(n: number) {
  return n < 0 ? 0 : n
}

function dateInRange(date: string, from: string, to: string) {
  return from <= date && date <= to
}

export function priceOrder(input: PriceOrderInput): PricedOrder {
  const { lines, accountId, date } = input
  const account = getAccount(accountId)
  if (!account) throw new Error(`Unknown account: ${accountId}`)

  const promotions = getPromotions()

  // Pre-filter active & eligible promotions for this date & account segment
  const activePromos = promotions.filter((p) => {
    if (!dateInRange(date, p.validFrom, p.validTo)) return false
    // If eligibleSegments is present (even as an empty array), the account's segment must be listed.
    if ((p as any).eligibleSegments !== undefined) {
      const segs = (p as any).eligibleSegments as string[] | undefined
      return Array.isArray(segs) ? segs.includes(account.segment) : true
    }
    return true
  })

  const pricedLines: PricedLine[] = []

  for (const line of lines) {
    const { productId, qty } = line
    const product = getProduct(productId)
    if (!product) throw new Error(`Unknown product: ${productId}`)
    if (!isInteger(qty) || qty <= 0) throw new Error(`Invalid qty for ${productId}`)

    const unitPrice = product.unitPrice
    const grossRaw = unitPrice * qty
    const gross = round2(grossRaw)

    // Find applicable line-level promotions (percent_off and bogo)
    const candidates = activePromos.filter((p) => p.type === 'percent_off' || p.type === 'bogo')

    type Candidate = { promo: Promotion; discount: number }
    const applicable: Candidate[] = []

    for (const promo of candidates) {
      if (promo.type === 'percent_off') {
        const scope = promo.scope as any
        let matches = false
        if (scope.category) {
          matches = product.category === scope.category
        } else if (scope.productIds) {
          matches = scope.productIds.includes(productId)
        }
        if (!matches) continue
        const rawDisc = gross * (promo.percent / 100)
        const disc = round2(rawDisc)
        if (disc > 0) applicable.push({ promo, discount: disc })
      } else if (promo.type === 'bogo') {
        if (promo.productId !== productId) continue
        const group = promo.buyQty + promo.getQty
        const groups = Math.floor(qty / group)
        const freeUnits = groups * promo.getQty
        const rawDisc = freeUnits * unitPrice
        const disc = round2(rawDisc)
        if (disc > 0) applicable.push({ promo, discount: disc })
      }
    }

    let appliedPromoId: string | null = null
    let discount = 0

    if (applicable.length > 0) {
      // Choose best discount; tie-break by earlier validFrom, then id lex
      applicable.sort((a, b) => {
        if (a.discount !== b.discount) return b.discount - a.discount // larger first
        if (a.promo.validFrom !== b.promo.validFrom) return a.promo.validFrom < b.promo.validFrom ? -1 : 1
        return (a.promo.id || '') < (b.promo.id || '') ? -1 : 1
      })
      appliedPromoId = applicable[0].promo.id
      discount = round2(applicable[0].discount)
    }

    let net = round2(clampAtZero(gross - discount))

    pricedLines.push({ productId, qty, unitPrice, gross, appliedPromoId, discount, net })
  }

  // Order-level threshold promotions
  const thresholdPromos = activePromos.filter((p) => p.type === 'threshold') as any[]

  // For each threshold promo, compute category subtotal from line nets
  const orderCandidates: { promo: any; qualifies: boolean }[] = []
  for (const promo of thresholdPromos) {
    const category = promo.category
    const subtotalForCategory = pricedLines
      .filter((l) => {
        const prod = getProduct(l.productId)
        return prod && prod.category === category
      })
      .reduce((s, l) => s + l.net, 0)

    const qualifies = subtotalForCategory >= promo.minSubtotal
    if (qualifies) orderCandidates.push({ promo, qualifies })
  }

  let orderAppliedPromoId: string | null = null
  let orderDiscount = 0

  if (orderCandidates.length > 0) {
    // choose largest amountOff; tie-break validFrom then id
    orderCandidates.sort((a, b) => {
      if (a.promo.amountOff !== b.promo.amountOff) return b.promo.amountOff - a.promo.amountOff
      if (a.promo.validFrom !== b.promo.validFrom) return a.promo.validFrom < b.promo.validFrom ? -1 : 1
      return (a.promo.id || '') < (b.promo.id || '') ? -1 : 1
    })
    orderAppliedPromoId = orderCandidates[0].promo.id
    orderDiscount = round2(orderCandidates[0].promo.amountOff)
  }

  const subtotalRaw = pricedLines.reduce((s, l) => s + l.net, 0)
  const subtotal = round2(subtotalRaw)
  const total = round2(clampAtZero(subtotal - orderDiscount))

  return {
    lines: pricedLines,
    orderLevel: { appliedPromoId: orderAppliedPromoId, discount: orderDiscount },
    subtotal,
    total,
  }
}
