import {
  CLIENT_DELIVERY_CONFIRMED_STATUS,
  ORDER_TIMELINE_STEPS,
} from '../data/catalog';
import {
  Address,
  BagConfiguration,
  CartItem,
  ComplaintTicket,
  CustomerProfile,
  Order,
  OrderDeliveryConfirmation,
  OrderReview,
  OrderTimelineEntry,
} from '../types';
import {
  buildErpDeliveryConfirmationPayload,
  buildErpOrderPayload,
  buildErpTimelineFromStep,
  canCustomerConfirmDelivery,
  getErpDefinitionByStep,
  normalizeOrderForErpView,
  queueDeliveryConfirmationForErpSync,
} from './erpService';

const KEYS = {
  CART: 'inside_ecobag_cart_v1',
  DRAFT_BAG: 'inside_ecobag_draft_v1',
  CUSTOMERS: 'inside_ecobag_customers_v1',
  ACTIVE_CUSTOMER_ID: 'inside_ecobag_active_customer_v1',
  ORDERS: 'inside_ecobag_orders_v1',
  COMPLAINTS: 'inside_ecobag_complaints_v1',
  DEMO_ERP_STATE: 'inside_ecobag_demo_erp_state_v1',
};

interface DemoErpOverlayState {
  customerId?: string;
  orderId?: string;
  currentStepIndex?: number;
  deliveryConfirmation?: OrderDeliveryConfirmation;
  review?: OrderReview;
}

function getOverlayKey(
  order: Pick<Order, 'id' | 'code' | 'customerId'>
): string {
  const safeCust = String(order.customerId || '').trim();
  const safeOrd = String(order.id || order.code || '').trim();
  return `${safeCust}::${safeOrd}`;
}

function readDemoErpOverlayMap(): Record<string, DemoErpOverlayState> {
  return safeRead<Record<string, DemoErpOverlayState>>(KEYS.DEMO_ERP_STATE, {});
}

function writeDemoErpOverlay(
  order: Pick<Order, 'id' | 'code' | 'customerId'>,
  patch: Omit<DemoErpOverlayState, 'customerId' | 'orderId'>
): void {
  const map = readDemoErpOverlayMap();
  const key = getOverlayKey(order);
  map[key] = {
    ...(map[key] ?? {}),
    ...patch,
    customerId: order.customerId,
    orderId: order.id,
  };
  safeWrite(KEYS.DEMO_ERP_STATE, map);
}

function applyOverlayAndNormalize(
  rawOrder: Order,
  overlayMap: Record<string, DemoErpOverlayState>
): Order {
  const normalized = normalizeOrderForErpView(rawOrder);
  const overlay = overlayMap[getOverlayKey(normalized)];
  if (
    !overlay ||
    overlay.customerId !== normalized.customerId ||
    overlay.orderId !== normalized.id
  ) {
    return normalized;
  }

  const mergedConfirmation =
    normalized.deliveryConfirmation?.confirmed
      ? normalized.deliveryConfirmation
      : overlay.deliveryConfirmation?.confirmed
        ? overlay.deliveryConfirmation
        : undefined;
  const mergedReview = normalized.review ?? overlay.review;

  return normalizeOrderForErpView({
    ...normalized,
    currentStepIndex: mergedConfirmation ? 1 : 0,
    deliveryConfirmation: mergedConfirmation,
    review: mergedReview,
  });
}

function safeRead<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWrite<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Handle storage quota gracefully
  }
}

export function createTimelineFromStep(
  activeStepIndex: number,
  createdAtIso: string,
  deliveryConfirmation?: OrderDeliveryConfirmation,
  existingTimeline?: OrderTimelineEntry[],
  shippingAddress?: Order['shippingAddress']
): OrderTimelineEntry[] {
  return buildErpTimelineFromStep(
    activeStepIndex,
    createdAtIso,
    deliveryConfirmation,
    'erp_wms_sync',
    existingTimeline,
    shippingAddress
  );
}

/**
 * Serviço de persistência temporária separado da camada de UI.
 * Preparado para futura substituição por chamadas à API do NocoDB da Inside Ecobag.
 */
