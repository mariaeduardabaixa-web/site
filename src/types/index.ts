export type AppView =
  | 'home'
  | 'size-select'
  | 'studio'
  | 'cart'
  | 'checkout'
  | 'account';

export type BagSizeId = 'P' | 'M' | 'G';

export type BagSide = 'front' | 'back';

export type StudioTool =
  | 'model'
  | 'colors'
  | 'prints'
  | 'text'
  | 'draw'
  | 'bottons'
  | 'elements';

export type PrintCategory =
  | 'Minimalistas'
  | 'Florais'
  | 'Abstratas'
  | 'Geométricas'
  | 'Natureza'
  | 'Artísticas'
  | 'Vintage'
  | 'Tipográficas'
  | 'Modernas';

export interface BagSizeSpec {
  id: BagSizeId;
  name: string;
  label: string;
  price: number;
  widthCm: number;
  heightCm: number;
  depthCm: number;
  handleDropCm: number;
  capacityDesc: string;
  summary: string;
}

export interface CottonColorOption {
  id: string;
  name: string;
  hex: string;
}

export interface PrintTemplate {
  id: string;
  name: string;
  category: PrintCategory;
  imageUrl: string;
}

export interface BottonTemplate {
  id: string;
  name: string;
  imageUrl: string;
  defaultBorderColor: string;
}

export interface BaseBagElement {
  id: string;
  name: string;
  side: BagSide;
  x: number; // Normalized [-0.42, 0.42] relative to bag face width
  y: number; // Normalized [-0.42, 0.42] relative to bag face height
  scale: number; // Relative scale (0.15 to 1.4)
  rotation: number; // Degrees (-180 to 180)
  visible: boolean;
  zIndex: number;
}

export interface PrintElement extends BaseBagElement {
  type: 'print';
  imageUrl: string;
  isCustomUpload: boolean;
  category?: PrintCategory;
}

export interface TextElement extends BaseBagElement {
  type: 'text';
  text: string;
  fontFamily: string;
  color: string;
  align: 'left' | 'center' | 'right';
}

export type BottonShape = 'round' | 'square' | 'heart';
export type BottonFinish = 'matte' | 'glossy';

export interface BottonElement extends BaseBagElement {
  type: 'botton';
  imageUrl: string;
  shape: BottonShape;
  finish: BottonFinish;
  borderColor: string;
  showBorder: boolean;
  isCustomPhoto: boolean;
}

export interface DrawingStroke {
  id: string;
  side: BagSide;
  points: Array<{ u: number; v: number }>; // Normalized [0..1] face UV coordinates
  color: string;
  size: number; // Stroke width in normalized canvas units
  isEraser: boolean;
}

export interface DrawingLayerMeta {
  id: string;
  type: 'drawing';
  name: string;
  side: BagSide;
  visible: boolean;
  zIndex: number;
}

export type BagElement = PrintElement | TextElement | BottonElement;

export interface BagConfiguration {
  id: string;
  size: BagSizeId;
  bodyColor: string;
  handleColor: string;
  unifiedColor: boolean;
  elements: BagElement[];
  drawingStrokes: DrawingStroke[];
  drawingVisible: boolean;
  modelProvider: 'procedural-v1' | 'glb-official';
  updatedAt: string;
}

export interface CartItem {
  id: string;
  configuration: BagConfiguration;
  quantity: number;
  unitPrice: number;
  previewDataUrl: string;
  createdAt: string;
}

export interface Address {
  id: string;
  label: string;
  cep: string;
  street: string;
  number: string;
  complement?: string;
  reference?: string;
  neighborhood: string;
  city: string;
  state: string;
  isDefault: boolean;
}

export interface LoyaltyStamp {
  stampNumber: 1 | 2 | 3;
  orderId: string;
  orderCode: string;
  stampedAt: string;
  orderTotal: number;
  cardId: string;
}

export interface LoyaltyCoupon {
  code: string;
  cardId: string;
  cycleNumber: number;
  discountRate: number;
  status: 'available' | 'used';
  issuedAt: string;
  usedAt?: string;
  usedOrderId?: string;
  usedOrderCode?: string;
}

export interface LoyaltyCardRecord {
  cardId: string;
  cycleNumber: number;
  stampsTarget: 3;
  stamps: LoyaltyStamp[];
  status: 'em_andamento' | 'completo' | 'resgatado';
  createdAt: string;
  completedAt?: string;
  redeemedAt?: string;
  couponCode?: string;
}

