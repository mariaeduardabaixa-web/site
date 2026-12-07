import {
  BAG_SIZES,
  CLIENT_DELIVERY_CONFIRMED_STATUS,
} from '../data/catalog';
import { normalizeBrazilianUf } from './cepService';
import {
  Address,
  DeliveryTrackingRegion,
  ErpDeliveryConfirmationPayload,
  ErpOrderPayload,
  ErpOrderStatusCode,
  ErpStatusUpdateEvent,
  Order,
  OrderDeliveryConfirmation,
  OrderTimelineEntry,
  OrderTimelineStatus,
} from '../types';

export interface ErpStatusDefinition {
  stepIndex: number;
  code: ErpOrderStatusCode;
  label: OrderTimelineStatus;
  stageGroup: 'expedicao' | 'entrega';
}

export const MONTE_ALTO_STATUS_CATALOG: ErpStatusDefinition[] = [
  {
    stepIndex: 0,
    code: 'SAIU_PARA_ENTREGA',
    label: 'Saiu para entrega',
    stageGroup: 'entrega',
  },
  {
    stepIndex: 1,
    code: 'PEDIDO_ENTREGUE',
    label: 'Pedido entregue',
    stageGroup: 'entrega',
  },
];

export const CORREIOS_STATUS_CATALOG: ErpStatusDefinition[] = [
  {
    stepIndex: 0,
    code: 'ENVIADO_CORREIOS',
    label: 'Enviado para os Correios',
    stageGroup: 'expedicao',
  },
  {
    stepIndex: 1,
    code: 'PEDIDO_ENTREGUE',
    label: 'Pedido entregue',
    stageGroup: 'entrega',
  },
];

export const ERP_STATUS_CATALOG: ErpStatusDefinition[] = CORREIOS_STATUS_CATALOG;

/**
 * Identifica automaticamente se o endereço de entrega pertence a Monte Alto - SP.
 * Monte Alto - SP possui fluxo exclusivo ("Saiu para entrega" -> "Pedido entregue");
 * demais cidades seguem o fluxo ("Enviado para os Correios" -> "Pedido entregue").
 */
export function isMonteAltoSP(
  address?: Partial<Pick<Address, 'city' | 'state' | 'cep'>> | null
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
  const cepDigits = String(address.cep ?? '').replace(/\D/g, '');

  const isMonteAltoName =
    cityNorm === 'monte alto' ||
    cityNorm === 'monte alto sp' ||
    cityNorm === 'monte alto sao paulo';
  const isMonteAltoIbge =
    cityNorm === '3531308' && (stateUf === 'SP' || !stateUf);
  const isMonteAltoCep =
    cepDigits.startsWith('1591') && (stateUf === 'SP' || !stateUf);

  if (isMonteAltoName && stateUf === 'SP') return true;
  if (isMonteAltoName && !stateUf && cepDigits.startsWith('1591')) return true;
  if (isMonteAltoIbge) return true;
  if (isMonteAltoCep && (!cityNorm || /^\d+$/.test(cityNorm) || isMonteAltoName)) {
    return true;
  }
  return false;
}

export function getDeliveryTrackingRegion(
  address?: Partial<Pick<Address, 'city' | 'state' | 'cep'>> | null
): DeliveryTrackingRegion {
  return isMonteAltoSP(address) ? 'monte_alto_sp' : 'correios';
}

export function getTrackingCatalogForAddress(
  address?: Partial<Pick<Address, 'city' | 'state' | 'cep'>> | null
): ErpStatusDefinition[] {
  return isMonteAltoSP(address)
    ? MONTE_ALTO_STATUS_CATALOG
    : CORREIOS_STATUS_CATALOG;
}

export function getErpDefinitionByStep(
  stepIndex: number,
  address?: Partial<Pick<Address, 'city' | 'state' | 'cep'>> | null
): ErpStatusDefinition {
  const catalog = getTrackingCatalogForAddress(address);
  const safe = Math.max(0, Math.min(catalog.length - 1, Math.round(stepIndex)));
  return catalog[safe];
}

