import {
  Address,
  CartItem,
  CustomerProfile,
  Order,
  PromotionCalculation,
} from '../types';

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
 * Computes cart & checkout totals applying the automatic first-purchase promotion
 * (5% product discount) when eligible, with no shipping fee charged.
 */
export function calculateOrderPricing(params: {
  items: CartItem[];
  customer: CustomerProfile | null;
  customerOrders: Order[];
  allOrders?: Order[];
  emailToCheck?: string;
  address?: Partial<Address> | null;
  hasAddressProvided?: boolean;
}): PromotionCalculation {
  const { items, customer, customerOrders, allOrders, emailToCheck } = params;

  const rawSubtotal = items.reduce(
    (sum, item) => sum + Math.max(0, item.unitPrice) * Math.max(1, item.quantity),
    0
  );
  const subtotal = Math.round(rawSubtotal * 100) / 100;

  if (subtotal <= 0) {
    return {
      isEligible: false,
      subtotal: 0,
      discountRate: 0,
      discountAmount: 0,
      shippingFee: 0,
      originalShippingFee: 0,
      freeShippingApplied: false,
      total: 0,
      reason: 'Carrinho vazio.',
    };
  }

  const eligibility = checkFirstPurchaseEligibility(
    customer,
    customerOrders,
    emailToCheck,
    allOrders
  );

  const discountRate = eligibility.eligible ? 0.05 : 0;
  const discountAmount = eligibility.eligible
    ? Math.round(subtotal * 0.05 * 100) / 100
    : 0;

  // Guard strictly against negative values
  const discountedSubtotal = Math.max(0, subtotal - discountAmount);
  const total = Math.max(0, Math.round(discountedSubtotal * 100) / 100);

  return {
    isEligible: eligibility.eligible,
    subtotal,
    discountRate,
    discountAmount,
    shippingFee: 0,
    originalShippingFee: 0,
    freeShippingApplied: false,
    total,
    reason: eligibility.reason,
  };
}
