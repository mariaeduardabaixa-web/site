import {
  ErpLoyaltySyncInfo,
  LoyaltyCardRecord,
  LoyaltyCoupon,
  LoyaltyStamp,
  LoyaltyState,
} from '../types';

export const LOYALTY_MARKER_START = '[IE_FIDELIDADE_V1]';
export const LOYALTY_MARKER_END = '[/IE_FIDELIDADE_V1]';
export const LOYALTY_TARGET_STAMPS = 3;
export const LOYALTY_DISCOUNT_RATE = 0.2;

function createEmptyCard(
  customerId: string,
  cycleNumber: number,
  createdAt: string
): LoyaltyCardRecord {
  const safeCust = String(customerId || '0').replace(/[^a-zA-Z0-9_-]/g, '');
  return {
    cardId: `FID-${safeCust}-C${cycleNumber}`,
    cycleNumber,
    stampsTarget: 3,
    stamps: [],
    status: 'em_andamento',
    createdAt,
  };
}

export function createInitialLoyaltyState(
  customerId: string,
  nowIso = new Date().toISOString()
): LoyaltyState {
  return {
    customerId: String(customerId || ''),
    activeCard: createEmptyCard(customerId, 1, nowIso),
    completedCards: [],
    coupons: [],
    availableCoupon: null,
    totalValidOrders: 0,
    stampedOrderIds: [],
    redeemedOrderIds: [],
    updatedAt: nowIso,
  };
}

export function generateLoyaltyCouponCode(
  customerId: string,
  cycleNumber: number
): string {
  const safeCust = String(customerId || '0')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6);
  // Deterministic readable suffix mixed with cycle & checksum
  const seed = `${safeCust}-C${cycleNumber}-INSIDE20`;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const suffix = hash.toString(36).toUpperCase().padStart(4, '0').slice(-4);
  return `INSIDE20-${safeCust}C${cycleNumber}-${suffix}`;
}

export function parseLoyaltyLedgerFromObservacoes(
  obs: string | null | undefined,
  customerId: string
): LoyaltyState {
  const raw = typeof obs === 'string' ? obs : '';
  const startIdx = raw.indexOf(LOYALTY_MARKER_START);
  const endIdx = raw.indexOf(LOYALTY_MARKER_END);

  if (startIdx >= 0 && endIdx > startIdx) {
    const jsonText = raw
      .slice(startIdx + LOYALTY_MARKER_START.length, endIdx)
      .trim();
    if (jsonText) {
      try {
        const parsed = JSON.parse(jsonText) as Partial<LoyaltyState>;
        if (parsed && parsed.activeCard && Array.isArray(parsed.coupons)) {
          const coupons: LoyaltyCoupon[] = parsed.coupons.filter(
            (c): c is LoyaltyCoupon =>
              Boolean(c && typeof c.code === 'string' && c.cardId)
          );
          const availableCoupon =
            coupons.find((c) => c.status === 'available') ?? null;
          return {
            customerId: String(customerId || parsed.customerId || ''),
            activeCard: {
              cardId: parsed.activeCard.cardId || `FID-${customerId}-C1`,
              cycleNumber: Number(parsed.activeCard.cycleNumber) || 1,
              stampsTarget: 3,
              stamps: Array.isArray(parsed.activeCard.stamps)
                ? parsed.activeCard.stamps.slice(0, 3)
                : [],
              status: parsed.activeCard.status || 'em_andamento',
              createdAt: parsed.activeCard.createdAt || new Date().toISOString(),
              completedAt: parsed.activeCard.completedAt,
              redeemedAt: parsed.activeCard.redeemedAt,
              couponCode: parsed.activeCard.couponCode,
            },
            completedCards: Array.isArray(parsed.completedCards)
              ? parsed.completedCards
              : [],
            coupons,
            availableCoupon,
            totalValidOrders: Number(parsed.totalValidOrders) || 0,
            stampedOrderIds: Array.isArray(parsed.stampedOrderIds)
              ? parsed.stampedOrderIds.map(String)
              : [],
            redeemedOrderIds: Array.isArray(parsed.redeemedOrderIds)
              ? parsed.redeemedOrderIds.map(String)
              : [],
            updatedAt: parsed.updatedAt || new Date().toISOString(),
          };
        }
      } catch {
        // Fallback to clean state if marker JSON was malformed
      }
    }
  }

  return createInitialLoyaltyState(customerId);
}

