import {
  Address,
  CartItem,
  CustomerProfile,
  Order,
  PromotionCalculation,
} from '../types';
import { normalizeBrazilianUf, VALID_BRAZILIAN_UFS } from './cepService';

export const CHRISTMAS_2027_PROMO_NAME = 'Promoção Especial de Natal 2027';
export const CHRISTMAS_2027_BADGE_LABEL = '15% OFF – Promoção de Natal';
export const CHRISTMAS_2027_START_DATE = '2027-12-01';
export const CHRISTMAS_2027_END_DATE = '2027-12-24';
export const CHRISTMAS_2027_DISCOUNT_RATE = 0.15;
export const CHRISTMAS_2027_TIMEZONE = 'America/Sao_Paulo';

export const MONTE_ALTO_FREE_SHIPPING_LABEL = 'Frete grátis – Monte Alto/SP';

export interface ShippingCalculation {
  shippingCalculated: boolean;
  freeShippingApplied: boolean;
  shippingFee: number;
  originalShippingFee: number;
  shippingLabel: string;
  shippingService?: string;
}

export function roundCurrency(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * Identifica exclusivamente pelos campos de cidade e UF se o endereço de entrega
 * pertence a Monte Alto / SP (não utiliza apenas o CEP).
 */
export function isMonteAltoFreeShippingAddress(
  address?: Partial<Pick<Address, 'city' | 'state'>> | null
): boolean {
  if (!address) return false;
  const cityNorm = String(address.city ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const stateUf = normalizeBrazilianUf(address.state);

  const isMonteAltoCity =
    cityNorm === 'monte alto' ||
    cityNorm === 'monte alto sp' ||
    cityNorm === 'monte alto sao paulo';

  return isMonteAltoCity && stateUf === 'SP';
}

const SUDESTE_SUL_UFS = new Set(['MG', 'RJ', 'ES', 'PR', 'SC', 'RS']);
const CENTRO_OESTE_UFS = new Set(['DF', 'GO', 'MS', 'MT']);
const NORDESTE_UFS = new Set(['BA', 'PE', 'CE', 'RN', 'PB', 'SE', 'AL', 'PI', 'MA']);

/**
 * Calcula o frete do pedido a partir da cidade e UF informadas no checkout:
 * - Monte Alto/SP: frete grátis automático (R$ 0,00) sem necessidade de cupom.
 * - Demais cidades: cálculo normal de frete (Correios por região + quantidade de ecobags),
 *   sem concessão automática de frete grátis.
 */
export function calculateShippingForAddress(params: {
  address?: Partial<Pick<Address, 'city' | 'state' | 'cep'>> | null;
  items: CartItem[];
}): ShippingCalculation {
  const { address, items } = params;
  const city = String(address?.city ?? '').trim();
  const stateUf = normalizeBrazilianUf(address?.state);

  if (!city || !VALID_BRAZILIAN_UFS.has(stateUf)) {
    return {
      shippingCalculated: false,
      freeShippingApplied: false,
      shippingFee: 0,
      originalShippingFee: 0,
      shippingLabel: 'A calcular após informar o endereço',
    };
  }

  if (isMonteAltoFreeShippingAddress({ city, state: stateUf })) {
    return {
      shippingCalculated: true,
      freeShippingApplied: true,
      shippingFee: 0,
      originalShippingFee: 0,
      shippingLabel: MONTE_ALTO_FREE_SHIPPING_LABEL,
      shippingService: 'Entrega Local - Monte Alto/SP',
    };
  }

  const totalUnits = Math.max(
    1,
    items.reduce((sum, item) => sum + Math.max(1, Number(item.quantity) || 1), 0)
  );
  const extraUnits = Math.max(0, totalUnits - 1);

  let baseFee = 39.9;
  let perExtraBag = 4.5;

  if (stateUf === 'SP') {
    baseFee = 16.9;
    perExtraBag = 2.5;
  } else if (SUDESTE_SUL_UFS.has(stateUf)) {
    baseFee = 22.9;
    perExtraBag = 3.0;
  } else if (CENTRO_OESTE_UFS.has(stateUf)) {
    baseFee = 27.9;
    perExtraBag = 3.5;
  } else if (NORDESTE_UFS.has(stateUf)) {
    baseFee = 33.9;
    perExtraBag = 4.0;
  }

  const shippingFee = roundCurrency(baseFee + extraUnits * perExtraBag);

  return {
    shippingCalculated: true,
    freeShippingApplied: false,
    shippingFee,
    originalShippingFee: shippingFee,
    shippingLabel: 'Frete (Correios)',
    shippingService: 'Correios',
  };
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
 * Computes cart & checkout totals applying:
 * - Christmas 2027 15% discount on ecobags when active (01/12/2027 to 24/12/2027)
 * - Loyalty coupon (20%) or First-purchase promo (5%) without double discounting
 * - Shipping fee rule: free shipping strictly for Monte Alto/SP (by city + UF),
 *   normal shipping calculation for all other cities.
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
    address,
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
      shippingCalculated: false,
      shippingLabel: 'A calcular após informar o endereço',
      total: 0,
      reason: 'Carrinho vazio.',
      loyaltyCouponApplied: false,
    };
  }

  const shipping = calculateShippingForAddress({ address, items });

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
      roundCurrency(originalSubtotal - totalDiscountAmount + shipping.shippingFee)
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
      shippingFee: shipping.shippingFee,
      originalShippingFee: shipping.originalShippingFee,
      freeShippingApplied: shipping.freeShippingApplied,
      shippingCalculated: shipping.shippingCalculated,
      shippingLabel: shipping.shippingLabel,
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
    roundCurrency(originalSubtotal - totalDiscountAmount + shipping.shippingFee)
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
    shippingFee: shipping.shippingFee,
    originalShippingFee: shipping.originalShippingFee,
    freeShippingApplied: shipping.freeShippingApplied,
    shippingCalculated: shipping.shippingCalculated,
    shippingLabel: shipping.shippingLabel,
    total,
    reason: eligibility.reason,
    loyaltyCouponApplied: false,
  };
}
