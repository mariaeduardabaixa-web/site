import {
  Address,
  CartItem,
  CustomerProfile,
  Order,
  PromotionCalculation,
} from '../types';

export const CHRISTMAS_2027_PROMO_NAME = 'Promoção Especial de Natal 2027';
export const CHRISTMAS_2027_BADGE_LABEL = '15% OFF – Promoção de Natal';
export const CHRISTMAS_2027_START_DATE = '2027-12-01';
export const CHRISTMAS_2027_END_DATE = '2027-12-24';
export const CHRISTMAS_2027_DISCOUNT_RATE = 0.15;
export const CHRISTMAS_2027_TIMEZONE = 'America/Sao_Paulo';

export function roundCurrency(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * Resolves YYYY-MM-DD in Brasília timezone (America/Sao_Paulo) so campaign
 * boundaries (01/12/2027 to 24/12/2027) behave consistently across client and server.
 */
export function getSaoPauloDateKey(referenceDate: Date | string = new Date()): string {
  const parsed =
    referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const safeDate = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CHRISTMAS_2027_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(safeDate);
}

/**
 * Returns true strictly between 01/12/2027 and 24/12/2027 (inclusive).
 */
export function isChristmas2027PromoActive(
  referenceDate: Date | string = new Date()
): boolean {
  const dateKey = getSaoPauloDateKey(referenceDate);
  return (
    dateKey >= CHRISTMAS_2027_START_DATE && dateKey <= CHRISTMAS_2027_END_DATE
  );
}

/**
 * Returns true strictly after 24/12/2027 (starting 25/12/2027),
 * so promotional banners and discounts disappear automatically after the campaign ends.
 */
export function hasChristmas2027PromoEnded(
  referenceDate: Date | string = new Date()
): boolean {
  const dateKey = getSaoPauloDateKey(referenceDate);
  return dateKey > CHRISTMAS_2027_END_DATE;
}

export interface EcobagPromotionalPricing {
  promoActive: boolean;
  originalPrice: number;
  promotionalPrice: number;
  effectivePrice: number;
  discountAmount: number;
  discountRate: number;
  badgeLabel: string | null;
  campaignName: string | null;
}

/**
 * Computes unit pricing for any ecobag without altering original registered prices.
 */
export function getEcobagPromotionalPricing(
  originalPrice: number,
  referenceDate: Date | string = new Date()
): EcobagPromotionalPricing {
  const safeOriginal = Math.max(0, roundCurrency(originalPrice));
  const promoActive = isChristmas2027PromoActive(referenceDate);

  if (!promoActive || safeOriginal <= 0) {
    return {
      promoActive: false,
      originalPrice: safeOriginal,
      promotionalPrice: safeOriginal,
      effectivePrice: safeOriginal,
      discountAmount: 0,
      discountRate: 0,
      badgeLabel: null,
      campaignName: null,
    };
  }

  const promotionalPrice = roundCurrency(
    safeOriginal * (1 - CHRISTMAS_2027_DISCOUNT_RATE)
  );
  const discountAmount = roundCurrency(safeOriginal - promotionalPrice);

  return {
    promoActive: true,
    originalPrice: safeOriginal,
    promotionalPrice,
    effectivePrice: promotionalPrice,
    discountAmount,
    discountRate: CHRISTMAS_2027_DISCOUNT_RATE,
    badgeLabel: CHRISTMAS_2027_BADGE_LABEL,
    campaignName: CHRISTMAS_2027_PROMO_NAME,
  };
}

/**
 * Checks if a customer is eligible for the mandatory first-purchase promotion:
 * "5% DE DESCONTO NA PRIMEIRA COMPRA"
 */
export function checkFirstPurchaseEligibility(
  customer: CustomerProfile | null,
  customerOrders: Order[],
  emailToCheck?: string,
  allOrders?: Order[]
): { eligible: boolean; reason: string } {
  // Check by authenticated/identified customer record
  if (customer) {
    if (customer.hasUsedFirstPurchasePromo) {
      return {
        eligible: false,
        reason: 'Benefício de primeira compra já utilizado nesta conta.',
      };
    }
    const paidOrdersForCustomer = customerOrders.filter(
      (o) => o.customerId === customer.id
    );
    if (paidOrdersForCustomer.length > 0) {
      return {
        eligible: false,
        reason: 'Já existe pedido confirmado no histórico desta conta.',
      };
    }
    return {
      eligible: true,
      reason: 'Cliente elegível para 5% de desconto na primeira compra.',
    };
  }

  // If guest typed an email at checkout, verify against existing order history
  if (emailToCheck && allOrders) {
    const normalized = (emailToCheck ?? '').trim().toLowerCase();
    const priorByEmail = normalized
      ? allOrders.find(
          (o) =>
            (o.customerSnapshot?.email ?? '').trim().toLowerCase() === normalized
        )
      : undefined;
    if (priorByEmail) {
      return {
        eligible: false,
        reason: 'Este e-mail já possui uma compra confirmada anteriormente.',
      };
    }
  }

  return {
    eligible: true,
    reason: 'Primeira compra elegível para 5% de desconto.',
  };
}

/**
 * Computes cart & checkout totals applying the Christmas 2027 15% discount when active
 * (01/12/2027 to 24/12/2027) and any loyalty / first-purchase discount without ever
 * double-applying the Christmas 15% discount.
 */
export function calculateOrderPricing(params: {
  items: CartItem[];
  customer: CustomerProfile | null;
  customerOrders: Order[];
  allOrders?: Order[];
  emailToCheck?: string;
  address?: Partial<Address> | null;
  hasAddressProvided?: boolean;
  applyLoyaltyCoupon?: boolean;
  loyaltyCouponCode?: string;
  referenceDate?: Date | string;
}): PromotionCalculation {
  const {
    items,
    customer,
    customerOrders,
    allOrders,
    emailToCheck,
    applyLoyaltyCoupon,
    loyaltyCouponCode,
    referenceDate = new Date(),
  } = params;

  const originalSubtotal = roundCurrency(
    items.reduce(
      (sum, item) =>
        sum +
        Math.max(0, Number(item.unitPrice) || 0) *
          Math.max(1, Number(item.quantity) || 1),
      0
    )
  );

  if (originalSubtotal <= 0) {
    return {
      isEligible: false,
      subtotal: 0,
      originalSubtotal: 0,
      promotionalSubtotal: 0,
      discountRate: 0,
      discountAmount: 0,
      firstPurchaseDiscountAmount: 0,
      christmasPromoApplied: false,
      christmasDiscountRate: 0,
      christmasDiscountAmount: 0,
      shippingFee: 0,
      originalShippingFee: 0,
      freeShippingApplied: false,
      total: 0,
      reason: 'Carrinho vazio.',
      loyaltyCouponApplied: false,
    };
  }

  const christmasPromoApplied = isChristmas2027PromoActive(referenceDate);
  const promotionalSubtotal = christmasPromoApplied
    ? roundCurrency(
        items.reduce((sum, item) => {
          const unitPricing = getEcobagPromotionalPricing(
            Math.max(0, Number(item.unitPrice) || 0),
            referenceDate
          );
          return (
            sum +
            unitPricing.effectivePrice * Math.max(1, Number(item.quantity) || 1)
          );
        }, 0)
      )
    : originalSubtotal;

  const christmasDiscountAmount = christmasPromoApplied
    ? roundCurrency(Math.max(0, originalSubtotal - promotionalSubtotal))
    : 0;

  // Check if customer selected a valid available 20% Loyalty Card reward coupon
  const availableLoyaltyCoupon = customer?.loyalty?.availableCoupon ?? null;
  const requestedCode = (loyaltyCouponCode ?? '').trim().toUpperCase();
  const matchedLoyaltyCoupon =
    applyLoyaltyCoupon &&
    availableLoyaltyCoupon &&
    availableLoyaltyCoupon.status === 'available' &&
    (!requestedCode ||
      availableLoyaltyCoupon.code.trim().toUpperCase() === requestedCode)
      ? availableLoyaltyCoupon
      : null;

  if (matchedLoyaltyCoupon) {
    const extraRate = matchedLoyaltyCoupon.discountRate || 0.2;
    const loyaltyDiscountAmount = roundCurrency(promotionalSubtotal * extraRate);
    const totalDiscountAmount = roundCurrency(
      christmasDiscountAmount + loyaltyDiscountAmount
    );
    const total = Math.max(
      0,
      roundCurrency(originalSubtotal - totalDiscountAmount)
    );
    return {
      isEligible: false,
      subtotal: originalSubtotal,
      originalSubtotal,
      promotionalSubtotal,
      discountRate: extraRate,
      discountAmount: totalDiscountAmount,
      firstPurchaseDiscountAmount: 0,
      christmasPromoApplied,
      christmasDiscountRate: christmasPromoApplied
        ? CHRISTMAS_2027_DISCOUNT_RATE
        : 0,
      christmasDiscountAmount,
      ...(christmasPromoApplied
        ? { christmasCampaignName: CHRISTMAS_2027_PROMO_NAME }
        : {}),
      shippingFee: 0,
      originalShippingFee: 0,
      freeShippingApplied: false,
      total,
      reason: `Cupom fidelidade ${matchedLoyaltyCoupon.code} (20% de desconto) aplicado.`,
      loyaltyCouponApplied: true,
      loyaltyCouponCode: matchedLoyaltyCoupon.code,
      loyaltyDiscountAmount,
    };
  }

  const eligibility = checkFirstPurchaseEligibility(
    customer,
    customerOrders,
    emailToCheck,
    allOrders
  );

  const firstPurchaseRate = eligibility.eligible ? 0.05 : 0;
  const firstPurchaseDiscountAmount = eligibility.eligible
    ? roundCurrency(promotionalSubtotal * 0.05)
    : 0;

  const totalDiscountAmount = roundCurrency(
    christmasDiscountAmount + firstPurchaseDiscountAmount
  );

  // Guard strictly against negative values
  const total = Math.max(
    0,
    roundCurrency(originalSubtotal - totalDiscountAmount)
  );

  return {
    isEligible: eligibility.eligible,
    subtotal: originalSubtotal,
    originalSubtotal,
    promotionalSubtotal,
    discountRate: firstPurchaseRate,
    discountAmount: totalDiscountAmount,
    firstPurchaseDiscountAmount,
    christmasPromoApplied,
    christmasDiscountRate: christmasPromoApplied
      ? CHRISTMAS_2027_DISCOUNT_RATE
      : 0,
    christmasDiscountAmount,
    ...(christmasPromoApplied
      ? { christmasCampaignName: CHRISTMAS_2027_PROMO_NAME }
      : {}),
    shippingFee: 0,
    originalShippingFee: 0,
    freeShippingApplied: false,
    total,
    reason: eligibility.reason,
    loyaltyCouponApplied: false,
  };
}