export function serializeLoyaltyToObservacoes(
  existingObs: string | null | undefined,
  state: LoyaltyState
): string {
  const raw = typeof existingObs === 'string' ? existingObs : '';
  const startIdx = raw.indexOf(LOYALTY_MARKER_START);
  const endIdx = raw.indexOf(LOYALTY_MARKER_END);

  let stripped = raw;
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = raw.slice(0, startIdx).trimEnd();
    const after = raw.slice(endIdx + LOYALTY_MARKER_END.length).trimStart();
    stripped = [before, after].filter(Boolean).join('\n');
  }

  const block = `${LOYALTY_MARKER_START}${JSON.stringify(state)}${LOYALTY_MARKER_END}`;
  return stripped.trim() ? `${stripped.trim()}\n${block}` : block;
}

export interface LoyaltyOrderCandidate {
  id: string;
  code: string;
  createdAt: string;
  orderStatus?: string;
  paymentStatus?: string;
  pricingTotal: number;
  itemsCount: number;
  loyaltyCouponCode?: string;
}

export function isOrderValidForLoyalty(order: LoyaltyOrderCandidate): boolean {
  const statusNorm = (order.orderStatus ?? '').trim().toLowerCase();
  if (
    statusNorm.includes('cancelad') ||
    statusNorm.includes('estornad') ||
    statusNorm.includes('recusad') ||
    statusNorm.includes('orcamento') ||
    statusNorm.includes('orçamento') ||
    statusNorm.includes('aguardando pagamento')
  ) {
    return false;
  }

  const payNorm = (order.paymentStatus ?? 'aprovado').trim().toLowerCase();
  if (
    payNorm.includes('cancelad') ||
    payNorm.includes('recusad') ||
    payNorm.includes('estornad') ||
    payNorm.includes('pendente') ||
    payNorm.includes('aguardando')
  ) {
    return false;
  }

  if (order.itemsCount <= 0) {
    return false;
  }

  return true;
}

function cloneState(state: LoyaltyState): LoyaltyState {
  return JSON.parse(JSON.stringify(state)) as LoyaltyState;
}

function hasOrderKey(
  list: string[],
  order: Pick<LoyaltyOrderCandidate, 'id' | 'code'>
): boolean {
  const id = String(order.id || '').trim();
  const code = String(order.code || '').trim().toUpperCase();
  return list.some((entry) => {
    const clean = String(entry || '').trim();
    return (Boolean(id) && clean === id) || (Boolean(code) && clean.toUpperCase() === code);
  });
}

function addOrderKeys(
  list: string[],
  order: Pick<LoyaltyOrderCandidate, 'id' | 'code'>
): void {
  if (order.id && !list.includes(String(order.id))) {
    list.push(String(order.id));
  }
  if (order.code && !list.includes(String(order.code))) {
    list.push(String(order.code));
  }
}

export function validateLoyaltyCouponForCustomer(
  state: LoyaltyState | null | undefined,
  rawCode: string | null | undefined
):
  | { valid: true; coupon: LoyaltyCoupon }
  | { valid: false; reason: string } {
  const code = (rawCode ?? '').trim().toUpperCase();
  if (!code) {
    return { valid: false, reason: 'Informe o código do cupom fidelidade.' };
  }
  if (!state) {
    return { valid: false, reason: 'Cartão fidelidade não encontrado para este cliente.' };
  }

  const match = state.coupons.find(
    (c) => c.code.trim().toUpperCase() === code
  );
  if (!match) {
    return {
      valid: false,
      reason: 'Cupom de fidelidade inválido para esta conta.',
    };
  }
  if (match.status === 'used') {
    return {
      valid: false,
      reason: 'Este cupom de 20% de desconto já foi utilizado e não pode ser reutilizado.',
    };
  }
  return { valid: true, coupon: match };
}