export function getErpDefinitionByCode(
  code?: ErpOrderStatusCode | string,
  address?: Partial<Pick<Address, 'city' | 'state' | 'cep'>> | null
): ErpStatusDefinition | null {
  if (!code) return null;
  const catalog = getTrackingCatalogForAddress(address);
  if (code === 'ENTREGA_CONFIRMADA_CLIENTE' || code === 'PEDIDO_ENTREGUE') {
    return catalog[1];
  }
  return catalog.find((item) => item.code === code) ?? null;
}

/**
 * Constrói a linha do tempo estrita de 2 etapas para o endereço informado.
 * Regra obrigatória: o pedido só avança para "Pedido entregue" após confirmação explícita do cliente.
 */
export function buildErpTimelineFromStep(
  _activeStepIndex: number,
  createdAtIso: string,
  deliveryConfirmation?: OrderDeliveryConfirmation,
  source: OrderTimelineEntry['source'] = 'erp_wms_sync',
  existingTimeline?: OrderTimelineEntry[],
  shippingAddress?: Partial<Pick<Address, 'city' | 'state' | 'cep'>> | null
): OrderTimelineEntry[] {
  const catalog = getTrackingCatalogForAddress(shippingAddress);
  const isConfirmed = Boolean(deliveryConfirmation?.confirmed);
  const activeIdx = isConfirmed ? 1 : 0;

  return catalog.map((def, idx) => {
    const prev = existingTimeline?.find((e) => e.status === def.label);
    const completed = idx <= activeIdx;
    const isFinalConfirmed = isConfirmed && idx === 1;

    const hasValidPrevTimestamp =
      Boolean(prev?.timestamp) &&
      prev?.source !== 'erp_wms_demo' &&
      !Number.isNaN(new Date(String(prev?.timestamp)).getTime());

    let timestamp: string | undefined;
    if (completed) {
      if (isFinalConfirmed && deliveryConfirmation?.confirmedAt) {
        timestamp = deliveryConfirmation.confirmedAt;
      } else if (idx === 0) {
        timestamp = hasValidPrevTimestamp ? prev?.timestamp : createdAtIso;
      }
    }

    return {
      step: idx + 1,
      erpCode: isFinalConfirmed ? 'ENTREGA_CONFIRMADA_CLIENTE' : def.code,
      status: def.label,
      completed,
      timestamp,
      note: isFinalConfirmed
        ? 'Recebimento confirmado pelo cliente.'
        : undefined,
      source: isFinalConfirmed
        ? 'customer_confirmation'
        : prev?.source === 'erp_wms_sync'
          ? 'erp_wms_sync'
          : source,
    };
  });
}

/**
 * Converte qualquer pedido para o modelo exato de acompanhamento por região:
 * - Monte Alto - SP: "Saiu para entrega" -> "Pedido entregue"
 * - Outras cidades: "Enviado para os Correios" -> "Pedido entregue"
 * Nunca marca como entregue sem confirmação explícita do cliente.
 */
export function normalizeOrderForErpView(order: Order): Order {
  const deliveryMode = getDeliveryTrackingRegion(order.shippingAddress);
  const isConfirmed = Boolean(order.deliveryConfirmation?.confirmed);
  const safeIdx = isConfirmed ? 1 : 0;
  const def = getErpDefinitionByStep(safeIdx, order.shippingAddress);

  const normalizedConfirmation: OrderDeliveryConfirmation | undefined =
    isConfirmed && order.deliveryConfirmation
      ? {
          ...order.deliveryConfirmation,
          confirmed: true,
          statusLabel: CLIENT_DELIVERY_CONFIRMED_STATUS,
          previousStatus:
            deliveryMode === 'monte_alto_sp'
              ? 'Saiu para entrega'
              : 'Enviado para os Correios',
        }
      : undefined;

  return {
    ...order,
    deliveryMode,
    currentStepIndex: safeIdx,
    erpStatusCode: isConfirmed ? 'ENTREGA_CONFIRMADA_CLIENTE' : def.code,
    erpStatusLabel: isConfirmed ? 'Pedido entregue' : def.label,
    ...(normalizedConfirmation
      ? { deliveryConfirmation: normalizedConfirmation }
      : { deliveryConfirmation: undefined }),
    timeline: buildErpTimelineFromStep(
      safeIdx,
      order.createdAt,
      normalizedConfirmation,
      'erp_wms_sync',
      order.timeline,
      order.shippingAddress
    ),
  };
}

