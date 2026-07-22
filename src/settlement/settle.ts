import { getRoutes, getProduct } from '../data'
import { priceOrder } from '../pricing/engine'
import type { PricedOrder } from '../pricing/engine'

export interface CartLine { productId: string; qty: number }
export interface SettleRouteInput {
  routeId: string
  date: string
  orders: Array<{ accountId: string; lines: CartLine[] }>
}

export interface RouteSettlement {
  routeId: string
  date: string
  grossTotal: number
  lineDiscountTotal: number
  orderDiscountTotal: number
  discountTotal: number
  netTotal: number
  perCategory: Record<string, number>
  promoUsage: Record<string, number>
  commission: number
  stopsVisited: string[]
  stopsMissed: string[]
}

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

export function settleRoute(input: SettleRouteInput): RouteSettlement {
  const { routeId, date, orders } = input
  const routes = getRoutes()
  const route = routes.find((r) => r.id === routeId)
  if (!route) throw new Error(`Unknown route: ${routeId}`)

  const stopIdsInOrder: string[] = []
  for (const s of route.stops) {
    if (!stopIdsInOrder.includes(s.accountId)) stopIdsInOrder.push(s.accountId)
  }

  // Validate orders' accountIds
  for (const o of orders) {
    if (!stopIdsInOrder.includes(o.accountId)) throw new Error(`Account not on route: ${o.accountId}`)
  }

  // Price each order
  const pricedOrders: PricedOrder[] = orders.map((o) => priceOrder({ lines: o.lines, accountId: o.accountId, date }))

  // Aggregations
  const allLines = pricedOrders.flatMap((po) => po.lines)

  const grossTotal = round2(allLines.reduce((s, l) => s + l.gross, 0))
  const lineDiscountTotal = round2(allLines.reduce((s, l) => s + l.discount, 0))
  const orderDiscountTotal = round2(pricedOrders.reduce((s, po) => s + po.orderLevel.discount, 0))
  const discountTotal = round2(lineDiscountTotal + orderDiscountTotal)
  const netTotal = round2(pricedOrders.reduce((s, po) => s + po.total, 0))

  // perCategory
  const perCategoryMap: Record<string, number> = {}
  for (const l of allLines) {
    const prod = getProduct(l.productId)
    const category = prod ? prod.category : 'unknown'
    perCategoryMap[category] = (perCategoryMap[category] || 0) + l.net
  }
  // Round and sort keys
  const perCategory: Record<string, number> = {}
  Object.keys(perCategoryMap)
    .sort()
    .forEach((k) => {
      perCategory[k] = round2(perCategoryMap[k])
    })

  // promoUsage
  const promoMap: Record<string, number> = {}
  for (const l of allLines) {
    if (l.appliedPromoId) promoMap[l.appliedPromoId] = (promoMap[l.appliedPromoId] || 0) + 1
  }
  for (const po of pricedOrders) {
    if (po.orderLevel && po.orderLevel.appliedPromoId) {
      const id = po.orderLevel.appliedPromoId
      promoMap[id] = (promoMap[id] || 0) + 1
    }
  }
  const promoUsage: Record<string, number> = {}
  Object.keys(promoMap)
    .sort()
    .forEach((k) => {
      promoUsage[k] = promoMap[k]
    })

  // Commission marginal tiers on netTotal
  let remaining = netTotal
  let commission = 0
  const tier1 = Math.min(remaining, 200)
  commission += tier1 * 0.02
  remaining -= tier1
  if (remaining > 0) {
    const tier2 = Math.min(remaining, 300) // up to 500 total
    commission += tier2 * 0.05
    remaining -= tier2
  }
  if (remaining > 0) {
    commission += remaining * 0.08
  }
  commission = round2(commission)

  // stopsVisited and stopsMissed
  const visitedSet = new Set<string>()
  for (const o of orders) visitedSet.add(o.accountId)

  const stopsVisited: string[] = []
  const stopsMissed: string[] = []
  for (const s of route.stops) {
    if (visitedSet.has(s.accountId)) {
      if (!stopsVisited.includes(s.accountId)) stopsVisited.push(s.accountId)
    } else {
      if (!stopsMissed.includes(s.accountId)) stopsMissed.push(s.accountId)
    }
  }

  return {
    routeId,
    date,
    grossTotal,
    lineDiscountTotal,
    orderDiscountTotal,
    discountTotal,
    netTotal,
    perCategory,
    promoUsage,
    commission,
    stopsVisited,
    stopsMissed,
  }
}