export const storageService = {
  // --- Draft Bag ---
  getDraftBag(): BagConfiguration | null {
    return safeRead<BagConfiguration | null>(KEYS.DRAFT_BAG, null);
  },

  saveDraftBag(config: BagConfiguration): void {
    safeWrite(KEYS.DRAFT_BAG, config);
  },

  // --- Cart ---
  getCart(): CartItem[] {
    return safeRead<CartItem[]>(KEYS.CART, []);
  },

  saveCart(items: CartItem[]): void {
    safeWrite(KEYS.CART, items);
  },

  clearCart(): void {
    safeWrite(KEYS.CART, []);
  },

  // --- Customers ---
  getCustomers(): CustomerProfile[] {
    return safeRead<CustomerProfile[]>(KEYS.CUSTOMERS, []);
  },

  getActiveCustomer(): CustomerProfile | null {
    const activeId = safeRead<string | null>(KEYS.ACTIVE_CUSTOMER_ID, null);
    if (!activeId) return null;
    const customers = this.getCustomers();
    return customers.find((c) => c.id === activeId) ?? null;
  },

  setActiveCustomer(customerId: string | null): void {
    safeWrite(KEYS.ACTIVE_CUSTOMER_ID, customerId);
  },

  upsertCustomer(profile: CustomerProfile): CustomerProfile {
    const customers = this.getCustomers();
    const incomingEmail = (profile.email ?? '').trim().toLowerCase();
    const idx = customers.findIndex(
      (c) =>
        c.id === profile.id ||
        (Boolean(incomingEmail) &&
          (c.email ?? '').trim().toLowerCase() === incomingEmail)
    );
    let updated: CustomerProfile;
    if (idx >= 0) {
      updated = {
        ...customers[idx],
        ...profile,
        id: profile.id || customers[idx].id,
        hasUsedFirstPurchasePromo:
          customers[idx].hasUsedFirstPurchasePromo ||
          profile.hasUsedFirstPurchasePromo,
        loyalty: profile.loyalty ?? customers[idx].loyalty,
      };
      customers[idx] = updated;
    } else {
      updated = profile;
      customers.push(updated);
    }
    safeWrite(KEYS.CUSTOMERS, customers);
    this.setActiveCustomer(updated.id);
    return updated;
  },

  findCustomerByEmail(email: string): CustomerProfile | null {
    const normalized = (email ?? '').trim().toLowerCase();
    if (!normalized) return null;
    return (
      this.getCustomers().find(
        (c) => (c.email ?? '').trim().toLowerCase() === normalized
      ) ?? null
    );
  },

  markFirstPurchasePromoUsed(customerId: string): CustomerProfile | null {
    const customers = this.getCustomers();
    const idx = customers.findIndex((c) => c.id === customerId);
    if (idx < 0) return null;
    customers[idx] = {
      ...customers[idx],
      hasUsedFirstPurchasePromo: true,
    };
    safeWrite(KEYS.CUSTOMERS, customers);
    return customers[idx];
  },

  saveCustomerAddress(customerId: string, address: Address): CustomerProfile | null {
    const customers = this.getCustomers();
    const idx = customers.findIndex((c) => c.id === customerId);
    if (idx < 0) return null;
    const existing = customers[idx].addresses;
    const nextAddresses = existing.some((a) => a.id === address.id)
      ? existing.map((a) =>
          a.id === address.id
            ? address
            : address.isDefault
              ? { ...a, isDefault: false }
              : a
        )
      : [
          ...existing.map((a) =>
            address.isDefault ? { ...a, isDefault: false } : a
          ),
          address,
        ];
    customers[idx] = {
      ...customers[idx],
      addresses: nextAddresses,
    };
    safeWrite(KEYS.CUSTOMERS, customers);
    return customers[idx];
  },

  deleteCustomerAddress(customerId: string, addressId: string): CustomerProfile | null {
    const customers = this.getCustomers();
    const idx = customers.findIndex((c) => c.id === customerId);
    if (idx < 0) return null;
    const filtered = customers[idx].addresses.filter((a) => a.id !== addressId);
    if (filtered.length > 0 && !filtered.some((a) => a.isDefault)) {
      filtered[0].isDefault = true;
    }
    customers[idx] = {
      ...customers[idx],
      addresses: filtered,
    };
    safeWrite(KEYS.CUSTOMERS, customers);
    return customers[idx];
  },

  // --- Orders ---
  getAllOrders(): Order[] {
    const overlayMap = readDemoErpOverlayMap();
    return safeRead<Order[]>(KEYS.ORDERS, []).map((order) =>
      applyOverlayAndNormalize(order, overlayMap)
    );
  },

  getOrdersByCustomer(customerId: string): Order[] {
    return this.getAllOrders().filter((o) => o.customerId === customerId);
  },

  createOrder(
    orderInput: Omit<Order, 'erpPayload' | 'timeline' | 'currentStepIndex'>
  ): Order {
    const orders = this.getAllOrders();
    const initialStep = 0;
    const def = getErpDefinitionByStep(initialStep, orderInput.shippingAddress);
    const timeline = createTimelineFromStep(
      initialStep,
      orderInput.createdAt,
      undefined,
      undefined,
      orderInput.shippingAddress
    );
    const baseOrder: Omit<Order, 'erpPayload'> = {
      ...orderInput,
      currentStepIndex: initialStep,
      erpStatusCode: def.code,
      erpStatusLabel: def.label,
      timeline,
    };
    const fullOrder = normalizeOrderForErpView({
      ...baseOrder,
      erpPayload: buildErpOrderPayload(baseOrder),
    });
    orders.unshift(fullOrder);
    safeWrite(KEYS.ORDERS, orders);
    return fullOrder;
  },

  advanceDemoOrderStep(orderId: string): Order | null {
    const orders = this.getAllOrders();
    const idx = orders.findIndex((o) => o.id === orderId);
    if (idx < 0) return null;
    // O pedido nunca avança automaticamente para "Pedido entregue" sem confirmação do cliente
    return normalizeOrderForErpView(orders[idx]);
  },

  /**
   * Registra a confirmação de recebimento feita pelo próprio cliente,
   * atualizando o status do pedido para "Pedido entregue" com data e horário exatos.
   */
  confirmOrderDelivery(
    orderId: string,
    serverConfirmation?: OrderDeliveryConfirmation
  ): {
    order: Order | null;
    alreadyConfirmed: boolean;
    syncMessage?: string;
  } {
    const orders = this.getAllOrders();
    const idx = orders.findIndex((o) => o.id === orderId);
    if (idx < 0) {
      return { order: null, alreadyConfirmed: false };
    }

    const current = normalizeOrderForErpView(orders[idx]);
    if (current.deliveryConfirmation?.confirmed && !serverConfirmation) {
      return { order: current, alreadyConfirmed: true };
    }

    if (!canCustomerConfirmDelivery(current) && !serverConfirmation) {
      return { order: current, alreadyConfirmed: false };
    }

    const confirmedAtIso =
      serverConfirmation?.confirmedAt || new Date().toISOString();
    const erpPreparedPayload =
      serverConfirmation?.erpPreparedPayload ??
      buildErpDeliveryConfirmationPayload(current, confirmedAtIso);
    const syncResult = queueDeliveryConfirmationForErpSync(erpPreparedPayload);

    const confirmation: OrderDeliveryConfirmation = serverConfirmation ?? {
      confirmed: true,
      statusLabel: CLIENT_DELIVERY_CONFIRMED_STATUS,
      confirmedAt: confirmedAtIso,
      previousStatus: erpPreparedPayload.previousStatus,
      erpSyncStatus: 'pending_erp_connection',
      erpPreparedPayload,
    };

    const deliveredStepIndex = 1;

    const updatedOrder = normalizeOrderForErpView({
      ...current,
      orderStatus: 'Entregue',
      currentStepIndex: deliveredStepIndex,
      erpStatusCode: 'ENTREGA_CONFIRMADA_CLIENTE',
      erpStatusLabel: CLIENT_DELIVERY_CONFIRMED_STATUS,
      deliveryConfirmation: confirmation,
      timeline: buildErpTimelineFromStep(
        deliveredStepIndex,
        current.createdAt,
        confirmation,
        'customer_confirmation',
        current.timeline,
        current.shippingAddress
      ),
    });

    orders[idx] = updatedOrder;
    safeWrite(KEYS.ORDERS, orders);
    writeDemoErpOverlay(updatedOrder, {
      currentStepIndex: deliveredStepIndex,
      deliveryConfirmation: confirmation,
    });

    return {
      order: updatedOrder,
      alreadyConfirmed: false,
      syncMessage: syncResult.message,
    };
  },

  submitOrderReview(
    orderId: string,
    rating: 1 | 2 | 3 | 4 | 5,
    comment?: string
  ): {
    order: Order | null;
    review?: OrderReview;
    error?: string;
  } {
    const orders = this.getAllOrders();
    const idx = orders.findIndex((o) => o.id === orderId);
    if (idx < 0) {
      return { order: null, error: 'Pedido não encontrado.' };
    }

    const current = orders[idx];
    if (!current.deliveryConfirmation?.confirmed) {
      return {
        order: current,
        error: 'Confirme a entrega antes de avaliar o pedido.',
      };
    }

    if (current.review) {
      return {
        order: current,
        review: current.review,
        error: 'Este pedido já foi avaliado.',
      };
    }

    const safeRating = Math.max(1, Math.min(5, Math.round(rating))) as
      | 1
      | 2
      | 3
      | 4
      | 5;
    const cleanComment = (comment ?? '').trim().slice(0, 1000);

    const review: OrderReview = {
      rating: safeRating,
      comment: cleanComment || undefined,
      submittedAt: new Date().toISOString(),
      orderId: current.id,
      orderCode: current.code,
    };

    const updatedOrder: Order = {
      ...current,
      review,
    };

    orders[idx] = updatedOrder;
    safeWrite(KEYS.ORDERS, orders);
    writeDemoErpOverlay(updatedOrder, { review });

    return { order: updatedOrder, review };
  },

  upsertOrderFromServer(order: Order): Order {
    const overlayMap = readDemoErpOverlayMap();
    const normalized = applyOverlayAndNormalize(order, overlayMap);
    const orders = this.getAllOrders();
    const idx = orders.findIndex(
      (o) =>
        o.customerId === normalized.customerId &&
        (o.id === normalized.id || o.code === normalized.code)
    );
    if (idx >= 0) {
      orders[idx] = normalized;
    } else {
      orders.unshift(normalized);
    }
    safeWrite(KEYS.ORDERS, orders);
    if (normalized.deliveryConfirmation?.confirmed) {
      writeDemoErpOverlay(normalized, {
        currentStepIndex: 1,
        deliveryConfirmation: normalized.deliveryConfirmation,
        review: normalized.review,
      });
    }
    return normalized;
  },

  mergeOrdersFromServer(serverOrders: Order[]): Order[] {
    const overlayMap = readDemoErpOverlayMap();
    const orders = this.getAllOrders();
    const byKey = new Map<string, Order>();
    const makeKey = (o: Pick<Order, 'customerId' | 'id' | 'code'>) =>
      `${o.customerId}::${o.id || o.code}`;

    for (const o of orders) {
      byKey.set(makeKey(o), o);
    }
    for (const s of serverOrders) {
      const key = makeKey(s);
      const existing = byKey.get(key);
      const mergedConfirmation = s.deliveryConfirmation?.confirmed
        ? s.deliveryConfirmation
        : existing?.deliveryConfirmation?.confirmed
          ? existing.deliveryConfirmation
          : undefined;
      const mergedCandidate: Order = existing
        ? {
            ...s,
            currentStepIndex: mergedConfirmation ? 1 : 0,
            deliveryConfirmation: mergedConfirmation,
            review: s.review ?? existing.review,
          }
        : s;
      byKey.set(key, applyOverlayAndNormalize(mergedCandidate, overlayMap));
    }
    const merged = Array.from(byKey.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    safeWrite(KEYS.ORDERS, merged);
    return merged;
  },

  // --- Complaints ---
  getComplaintsByCustomer(customerId: string): ComplaintTicket[] {
    return safeRead<ComplaintTicket[]>(KEYS.COMPLAINTS, []).filter(
      (t) => t.customerId === customerId
    );
  },

  createComplaint(ticket: ComplaintTicket): ComplaintTicket {
    const all = safeRead<ComplaintTicket[]>(KEYS.COMPLAINTS, []);
    all.unshift(ticket);
    safeWrite(KEYS.COMPLAINTS, all);
    return ticket;
  },
};