/**
 * Reconciles the customer's loyalty ledger against all real orders in NocoDB.
 * - Guarantees 1 stamp per valid confirmed order (idempotent by order id & code).
 * - Ignores canceled, unpaid, or incomplete orders (and revokes invalid stamps on active card if canceled later).
 * - Unlocks an exclusive single-use 20% coupon when 3 stamps are earned.
 * - Redeems coupon and automatically starts a new empty 3-slot card when an order uses the coupon.
 */
export function reconcileLoyaltyState(params: {
  customerId: string;
  currentState?: LoyaltyState | null;
  orders: LoyaltyOrderCandidate[];
  nowIso?: string;
}): LoyaltyState {
  const { customerId, currentState, orders, nowIso = new Date().toISOString() } = params;
  const state = currentState
    ? cloneState(currentState)
    : createInitialLoyaltyState(customerId, nowIso);
  state.customerId = String(customerId || state.customerId);

  const sortedOrders = [...orders].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );

  // Remove any active-card stamp whose order is now canceled/unpaid
  if (state.activeCard.stamps.length > 0 && sortedOrders.length > 0) {
    const canceledKeys = new Set<string>();
    for (const o of sortedOrders) {
      if (!isOrderValidForLoyalty(o)) {
        if (o.id) canceledKeys.add(String(o.id));
        if (o.code) canceledKeys.add(String(o.code).toUpperCase());
      }
    }
    if (canceledKeys.size > 0) {
      const filteredStamps = state.activeCard.stamps.filter(
        (s) =>
          !canceledKeys.has(String(s.orderId)) &&
          !canceledKeys.has(String(s.orderCode).toUpperCase())
      );
      if (filteredStamps.length !== state.activeCard.stamps.length) {
        state.activeCard.stamps = filteredStamps.map((s, idx) => ({
          ...s,
          stampNumber: (idx + 1) as 1 | 2 | 3,
        }));
        state.stampedOrderIds = state.stampedOrderIds.filter(
          (k) => !canceledKeys.has(k) && !canceledKeys.has(k.toUpperCase())
        );
        if (
          state.activeCard.stamps.length < LOYALTY_TARGET_STAMPS &&
          state.activeCard.status === 'completo'
        ) {
          state.activeCard.status = 'em_andamento';
          state.activeCard.completedAt = undefined;
          const revokedCode = state.activeCard.couponCode;
          state.activeCard.couponCode = undefined;
          if (revokedCode) {
            state.coupons = state.coupons.filter(
              (c) => !(c.code === revokedCode && c.status === 'available')
            );
          }
        }
      }
    }
  }

  for (const order of sortedOrders) {
    if (!isOrderValidForLoyalty(order)) continue;

    // 1. Check if this order redeemed an available 20% coupon
    const usedCouponCode = (order.loyaltyCouponCode ?? '').trim().toUpperCase();
    if (
      usedCouponCode &&
      !hasOrderKey(state.redeemedOrderIds, order)
    ) {
      const couponIdx = state.coupons.findIndex(
        (c) =>
          c.code.trim().toUpperCase() === usedCouponCode &&
          c.status === 'available'
      );
      if (couponIdx >= 0) {
        const redeemedCoupon = {
          ...state.coupons[couponIdx],
          status: 'used' as const,
          usedAt: order.createdAt || nowIso,
          usedOrderId: order.id,
          usedOrderCode: order.code,
        };
        state.coupons[couponIdx] = redeemedCoupon;
        addOrderKeys(state.redeemedOrderIds, order);

        // Close active card (if it matches this coupon) and start a brand-new 0/3 card
        if (
          state.activeCard.couponCode?.toUpperCase() === usedCouponCode ||
          state.activeCard.cardId === redeemedCoupon.cardId
        ) {
          state.completedCards.push({
            ...state.activeCard,
            status: 'resgatado',
            redeemedAt: order.createdAt || nowIso,
          });
          const nextCycle = state.activeCard.cycleNumber + 1;
          state.activeCard = createEmptyCard(
            customerId,
            nextCycle,
            order.createdAt || nowIso
          );
        }
        continue;
      }
    }

    // Never stamp an order that was already counted or used to redeem a coupon
    if (
      hasOrderKey(state.stampedOrderIds, order) ||
      hasOrderKey(state.redeemedOrderIds, order)
    ) {
      continue;
    }

    // 2. Add 1 stamp if active card still has open space (< 3)
    if (state.activeCard.stamps.length < LOYALTY_TARGET_STAMPS) {
      const nextNum = (state.activeCard.stamps.length + 1) as 1 | 2 | 3;
      const newStamp: LoyaltyStamp = {
        stampNumber: nextNum,
        orderId: String(order.id),
        orderCode: String(order.code),
        stampedAt: order.createdAt || nowIso,
        orderTotal: Math.round(Number(order.pricingTotal || 0) * 100) / 100,
        cardId: state.activeCard.cardId,
      };
      state.activeCard.stamps.push(newStamp);
      addOrderKeys(state.stampedOrderIds, order);

      if (state.activeCard.stamps.length === LOYALTY_TARGET_STAMPS) {
        state.activeCard.status = 'completo';
        state.activeCard.completedAt = order.createdAt || nowIso;

        const alreadyIssuedForCard = state.coupons.find(
          (c) => c.cardId === state.activeCard.cardId
        );
        if (!alreadyIssuedForCard) {
          const couponCode = generateLoyaltyCouponCode(
            customerId,
            state.activeCard.cycleNumber
          );
          const newCoupon: LoyaltyCoupon = {
            code: couponCode,
            cardId: state.activeCard.cardId,
            cycleNumber: state.activeCard.cycleNumber,
            discountRate: LOYALTY_DISCOUNT_RATE,
            status: 'available',
            issuedAt: order.createdAt || nowIso,
          };
          state.coupons.push(newCoupon);
          state.activeCard.couponCode = couponCode;
        } else {
          state.activeCard.couponCode = alreadyIssuedForCard.code;
        }
      }
    }
  }

  state.availableCoupon =
    state.coupons.find((c) => c.status === 'available') ?? null;
  state.totalValidOrders = Array.from(
    new Set(
      sortedOrders
        .filter(isOrderValidForLoyalty)
        .map((o) => String(o.code || o.id))
    )
  ).length;
  state.updatedAt = nowIso;

  return state;
}

export function buildErpLoyaltySyncInfo(
  state: LoyaltyState,
  couponAppliedInThisOrder?: string,
  discountAppliedInThisOrder?: number
): ErpLoyaltySyncInfo {
  return {
    customerId: state.customerId,
    cardId: state.activeCard.cardId,
    cycleNumber: state.activeCard.cycleNumber,
    stampsCount: state.activeCard.stamps.length,
    stampsTarget: 3,
    cardStatus: state.activeCard.status,
    stampedOrders: state.activeCard.stamps.map((s) => ({
      orderId: s.orderId,
      orderCode: s.orderCode,
      stampedAt: s.stampedAt,
    })),
    coupons: state.coupons,
    ...(couponAppliedInThisOrder ? { couponAppliedInThisOrder } : {}),
    ...(typeof discountAppliedInThisOrder === 'number' &&
    discountAppliedInThisOrder > 0
      ? { discountAppliedInThisOrder }
      : {}),
  };
}