export function getOrderCurrentStatus(order: Order): OrderTimelineStatus {
  if (order.deliveryConfirmation?.confirmed) {
    return 'Pedido entregue';
  }
  return isMonteAltoSP(order.shippingAddress)
    ? 'Saiu para entrega'
    : 'Enviado para os Correios';
}

export function canCustomerConfirmDelivery(order: Order): boolean {
  return !order.deliveryConfirmation?.confirmed;
}

export function canCustomerReviewOrder(order: Order): boolean {
  return Boolean(order.deliveryConfirmation?.confirmed) && !order.review;
}

/**
 * Recebe atualização de status do ERP/WMS garantindo que:
 * - Clientes de Monte Alto - SP veem apenas "Saiu para entrega" antes da confirmação.
 * - Clientes de outras cidades veem apenas "Enviado para os Correios" antes da confirmação.
 * - O pedido nunca muda automaticamente para "Pedido entregue" sem confirmação do cliente.
 */
export function applyErpStatusUpdateToOrder(
  order: Order,
  event: ErpStatusUpdateEvent
): Order {
  if (order.deliveryConfirmation?.confirmed) {
    return normalizeOrderForErpView(order);
  }

  const def = getErpDefinitionByStep(0, order.shippingAddress);
  const updatedTimeline = buildErpTimelineFromStep(
    0,
    order.createdAt,
    undefined,
    'erp_wms_sync',
    order.timeline,
    order.shippingAddress
  ).map((entry) =>
    entry.step === 1
      ? {
          ...entry,
          timestamp: event.updatedAt || entry.timestamp,
          source: 'erp_wms_sync' as const,
        }
      : entry
  );

  return {
    ...order,
    deliveryMode: getDeliveryTrackingRegion(order.shippingAddress),
    currentStepIndex: 0,
    erpStatusCode: def.code,
    erpStatusLabel: def.label,
    timeline: updatedTimeline,
  };
}

export function buildErpDeliveryConfirmationPayload(
  order: Pick<
    Order,
    'id' | 'code' | 'customerId' | 'customerSnapshot' | 'shippingAddress'
  >,
  confirmedAtIso: string,
  integrationStatus: 'synced' | 'pending_erp_connection' = 'pending_erp_connection'
): ErpDeliveryConfirmationPayload {
  const deliveryMode = getDeliveryTrackingRegion(order.shippingAddress);
  const dispatchDef = getErpDefinitionByStep(0, order.shippingAddress);

  return {
    schemaVersion: '1.0',
    eventType: 'CUSTOMER_DELIVERY_CONFIRMED',
    targetModule: 'Pedidos de Clientes',
    integrationStatus,
    orderId: order.id,
    orderReference: order.code,
    customerId: order.customerId,
    customerEmail: order.customerSnapshot.email,
    deliveryMode,
    shippingCity: order.shippingAddress.city || '',
    shippingState: normalizeBrazilianUf(order.shippingAddress.state),
    previousStatus: dispatchDef.label,
    previousErpCode: dispatchDef.code,
    newStatus: CLIENT_DELIVERY_CONFIRMED_STATUS,
    newErpCode: 'ENTREGA_CONFIRMADA_CLIENTE',
    confirmedAt: confirmedAtIso,
  };
}

export function queueDeliveryConfirmationForErpSync(
  _payload: ErpDeliveryConfirmationPayload
): { queued: false; status: 'pending_erp_connection'; message: string } {
  return {
    queued: false,
    status: 'pending_erp_connection',
    message: 'Recebimento confirmado com sucesso.',
  };
}