export interface LoyaltyState {
  customerId: string;
  activeCard: LoyaltyCardRecord;
  completedCards: LoyaltyCardRecord[];
  coupons: LoyaltyCoupon[];
  availableCoupon: LoyaltyCoupon | null;
  totalValidOrders: number;
  stampedOrderIds: string[];
  redeemedOrderIds: string[];
  updatedAt: string;
}

export interface ErpLoyaltySyncInfo {
  customerId: string;
  cardId: string;
  cycleNumber: number;
  stampsCount: number;
  stampsTarget: 3;
  cardStatus: LoyaltyCardRecord['status'];
  stampedOrders: Array<{
    orderId: string;
    orderCode: string;
    stampedAt: string;
  }>;
  coupons: LoyaltyCoupon[];
  couponAppliedInThisOrder?: string;
  discountAppliedInThisOrder?: number;
}

export interface CustomerProfile {
  id: string;
  name: string;
  email: string;
  phone: string;
  savedForFuture: boolean;
  hasUsedFirstPurchasePromo: boolean;
  addresses: Address[];
  loyalty?: LoyaltyState;
  createdAt: string;
}

export interface PromotionCalculation {
  isEligible: boolean;
  subtotal: number;
  originalSubtotal?: number;
  promotionalSubtotal?: number;
  discountRate: number;
  discountAmount: number;
  firstPurchaseDiscountAmount?: number;
  christmasPromoApplied?: boolean;
  christmasDiscountRate?: number;
  christmasDiscountAmount?: number;
  christmasCampaignName?: string;
  shippingFee: number;
  originalShippingFee: number;
  freeShippingApplied: boolean;
  shippingCalculated?: boolean;
  shippingLabel?: string;
  total: number;
  reason: string;
  loyaltyCouponApplied?: boolean;
  loyaltyCouponCode?: string;
  loyaltyDiscountAmount?: number;
}

export type DeliveryTrackingRegion = 'monte_alto_sp' | 'correios';

export type ErpOrderStatusCode =
  | 'SAIU_PARA_ENTREGA'
  | 'ENVIADO_CORREIOS'
  | 'PEDIDO_ENTREGUE'
  | 'ENTREGA_CONFIRMADA_CLIENTE';

export type OrderTimelineStatus =
  | 'Saiu para entrega'
  | 'Enviado para os Correios'
  | 'Pedido entregue';

export interface OrderTimelineEntry {
  step: number;
  erpCode?: ErpOrderStatusCode;
  status: OrderTimelineStatus;
  completed: boolean;
  timestamp?: string;
  note?: string;
  source?: 'erp_wms_demo' | 'erp_wms_sync' | 'customer_confirmation';
}

export interface ErpStatusUpdateEvent {
  orderId?: string;
  orderReference: string;
  erpCode: ErpOrderStatusCode;
  statusLabel?: OrderTimelineStatus;
  updatedAt: string;
  note?: string;
}

export interface ErpDeliveryConfirmationPayload {
  schemaVersion: '1.0';
  eventType: 'CUSTOMER_DELIVERY_CONFIRMED';
  targetModule: 'Pedidos de Clientes';
  integrationStatus: 'synced' | 'pending_erp_connection';
  orderId: string;
  orderReference: string;
  customerId: string;
  customerEmail: string;
  deliveryMode: DeliveryTrackingRegion;
  shippingCity: string;
  shippingState: string;
  previousStatus: OrderTimelineStatus;
  previousErpCode: ErpOrderStatusCode;
  newStatus: 'Pedido entregue';
  newErpCode: 'ENTREGA_CONFIRMADA_CLIENTE';
  confirmedAt: string;
}

export interface OrderDeliveryConfirmation {
  confirmed: true;
  statusLabel: 'Pedido entregue';
  confirmedAt: string;
  previousStatus: OrderTimelineStatus;
  erpSyncStatus: 'synced' | 'pending_erp_connection';
  erpSyncedAt?: string;
  erpReferenceId?: string;
  erpPreparedPayload: ErpDeliveryConfirmationPayload;
}

export type PaymentMethod = 'credit_card_demo' | 'pix_demo' | 'boleto_demo';