export function buildErpOrderPayload(
  order: Omit<Order, 'erpPayload'>
): ErpOrderPayload {
  return {
    schemaVersion: '1.0',
    targetModule: 'Pedidos de Clientes',
    integrationStatus: 'pending_erp_connection',
    orderReference: order.code,
    createdAt: order.createdAt,
    customer: {
      id: order.customerId,
      name: order.customerSnapshot.name,
      email: order.customerSnapshot.email,
      phone: order.customerSnapshot.phone,
    },
    deliveryAddress: order.shippingAddress,
    items: order.items.map((item) => {
      const sizeSpec = BAG_SIZES[item.configuration.size];
      const uploadedFiles: Array<{
        elementId: string;
        type: 'print' | 'botton';
        dataUrl: string;
      }> = [];

      for (const el of item.configuration.elements) {
        if (el.type === 'print' && el.isCustomUpload) {
          uploadedFiles.push({
            elementId: el.id,
            type: 'print',
            dataUrl: el.imageUrl,
          });
        } else if (el.type === 'botton' && el.isCustomPhoto) {
          uploadedFiles.push({
            elementId: el.id,
            type: 'botton',
            dataUrl: el.imageUrl,
          });
        }
      }

      return {
        itemId: item.id,
        sku: `IE-ECO-${item.configuration.size}`,
        size: item.configuration.size,
        dimensionsCm: {
          width: sizeSpec.widthCm,
          height: sizeSpec.heightCm,
          depth: sizeSpec.depthCm,
        },
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        itemSubtotal: Math.round(item.unitPrice * item.quantity * 100) / 100,
        previewImageDataUrl: item.previewDataUrl,
        uploadedFiles,
        bag3DConfiguration: item.configuration,
      };
    }),
    financials: {
      productsSubtotal: order.pricing.subtotal,
      ...(typeof order.pricing.originalSubtotal === 'number'
        ? { originalSubtotal: order.pricing.originalSubtotal }
        : {}),
      ...(typeof order.pricing.promotionalSubtotal === 'number'
        ? { promotionalSubtotal: order.pricing.promotionalSubtotal }
        : {}),
      discountAmount: order.pricing.discountAmount,
      shippingFee: order.pricing.shippingFee,
      ...(typeof order.pricing.originalShippingFee === 'number'
        ? { originalShippingFee: order.pricing.originalShippingFee }
        : {}),
      ...(typeof order.pricing.freeShippingApplied === 'boolean'
        ? { freeShippingApplied: order.pricing.freeShippingApplied }
        : {}),
      ...(order.pricing.shippingLabel
        ? { shippingLabel: order.pricing.shippingLabel }
        : {}),
      finalTotal: order.pricing.total,
      firstPurchasePromoUsed: order.pricing.firstPurchasePromoApplied,
      ...(typeof order.pricing.firstPurchaseDiscountAmount === 'number'
        ? { firstPurchaseDiscountAmount: order.pricing.firstPurchaseDiscountAmount }
        : {}),
      ...(order.pricing.christmasPromoApplied
        ? {
            christmasPromoApplied: true,
            christmasDiscountRate: order.pricing.christmasDiscountRate ?? 0.15,
            christmasDiscountAmount: order.pricing.christmasDiscountAmount ?? 0,
            christmasCampaignName:
              order.pricing.christmasCampaignName ??
              'Promoção Especial de Natal 2027',
          }
        : {}),
      ...(order.pricing.loyaltyCouponApplied
        ? {
            loyaltyCouponCode: order.pricing.loyaltyCouponCode,
            loyaltyDiscountAmount: order.pricing.loyaltyDiscountAmount,
          }
        : {}),
    },
    payment: order.payment,
  };
}

export async function queueOrderForErpSync(
  _payload: ErpOrderPayload
): Promise<{ queued: false; status: 'pending_erp_connection'; message: string }> {
  return {
    queued: false,
    status: 'pending_erp_connection',
    message:
      'Estrutura preparada para envio automático ao módulo "Pedidos de Clientes" assim que a API do ERP/WMS for conectada.',
  };
}