export interface OrderPaymentInfo {
  method: PaymentMethod;
  label: string;
  last4?: string;
  installments?: number;
  status: 'Aprovado' | 'Aprovado (Demonstrativo)';
  paidAt: string;
}

export interface OrderReview {
  rating: 1 | 2 | 3 | 4 | 5;
  comment?: string;
  submittedAt: string;
  orderId: string;
  orderCode: string;
}

export interface Order {
  id: string;
  code: string;
  customerId: string;
  customerSnapshot: {
    name: string;
    email: string;
    phone: string;
  };
  shippingAddress: Address;
  items: CartItem[];
  pricing: {
    subtotal: number;
    originalSubtotal?: number;
    promotionalSubtotal?: number;
    discountAmount: number;
    shippingFee: number;
    originalShippingFee?: number;
    freeShippingApplied?: boolean;
    shippingLabel?: string;
    total: number;
    firstPurchasePromoApplied: boolean;
    firstPurchaseDiscountAmount?: number;
    christmasPromoApplied?: boolean;
    christmasDiscountRate?: number;
    christmasDiscountAmount?: number;
    christmasCampaignName?: string;
    loyaltyCouponApplied?: boolean;
    loyaltyCouponCode?: string;
    loyaltyDiscountAmount?: number;
  };
  orderStatus?: string;
  paymentStatusNoco?: string;
  payment: OrderPaymentInfo;
  deliveryMode?: DeliveryTrackingRegion;
  currentStepIndex: number; // 0 = active dispatch step, 1 = Pedido entregue (customer confirmed)
  erpStatusCode?: ErpOrderStatusCode;
  erpStatusLabel?: OrderTimelineStatus;
  deliveryConfirmation?: OrderDeliveryConfirmation;
  review?: OrderReview;
  timeline: OrderTimelineEntry[];
  isDemonstrativeTracking: true;
  erpPayload: ErpOrderPayload;
  createdAt: string;
}

export type ComplaintReason =
  | 'Defeito no produto'
  | 'Estampa incorreta'
  | 'Cor ou tamanho incorreto'
  | 'Danos no transporte'
  | 'Pedido incompleto'
  | 'Outros motivos';

export type ComplaintStatus =
  | 'Solicitação recebida'
  | 'Em análise pela qualidade'
  | 'Aguardando retorno'
  | 'Resolvido';

export interface ComplaintTicket {
  id: string;
  protocol: string;
  customerId: string;
  orderCode: string;
  reason: ComplaintReason;
  description: string;
  attachments: Array<{ name: string; dataUrl: string }>;
  status: ComplaintStatus;
  updates: Array<{ date: string; message: string }>;
  createdAt: string;
}

/**
 * Estrutura preparada para futura integração com o módulo
 * "Pedidos de Clientes" do ERP/WMS da Inside Ecobag.
 */
export interface ErpOrderPayload {
  schemaVersion: '1.0';
  targetModule: 'Pedidos de Clientes';
  integrationStatus: 'synced' | 'pending_erp_connection';
  orderReference: string;
  createdAt: string;
  customer: {
    id: string;
    name: string;
    email: string;
    phone: string;
  };
  deliveryAddress: Address;
  items: Array<{
    itemId: string;
    sku: string;
    size: BagSizeId;
    dimensionsCm: { width: number; height: number; depth: number };
    quantity: number;
    unitPrice: number;
    itemSubtotal: number;
    previewImageDataUrl: string;
    uploadedFiles: Array<{ elementId: string; type: 'print' | 'botton'; dataUrl: string }>;
    bag3DConfiguration: BagConfiguration;
  }>;
  financials: {
    productsSubtotal: number;
    originalSubtotal?: number;
    promotionalSubtotal?: number;
    discountAmount: number;
    shippingFee: number;
    originalShippingFee?: number;
    freeShippingApplied?: boolean;
    shippingLabel?: string;
    finalTotal: number;
    firstPurchasePromoUsed: boolean;
    firstPurchaseDiscountAmount?: number;
    christmasPromoApplied?: boolean;
    christmasDiscountRate?: number;
    christmasDiscountAmount?: number;
    christmasCampaignName?: string;
    loyaltyCouponCode?: string;
    loyaltyDiscountAmount?: number;
  };
  payment: OrderPaymentInfo;
  loyalty?: ErpLoyaltySyncInfo;
}
