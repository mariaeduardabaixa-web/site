import crypto from 'node:crypto';
import { Router, Request, Response, NextFunction } from 'express';
import {
  createRecord,
  deleteRecord,
  downloadAttachmentJson,
  fetchFullLinkedRecords,
  findLinkColumn,
  findRecordByAliases,
  getNocoConfigStatus,
  getRecordByPk,
  getRecordPk,
  getTableMeta,
  inspectAllTables,
  listLinkedRecords,
  listRecords,
  NocoApiError,
  NocoAttachmentItem,
  NocoNotConfiguredError,
  NocoTableKey,
  NocoTableMeta,
  readField,
  tryLinkRecords,
  updateRecord,
  uploadDataUrlAttachment,
  uploadJsonAttachment,
} from '../nocodbClient';
import {
  buildErpLoyaltySyncInfo,
  LoyaltyOrderCandidate,
  parseLoyaltyLedgerFromObservacoes,
  reconcileLoyaltyState,
  serializeLoyaltyToObservacoes,
  validateLoyaltyCouponForCustomer,
} from '../../src/services/loyaltyService';
import {
  buildErpDeliveryConfirmationPayload,
  buildErpTimelineFromStep,
  getDeliveryTrackingRegion,
  getErpDefinitionByStep,
  isMonteAltoSP,
  normalizeOrderForErpView,
} from '../../src/services/erpService';
import {
  calculateShippingForAddress,
  CHRISTMAS_2027_DISCOUNT_RATE,
  CHRISTMAS_2027_PROMO_NAME,
  getEcobagPromotionalPricing,
  isChristmas2027PromoActive,
  isMonteAltoFreeShippingAddress,
  MONTE_ALTO_FREE_SHIPPING_LABEL,
} from '../../src/services/promotionService';
import type {
  Address,
  LoyaltyState,
  Order,
  OrderDeliveryConfirmation,
} from '../../src/types';

export const nocodbRouter = Router();

const CATALOG_CACHE_TTL_MS = 120_000;
const LOGIN_CACHE_TTL_MS = 15_000;
const ORDERS_CACHE_TTL_MS = 15_000;

interface CatalogPayload {
  sizes: Record<BagSizeId, BagSizeSpec>;
  productIds: Partial<Record<BagSizeId, string>>;
}

let catalogCache: { fetchedAt: number; data: CatalogPayload } | null = null;
let catalogInFlight: Promise<CatalogPayload> | null = null;

type LoginResponsePayload = {
  customer: ReturnType<typeof mapCustomerRow>;
  orders: Awaited<ReturnType<typeof fetchCustomerFullOrders>>;
};

const loginCache = new Map<
  string,
  { fetchedAt: number; payload: LoginResponsePayload }
>();
const loginInFlight = new Map<string, Promise<LoginResponsePayload | null>>();

const ordersCache = new Map<
  string,
  { fetchedAt: number; orders: Awaited<ReturnType<typeof fetchCustomerFullOrders>> }
>();
const ordersInFlight = new Map<
  string,
  Promise<Awaited<ReturnType<typeof fetchCustomerFullOrders>>>
>();

function invalidateCustomerCaches(email?: string, customerId?: string) {
  const normEmail = email ? email.trim().toLowerCase() : '';
  if (normEmail) {
    loginCache.delete(normEmail);
  }
  if (customerId) {
    ordersCache.delete(customerId);
    for (const [k, v] of loginCache.entries()) {
      if (v.payload.customer.id === customerId) {
        loginCache.delete(k);
      }
    }
    for (const k of ordersCache.keys()) {
      if (k.startsWith(`${customerId}:`) || k === customerId) {
        ordersCache.delete(k);
      }
    }
  }
  if (!normEmail && !customerId) {
    loginCache.clear();
    ordersCache.clear();
  }
}

type BagSizeId = 'P' | 'M' | 'G';
type PaymentMethod = 'credit_card_demo' | 'pix_demo' | 'boleto_demo';

interface BagSizeSpec {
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

const DEFAULT_BAG_SIZES: Record<BagSizeId, BagSizeSpec> = {
  P: {
    id: 'P',
    name: 'Pequena (P)',
    label: 'Pequena',
    price: 50.0,
    widthCm: 28,
    heightCm: 32,
    depthCm: 8,
    handleDropCm: 21,
    capacityDesc: 'Ideal para livros, caderno e itens essenciais do dia.',
    summary: '28 × 32 × 8 cm · Algodão cru 280g',
  },
  M: {
    id: 'M',
    name: 'Média (M)',
    label: 'Média',
    price: 66.0,
    widthCm: 35,
    heightCm: 40,
    depthCm: 10,
    handleDropCm: 25,
    capacityDesc:
      'Proporção versátil para notebook de até 15", trabalho e compras.',
    summary: '35 × 40 × 10 cm · Algodão cru 280g',
  },
  G: {
    id: 'G',
    name: 'Grande (G)',
    label: 'Grande',
    price: 70.0,
    widthCm: 42,
    heightCm: 46,
    depthCm: 12,
    handleDropCm: 28,
    capacityDesc:
      'Capacidade ampla com fole lateral reforçado para viagens e feira.',
    summary: '42 × 46 × 12 cm · Algodão cru 280g',
  },
};


const PROMO_MARKER = '[IE_PROMO_1A_COMPRA_USADA]';
const DEFAULT_ADDR_MARKER = '[PADRAO]';
const VALID_BRAZILIAN_UFS = new Set([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO',
  'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI',
  'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
]);

const BRAZILIAN_STATE_NAME_TO_UF: Record<string, string> = {
  ACRE: 'AC',
  ALAGOAS: 'AL',
  AMAPA: 'AP',
  AMAZONAS: 'AM',
  BAHIA: 'BA',
  CEARA: 'CE',
  'DISTRITO FEDERAL': 'DF',
  'ESPIRITO SANTO': 'ES',
  GOIAS: 'GO',
  MARANHAO: 'MA',
  'MATO GROSSO': 'MT',
  'MATO GROSSO DO SUL': 'MS',
  'MINAS GERAIS': 'MG',
  PARA: 'PA',
  PARAIBA: 'PB',
  PARANA: 'PR',
  PERNAMBUCO: 'PE',
  PIAUI: 'PI',
  'RIO DE JANEIRO': 'RJ',
  'RIO GRANDE DO NORTE': 'RN',
  'RIO GRANDE DO SUL': 'RS',
  RONDONIA: 'RO',
  RORAIMA: 'RR',
  'SANTA CATARINA': 'SC',
  'SAO PAULO': 'SP',
  SERGIPE: 'SE',
  TOCANTINS: 'TO',
};

function normalizeBrazilianUf(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const ascii = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
  const lettersOnly = ascii.replace(/[^A-Z]/g, '');
  if (lettersOnly.length === 2 && VALID_BRAZILIAN_UFS.has(lettersOnly)) {
    return lettersOnly;
  }
  if (lettersOnly.startsWith('BR') && lettersOnly.length === 4) {
    const sub = lettersOnly.slice(2);
    if (VALID_BRAZILIAN_UFS.has(sub)) return sub;
  }
  const normalizedWords = ascii.replace(/\s+/g, ' ').trim();
  if (BRAZILIAN_STATE_NAME_TO_UF[normalizedWords]) {
    return BRAZILIAN_STATE_NAME_TO_UF[normalizedWords];
  }
  return lettersOnly.slice(0, 2);
}

async function linkRecordsWithRetry(params: {
  sourceTable: NocoTableKey;
  sourceRecordId: string;
  targetTable: NocoTableKey;
  targetRecordId: string;
  linkAliasHints?: string[];
}): Promise<boolean> {
  const first = await tryLinkRecords(params);
  if (first) return true;
  await new Promise((r) => setTimeout(r, 250));
  return tryLinkRecords(params);
}

function sanitizeString(value: unknown, maxLen = 240): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
}

function normalizeCep(cep: string): string {
  return cep.replace(/\D/g, '').slice(0, 8);
}

function formatCepDisplay(digits: string): string {
  if (digits.length === 8) {
    return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  }
  return digits;
}

function parseBooleanCell(val: unknown, fallback = false): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  if (typeof val === 'string') {
    const v = val.trim().toLowerCase();
    if (v === 'true' || v === '1' || v === 'sim' || v === 'yes') return true;
    if (v === 'false' || v === '0' || v === 'nao' || v === 'não' || v === 'no') {
      return false;
    }
  }
  return fallback;
}

function parseNumberCell(val: unknown, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const normalized = val.replace(/[R$\s]/g, '').replace(',', '.');
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function parseJsonSafe<T>(val: unknown, fallback: T): T {
  if (val && typeof val === 'object') return val as T;
  if (typeof val === 'string' && val.trim()) {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function mapTrackingToNocoStatus(
  isConfirmed: boolean,
  address?: Partial<Pick<Address, 'city' | 'state' | 'cep'>> | null
) {
  const deliveryMode = getDeliveryTrackingRegion(address);
  const isMonteAlto = deliveryMode === 'monte_alto_sp';
  const stepDef = getErpDefinitionByStep(isConfirmed ? 1 : 0, address);

  return {
    deliveryMode,
    isMonteAlto,
    stepDef,
    pedidoStatus: isConfirmed ? 'Entregue' : 'Enviado',
    entregaStatus: isConfirmed
      ? 'Entregue'
      : isMonteAlto
        ? 'Saiu para Entrega'
        : 'Em Transito',
    servicoContratado: isMonteAlto
      ? 'Entrega Local - Monte Alto/SP'
      : 'Correios',
  };
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !lower ||
    lower === 'localhost' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '::1' ||
    lower === '0:0:0:0:0:0:0:1' ||
    lower.startsWith('fe80:') ||
    lower.startsWith('fc') ||
    lower.startsWith('fd')
  ) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number(n));
    if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = octets;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

function parseSafeExternalWebhookUrl(rawUrl?: string): URL | null {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function dispatchDeliveryConfirmationToErpWebhook(
  payload: ReturnType<typeof buildErpDeliveryConfirmationPayload>
): Promise<{
  synced: boolean;
  syncedAt?: string;
  referenceId?: string;
}> {
  const targetUrl = parseSafeExternalWebhookUrl(process.env.ERP_WMS_WEBHOOK_URL);
  if (!targetUrl) {
    return { synced: false };
  }

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const token = String(process.env.ERP_WMS_API_TOKEN ?? '').trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(targetUrl.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      return { synced: false };
    }

    const body = (await res.json().catch(() => null)) as {
      referenceId?: unknown;
      id?: unknown;
    } | null;

    return {
      synced: true,
      syncedAt: new Date().toISOString(),
      referenceId:
        typeof body?.referenceId === 'string'
          ? body.referenceId.slice(0, 80)
          : typeof body?.id === 'string'
            ? body.id.slice(0, 80)
            : undefined,
    };
  } catch {
    return { synced: false };
  }
}

async function syncOrderDeliveryToEntregasTable(params: {
  orderId: string;
  orderCode: string;
  addressId?: string;
  addressSummary: Address;
  isConfirmed: boolean;
  eventTimestampIso: string;
}): Promise<void> {
  try {
    const entregasMeta = await getTableMeta('entregas').catch(() => null);
    if (!entregasMeta) return;

    const nocoTracking = mapTrackingToNocoStatus(
      params.isConfirmed,
      params.addressSummary
    );
    const cityLabel = params.addressSummary.city || '';
    const ufLabel = normalizeBrazilianUf(params.addressSummary.state);
    const destinationText = [cityLabel, ufLabel].filter(Boolean).join('/');
    const entregaTitle = `${params.orderCode} · ${nocoTracking.servicoContratado}`;
    const responseNote = params.isConfirmed
      ? `Recebimento confirmado pelo cliente em ${params.eventTimestampIso}${
          destinationText ? ` (${destinationText})` : ''
        }. Status atualizado para Pedido entregue.`
      : `${nocoTracking.stepDef.label}${
          destinationText ? ` (${destinationText})` : ''
        }`;

    const linkedEntregas = await fetchFullLinkedRecords({
      sourceTable: 'pedidos',
      sourceRecordId: params.orderId,
      targetTable: 'entregas',
      linkAliasHints: ['entregas', 'entrega'],
    });

    const existingEntrega = linkedEntregas[0];
    if (existingEntrega) {
      const entregaPk = getRecordPk(existingEntrega, entregasMeta);
      if (entregaPk) {
        await updateRecord('entregas', entregaPk, [
          { aliases: ['title'], value: entregaTitle },
          { aliases: ['codigodaentrega', 'codigo'], value: params.orderCode },
          {
            aliases: ['status'],
            value: params.isConfirmed ? 'Resolvida' : 'Aberta',
          },
          ...(params.isConfirmed
            ? [
                {
                  aliases: ['datadaentrega', 'dataentrega'],
                  value: params.eventTimestampIso,
                },
                { aliases: ['resposta'], value: responseNote },
                {
                  aliases: ['datadaresposta'],
                  value: params.eventTimestampIso,
                },
              ]
            : []),
        ]);
        return;
      }
    }

    const createdEntrega = await createRecord('entregas', [
      { aliases: ['title'], value: entregaTitle },
      { aliases: ['codigodaentrega', 'codigo'], value: params.orderCode },
      { aliases: ['dataenvio'], value: params.eventTimestampIso },
      {
        aliases: ['status'],
        value: params.isConfirmed ? 'Resolvida' : 'Aberta',
      },
      ...(params.isConfirmed
        ? [
            {
              aliases: ['datadaentrega', 'dataentrega'],
              value: params.eventTimestampIso,
            },
            { aliases: ['resposta'], value: responseNote },
            {
              aliases: ['datadaresposta'],
              value: params.eventTimestampIso,
            },
          ]
        : []),
    ]);

    const newEntregaId = getRecordPk(createdEntrega.record, createdEntrega.meta);
    if (newEntregaId) {
      await linkRecordsWithRetry({
        sourceTable: 'entregas',
        sourceRecordId: newEntregaId,
        targetTable: 'pedidos',
        targetRecordId: params.orderId,
        linkAliasHints: ['pedido', 'pedidos'],
      });
      if (params.addressId && !params.addressId.startsWith('addr-')) {
        await tryLinkRecords({
          sourceTable: 'entregas',
          sourceRecordId: newEntregaId,
          targetTable: 'enderecos',
          targetRecordId: params.addressId,
          linkAliasHints: ['endereco', 'enderecos'],
        });
      }
    }
  } catch {
    // Non-fatal: PedidosClientes maintains authoritative tracking state
  }
}

function encodeAddressReferenceField(
  reference?: string,
  isDefault?: boolean
): string | undefined {
  const cleanRef = sanitizeString(reference, 180);
  if (cleanRef && isDefault) {
    return `${cleanRef} ${DEFAULT_ADDR_MARKER}`;
  }
  if (cleanRef) return cleanRef;
  if (isDefault) return DEFAULT_ADDR_MARKER;
  return undefined;
}

function mapAddressRow(
  row: Record<string, unknown>,
  meta: NocoTableMeta
) {
  const referenciaRaw = String(
    readField(row, meta, ['referencia', 'observacoes']) ?? ''
  );
  const isDefaultByMarker = referenciaRaw.includes(DEFAULT_ADDR_MARKER);
  const cleanReference = sanitizeString(
    referenciaRaw.replace(DEFAULT_ADDR_MARKER, ''),
    180
  );
  return {
    id: getRecordPk(row, meta) || `addr-${Date.now()}`,
    label:
      sanitizeString(
        String(
          readField(row, meta, [
            'identificacao',
            'apelido',
            'label',
            'tipo',
            'titulo',
          ]) ?? 'Endereço'
        ),
        60
      ) || 'Endereço',
    cep: sanitizeString(
      String(readField(row, meta, ['cep', 'codigopostal', 'zipcode']) ?? ''),
      20
    ),
    street: sanitizeString(
      String(
        readField(row, meta, ['rua', 'logradouro', 'endereco', 'street']) ?? ''
      ),
      180
    ),
    number: sanitizeString(
      String(readField(row, meta, ['numero', 'number', 'nro']) ?? ''),
      30
    ),
    complement: sanitizeString(
      String(readField(row, meta, ['complemento', 'complement']) ?? ''),
      120
    ),
    ...(cleanReference ? { reference: cleanReference } : {}),
    neighborhood: sanitizeString(
      String(readField(row, meta, ['bairro', 'neighborhood']) ?? ''),
      120
    ),
    city: sanitizeString(
      String(readField(row, meta, ['cidade', 'city', 'municipio']) ?? ''),
      120
    ),
    state: normalizeBrazilianUf(
      readField(row, meta, ['estado', 'uf', 'state']) ?? ''
    ),
    isDefault:
      isDefaultByMarker ||
      parseBooleanCell(
        readField(row, meta, ['padrao', 'principal', 'isdefault', 'default']),
        false
      ),
  };
}

function mapCustomerRow(
  row: Record<string, unknown>,
  meta: NocoTableMeta,
  addresses: ReturnType<typeof mapAddressRow>[],
  hasPriorOrders: boolean,
  loyaltyOverride?: LoyaltyState
) {
  const id = getRecordPk(row, meta);
  const obs = String(readField(row, meta, ['observacoes', 'obs']) ?? '');
  const promoByMarker = obs.includes(PROMO_MARKER);
  const promoByBool = parseBooleanCell(
    readField(row, meta, [
      'primeiracomprausada',
      'usouprimeiracompra',
      'promousada',
      'hasusedfirstpurchasepromo',
    ]),
    false
  );
  const loyalty =
    loyaltyOverride ?? parseLoyaltyLedgerFromObservacoes(obs, id);

  return {
    id,
    name:
      sanitizeString(
        String(
          readField(row, meta, ['nome', 'nomefantasia', 'nomecompleto', 'name']) ??
            ''
        ),
        140
      ) || 'Cliente Inside Ecobag',
    email: sanitizeString(
      String(readField(row, meta, ['email', 'emailcliente', 'mail']) ?? ''),
      160
    ),
    phone: sanitizeString(
      String(
        readField(row, meta, ['telefone', 'whatsapp', 'celular', 'phone']) ?? ''
      ),
      40
    ),
    savedForFuture: true,
    hasUsedFirstPurchasePromo: promoByMarker || promoByBool || hasPriorOrders,
    addresses,
    loyalty,
    createdAt:
      sanitizeString(
        String(
          readField(row, meta, ['CreatedAt', 'created_at', 'createdat']) ??
            new Date().toISOString()
        ),
        60
      ) || new Date().toISOString(),
  };
}

function toLoyaltyCandidatesFromHydrated(
  orders: Array<{
    id: string;
    code: string;
    createdAt: string;
    orderStatus?: string;
    payment?: { status?: string };
    paymentStatusNoco?: string;
    pricing: { total: number; loyaltyCouponCode?: string };
    items: unknown[];
  }>
): LoyaltyOrderCandidate[] {
  return orders.map((o) => ({
    id: o.id,
    code: o.code,
    createdAt: o.createdAt,
    orderStatus: o.orderStatus,
    paymentStatus: o.paymentStatusNoco || o.payment?.status || 'Aprovado',
    pricingTotal: o.pricing.total,
    itemsCount: Math.max(1, o.items.length),
    loyaltyCouponCode: o.pricing.loyaltyCouponCode,
  }));
}

async function syncLoyaltyTablesInNocoDB(params: {
  customerId: string;
  customerName: string;
  loyalty: LoyaltyState;
  redeemedOrderId?: string;
  redeemedCouponCode?: string;
  strict?: boolean;
}): Promise<{
  nocoCouponIdsByCode: Map<string, string>;
}> {
  const {
    customerId,
    customerName,
    loyalty,
    redeemedOrderId,
    redeemedCouponCode,
    strict = false,
  } = params;
  const nocoCouponIdsByCode = new Map<string, string>();
  if (!customerId) return { nocoCouponIdsByCode };

  const cardsMeta = await getTableMeta('cartaoFidelidade');
  const cuponsMeta = await getTableMeta('cupons');

  const [existingCards, existingCupons] = await Promise.all([
    fetchFullLinkedRecords({
      sourceTable: 'clientes',
      sourceRecordId: customerId,
      targetTable: 'cartaoFidelidade',
      linkAliasHints: ['cartaofidelidades', 'cartaofidelidade'],
    }),
    fetchFullLinkedRecords({
      sourceTable: 'clientes',
      sourceRecordId: customerId,
      targetTable: 'cupons',
      linkAliasHints: ['cupons', 'cupom'],
    }),
  ]);

  const allCards = [...loyalty.completedCards, loyalty.activeCard];
  const nocoCardPkByCardId = new Map<string, string>();

  for (const card of allCards) {
    const matchedCard = existingCards.find((row) => {
      const title = String(readField(row, cardsMeta, ['title']) ?? '');
      const rowCoupon = String(
        readField(row, cardsMeta, ['cupomgerado']) ?? ''
      ).trim();
      return (
        title.startsWith(card.cardId) ||
        (Boolean(card.couponCode) && rowCoupon === card.couponCode)
      );
    });

    const nocoStatus =
      card.status === 'resgatado'
        ? 'Benefício utilizado'
        : card.status === 'completo'
          ? 'completo'
          : 'Em andamento';
    const expectedTitle = `${card.cardId} · ${customerName}`.slice(0, 240);
    const validCount = card.stamps.length;
    const isAvailable = card.status === 'completo';
    const isUsed = card.status === 'resgatado';
    const completedDate = card.completedAt
      ? card.completedAt.slice(0, 10)
      : undefined;
    const generatedCoupon = card.couponCode ?? '';

    if (matchedCard) {
      const cardPk = getRecordPk(matchedCard, cardsMeta);
      if (cardPk) {
        nocoCardPkByCardId.set(card.cardId, cardPk);
        const curValid = parseNumberCell(
          readField(matchedCard, cardsMeta, ['comprasvalidas']),
          -1
        );
        const curFilled = parseNumberCell(
          readField(matchedCard, cardsMeta, ['espacopreenchido']),
          -1
        );
        const curAvail = parseBooleanCell(
          readField(matchedCard, cardsMeta, ['beneficiodisponivel']),
          false
        );
        const curUsed = parseBooleanCell(
          readField(matchedCard, cardsMeta, ['beneficioutilizado']),
          false
        );
        const curStatus = String(
          readField(matchedCard, cardsMeta, ['status']) ?? ''
        ).trim();
        const curCoupon = String(
          readField(matchedCard, cardsMeta, ['cupomgerado']) ?? ''
        ).trim();

        const needsUpdate =
          curValid !== validCount ||
          curFilled !== validCount ||
          curAvail !== isAvailable ||
          curUsed !== isUsed ||
          curStatus !== nocoStatus ||
          curCoupon !== generatedCoupon;

        if (needsUpdate) {
          await updateRecord('cartaoFidelidade', cardPk, [
            { aliases: ['title'], value: expectedTitle },
            { aliases: ['comprasvalidas'], value: validCount },
            { aliases: ['espacopreenchido'], value: validCount },
            { aliases: ['beneficiodisponivel'], value: isAvailable },
            { aliases: ['beneficioutilizado'], value: isUsed },
            ...(completedDate
              ? [{ aliases: ['dataconclusao'], value: completedDate }]
              : []),
            { aliases: ['cupomgerado'], value: generatedCoupon },
            { aliases: ['status'], value: nocoStatus },
          ]);
        }
      }
    } else {
      const createdCard = await createRecord('cartaoFidelidade', [
        { aliases: ['title'], value: expectedTitle },
        { aliases: ['comprasvalidas'], value: validCount },
        { aliases: ['espacopreenchido'], value: validCount },
        { aliases: ['beneficiodisponivel'], value: isAvailable },
        { aliases: ['beneficioutilizado'], value: isUsed },
        ...(completedDate
          ? [{ aliases: ['dataconclusao'], value: completedDate }]
          : []),
        { aliases: ['cupomgerado'], value: generatedCoupon },
        { aliases: ['status'], value: nocoStatus },
      ]);
      const cardPk = getRecordPk(createdCard.record, createdCard.meta);
      if (cardPk) {
        nocoCardPkByCardId.set(card.cardId, cardPk);
        const linked = await linkRecordsWithRetry({
          sourceTable: 'cartaoFidelidade',
          sourceRecordId: cardPk,
          targetTable: 'clientes',
          targetRecordId: customerId,
          linkAliasHints: ['clientes', 'cliente'],
        });
        if (strict && !linked) {
          throw new NocoApiError(
            'Não foi possível vincular o cartão fidelidade ao cliente no NocoDB.',
            502
          );
        }
      }
    }
  }

  for (const coupon of loyalty.coupons) {
    const matchedCoupon = existingCupons.find((row) => {
      const code = String(readField(row, cuponsMeta, ['codigo']) ?? '')
        .trim()
        .toUpperCase();
      return code === coupon.code.trim().toUpperCase();
    });

    const discountPct = Math.round((coupon.discountRate || 0.2) * 100);
    const targetStatus =
      coupon.status === 'used' ? 'Utilizado,' : 'Disponível';
    const createdDate = coupon.issuedAt ? coupon.issuedAt.slice(0, 10) : undefined;
    const usedDate = coupon.usedAt ? coupon.usedAt.slice(0, 10) : undefined;
    const nocoCardPk = nocoCardPkByCardId.get(coupon.cardId);

    if (matchedCoupon) {
      const couponPk = getRecordPk(matchedCoupon, cuponsMeta);
      if (couponPk) {
        nocoCouponIdsByCode.set(coupon.code.toUpperCase(), couponPk);
        const curStatusRaw = String(
          readField(matchedCoupon, cuponsMeta, ['status']) ?? ''
        ).trim();
        const curStatusNorm = curStatusRaw.toLowerCase();
        const isExpiredInNoco = curStatusNorm.includes('expirad');
        const nextStatus = isExpiredInNoco ? curStatusRaw : targetStatus;
        const statusDiffers =
          nextStatus.replace(/,/g, '').toLowerCase() !==
          curStatusRaw.replace(/,/g, '').toLowerCase();

        if (statusDiffers) {
          await updateRecord('cupons', couponPk, [
            { aliases: ['status'], value: nextStatus },
            ...(usedDate
              ? [
                  {
                    aliases: ['datadautiliacacao', 'datadautilizacao'],
                    value: usedDate,
                  },
                ]
              : []),
          ]);
        }

        const orderIdToLink =
          redeemedCouponCode &&
          redeemedCouponCode.toUpperCase() === coupon.code.toUpperCase()
            ? redeemedOrderId
            : coupon.usedOrderId && /^\d+$/.test(String(coupon.usedOrderId))
              ? String(coupon.usedOrderId)
              : undefined;

        if (coupon.status === 'used' && orderIdToLink) {
          await linkRecordsWithRetry({
            sourceTable: 'cupons',
            sourceRecordId: couponPk,
            targetTable: 'pedidos',
            targetRecordId: orderIdToLink,
            linkAliasHints: ['pedidoutilizado', 'pedidosclientes', 'pedido'],
          });
        }
      }
    } else {
      const createdCoupon = await createRecord('cupons', [
        { aliases: ['title'], value: `Fidelidade 20% · ${coupon.code}` },
        { aliases: ['codigo'], value: coupon.code },
        {
          aliases: ['tipodedesconto'],
          value: 'porcentagem ou valor fixo',
        },
        { aliases: ['valordesconto'], value: discountPct },
        { aliases: ['status'], value: targetStatus },
        ...(createdDate
          ? [{ aliases: ['datadacriacao'], value: createdDate }]
          : []),
        ...(usedDate
          ? [
              {
                aliases: ['datadautiliacacao', 'datadautilizacao'],
                value: usedDate,
              },
            ]
          : []),
      ]);
      const couponPk = getRecordPk(createdCoupon.record, createdCoupon.meta);
      if (couponPk) {
        nocoCouponIdsByCode.set(coupon.code.toUpperCase(), couponPk);
        const linkedCust = await linkRecordsWithRetry({
          sourceTable: 'cupons',
          sourceRecordId: couponPk,
          targetTable: 'clientes',
          targetRecordId: customerId,
          linkAliasHints: ['cliente', 'clientes'],
        });
        if (strict && !linkedCust) {
          throw new NocoApiError(
            'Não foi possível vincular o cupom de fidelidade ao cliente no NocoDB.',
            502
          );
        }
        if (nocoCardPk) {
          await linkRecordsWithRetry({
            sourceTable: 'cupons',
            sourceRecordId: couponPk,
            targetTable: 'cartaoFidelidade',
            targetRecordId: nocoCardPk,
            linkAliasHints: ['cartaofidelidade', 'cartaofidelidades'],
          });
        }
        const orderIdToLink =
          redeemedCouponCode &&
          redeemedCouponCode.toUpperCase() === coupon.code.toUpperCase()
            ? redeemedOrderId
            : coupon.usedOrderId && /^\d+$/.test(String(coupon.usedOrderId))
              ? String(coupon.usedOrderId)
              : undefined;
        if (coupon.status === 'used' && orderIdToLink) {
          await linkRecordsWithRetry({
            sourceTable: 'cupons',
            sourceRecordId: couponPk,
            targetTable: 'pedidos',
            targetRecordId: orderIdToLink,
            linkAliasHints: ['pedidoutilizado', 'pedidosclientes', 'pedido'],
          });
        }
      }
    }
  }

  return { nocoCouponIdsByCode };
}

async function syncAndPersistCustomerLoyalty(params: {
  customerRow: Record<string, unknown>;
  customerMeta: NocoTableMeta;
  orders: Array<{
    id: string;
    code: string;
    createdAt: string;
    orderStatus?: string;
    payment?: { status?: string };
    paymentStatusNoco?: string;
    pricing: { total: number; loyaltyCouponCode?: string };
    items: unknown[];
  }>;
  markFirstPurchasePromoCode?: string;
  redeemedOrderId?: string;
  redeemedCouponCode?: string;
  strict?: boolean;
}): Promise<{
  loyalty: LoyaltyState;
  updatedObs: string;
  nocoCouponIdsByCode: Map<string, string>;
}> {
  const {
    customerRow,
    customerMeta,
    orders,
    markFirstPurchasePromoCode,
    redeemedOrderId,
    redeemedCouponCode,
    strict = false,
  } = params;
  const customerId = getRecordPk(customerRow, customerMeta);
  const customerName =
    sanitizeString(
      String(
        readField(customerRow, customerMeta, [
          'nome',
          'nomecompleto',
          'name',
        ]) ?? ''
      ),
      140
    ) || 'Cliente Inside Ecobag';
  const existingObs = String(
    readField(customerRow, customerMeta, ['observacoes', 'obs']) ?? ''
  );
  const parsed = parseLoyaltyLedgerFromObservacoes(existingObs, customerId);
  const reconciled = reconcileLoyaltyState({
    customerId,
    currentState: parsed,
    orders: toLoyaltyCandidatesFromHydrated(orders),
  });

  // Check if any coupon was marked Expired/Used directly in NocoDB Cupons
  if (customerId) {
    try {
      const cuponsMeta = await getTableMeta('cupons');
      const nocoCupons = await fetchFullLinkedRecords({
        sourceTable: 'clientes',
        sourceRecordId: customerId,
        targetTable: 'cupons',
        linkAliasHints: ['cupons', 'cupom'],
      });
      for (const row of nocoCupons) {
        const code = String(readField(row, cuponsMeta, ['codigo']) ?? '')
          .trim()
          .toUpperCase();
        const st = String(readField(row, cuponsMeta, ['status']) ?? '')
          .trim()
          .toLowerCase();
        if (!code) continue;
        if (st.includes('expirad')) {
          reconciled.coupons = reconciled.coupons.map((c) =>
            c.code.toUpperCase() === code ? { ...c, status: 'used' as const } : c
          );
        }
      }
      reconciled.availableCoupon =
        reconciled.coupons.find((c) => c.status === 'available') ?? null;
    } catch {
      // Continues with reconciled ledger if Cupons read is unavailable
    }
  }

  let nextObs = existingObs;
  if (markFirstPurchasePromoCode && !nextObs.includes(PROMO_MARKER)) {
    nextObs = nextObs.trim()
      ? `${nextObs.trim()}\n${PROMO_MARKER} (${markFirstPurchasePromoCode})`
      : `${PROMO_MARKER} (${markFirstPurchasePromoCode})`;
  }
  nextObs = serializeLoyaltyToObservacoes(nextObs, reconciled);

  const prevComparable = serializeLoyaltyToObservacoes(existingObs, parsed);
  const changed =
    nextObs !== prevComparable ||
    Boolean(markFirstPurchasePromoCode && !existingObs.includes(PROMO_MARKER));

  if (changed && customerId) {
    if (strict) {
      await updateRecord('clientes', customerId, [
        { aliases: ['observacoes', 'obs'], value: nextObs },
      ]);
    } else {
      await updateRecord('clientes', customerId, [
        { aliases: ['observacoes', 'obs'], value: nextObs },
      ]).catch(() => {});
    }
  }

  let nocoCouponIdsByCode = new Map<string, string>();
  if (customerId) {
    if (strict) {
      const synced = await syncLoyaltyTablesInNocoDB({
        customerId,
        customerName,
        loyalty: reconciled,
        redeemedOrderId,
        redeemedCouponCode,
        strict: true,
      });
      nocoCouponIdsByCode = synced.nocoCouponIdsByCode;
    } else {
      try {
        const synced = await syncLoyaltyTablesInNocoDB({
          customerId,
          customerName,
          loyalty: reconciled,
          redeemedOrderId,
          redeemedCouponCode,
          strict: false,
        });
        nocoCouponIdsByCode = synced.nocoCouponIdsByCode;
      } catch {
        // Read endpoints preserve reconciled state if NocoDB rate limit occurs
      }
    }
  }

  return { loyalty: reconciled, updatedObs: nextObs, nocoCouponIdsByCode };
}

async function fetchCustomerAddresses(customerId: string) {
  const addrMeta = await getTableMeta('enderecos');
  const linked = await fetchFullLinkedRecords({
    sourceTable: 'clientes',
    sourceRecordId: customerId,
    targetTable: 'enderecos',
    linkAliasHints: ['enderecos', 'endereco'],
  });

  return linked
    .filter((row) =>
      parseBooleanCell(readField(row, addrMeta, ['ativo']), true)
    )
    .map((row) => mapAddressRow(row, addrMeta));
}

async function fetchCatalogFromNocoDB(): Promise<CatalogPayload> {
  if (catalogCache && Date.now() - catalogCache.fetchedAt < CATALOG_CACHE_TTL_MS) {
    return catalogCache.data;
  }
  if (catalogInFlight) {
    return catalogInFlight;
  }

  catalogInFlight = (async () => {
    const sizes: Record<BagSizeId, BagSizeSpec> = {
      P: { ...DEFAULT_BAG_SIZES.P },
      M: { ...DEFAULT_BAG_SIZES.M },
      G: { ...DEFAULT_BAG_SIZES.G },
    };
    const productIds: Partial<Record<BagSizeId, string>> = {};

    try {
      const { meta, list } = await listRecords('produtos', { limit: 100 });
      for (const row of list) {
        const ativo = parseBooleanCell(readField(row, meta, ['ativo']), true);
        if (!ativo) continue;

        const codigo = String(
          readField(row, meta, ['codigo', 'idexterno', 'tamanho', 'sku']) ?? ''
        )
          .trim()
          .toUpperCase();
        const nome = String(
          readField(row, meta, ['nome', 'produto', 'titulo']) ?? ''
        )
          .trim()
          .toUpperCase();
        const combined = `${codigo} ${nome}`;

        let sizeId: BagSizeId | null = null;
        if (
          codigo === 'P' ||
          codigo.endsWith('-P') ||
          codigo.endsWith('_P') ||
          combined.includes('PEQUENA') ||
          combined.includes('(P)')
        ) {
          sizeId = 'P';
        } else if (
          codigo === 'M' ||
          codigo.endsWith('-M') ||
          codigo.endsWith('_M') ||
          combined.includes('MEDIA') ||
          combined.includes('MÉDIA') ||
          combined.includes('(M)')
        ) {
          sizeId = 'M';
        } else if (
          codigo === 'G' ||
          codigo.endsWith('-G') ||
          codigo.endsWith('_G') ||
          combined.includes('GRANDE') ||
          combined.includes('(G)')
        ) {
          sizeId = 'G';
        }

        if (!sizeId) continue;

        productIds[sizeId] = getRecordPk(row, meta);
        const base = sizes[sizeId];
        const priceVal = parseNumberCell(
          readField(row, meta, [
            'precovendabase',
            'preco',
            'valor',
            'price',
            'valorunitario',
          ]),
          base.price
        );
        const widthVal = parseNumberCell(
          readField(row, meta, ['larguracm', 'largura', 'widthcm']),
          base.widthCm
        );
        const heightVal = parseNumberCell(
          readField(row, meta, ['alturacm', 'altura', 'heightcm']),
          base.heightCm
        );
        const depthVal = parseNumberCell(
          readField(row, meta, ['profundidadecm', 'profundidade', 'depthcm']),
          base.depthCm
        );
        const nameVal = sanitizeString(
          String(readField(row, meta, ['nome', 'produto', 'titulo']) ?? ''),
          80
        );
        const descVal = sanitizeString(
          String(readField(row, meta, ['descricao', 'capacidade']) ?? ''),
          220
        );

        sizes[sizeId] = {
          ...base,
          name: nameVal || base.name,
          price: priceVal > 0 ? Math.round(priceVal * 100) / 100 : base.price,
          widthCm: widthVal > 0 ? widthVal : base.widthCm,
          heightCm: heightVal > 0 ? heightVal : base.heightCm,
          depthCm: depthVal > 0 ? depthVal : base.depthCm,
          capacityDesc: descVal || base.capacityDesc,
        };
      }

      // Atualiza no NocoDB se a tabela Produtos ainda estiver com preços anteriores (40.88 / 50.00 / 60.00 / 59.00)
      const hasLegacyCatalogPrices =
        Math.abs(sizes.P.price - 40.88) < 0.01 ||
        Math.abs(sizes.G.price - 59.0) < 0.01 ||
        Math.abs(sizes.M.price - 60.0) < 0.01;
      if (hasLegacyCatalogPrices) {
        const legacyOptions: Record<BagSizeId, number[]> = {
          P: [40.88],
          M: [50.0, 60.0],
          G: [59.0],
        };
        for (const sizeId of ['P', 'M', 'G'] as BagSizeId[]) {
          const pk = productIds[sizeId];
          const targetPrice = DEFAULT_BAG_SIZES[sizeId].price;
          const isLegacy = legacyOptions[sizeId].some(
            (legacyPrice) => Math.abs(sizes[sizeId].price - legacyPrice) < 0.01
          );
          if (pk && isLegacy) {
            await updateRecord('produtos', pk, [
              {
                aliases: [
                  'precovendabase',
                  'preco',
                  'valor',
                  'price',
                  'valorunitario',
                ],
                value: targetPrice,
              },
            ]).catch(() => {});
            sizes[sizeId].price = targetPrice;
          }
        }
      }

      const data = { sizes, productIds };
      catalogCache = { fetchedAt: Date.now(), data };
      return data;
    } catch (err) {
      if (catalogCache) {
        return catalogCache.data;
      }
      if (getNocoConfigStatus().configured) {
        throw err;
      }
      return { sizes, productIds };
    } finally {
      catalogInFlight = null;
    }
  })();

  return catalogInFlight;
}

async function hasCustomerPriorOrders(customerId: string): Promise<boolean> {
  if (!customerId) return false;
  const linked = await listLinkedRecords({
    sourceTable: 'clientes',
    sourceRecordId: customerId,
    targetTable: 'pedidos',
    linkAliasHints: ['pedidosclientes', 'pedidos'],
    limit: 1,
  });
  return linked.length > 0;
}

interface StoredPersonalizationSummary {
  schemaVersion?: string;
  storage?: string;
  attachmentColumn?: string;
  fileName?: string;
  mimeType?: string;
  byteSize?: number;
  sha256?: string;
  orderCode?: string;
  projectId?: string;
  quantity?: number;
  unitPrice?: number;
  summary?: Record<string, unknown>;
  attachment?: NocoAttachmentItem | null;
  configuration?: Record<string, unknown>;
  previewDataUrl?: string;
}

interface StoredPersonalizationFile {
  schemaVersion?: string;
  source?: string;
  orderCode?: string;
  projectId?: string;
  createdAt?: string;
  quantity?: number;
  unitPrice?: number;
  configuration?: Record<string, unknown>;
  previewDataUrl?: string;
}

async function hydratePersonalizationRecord(
  pRow: Record<string, unknown>,
  persMeta: NocoTableMeta | null,
  fallbackCreatedAt: string,
  idx: number,
  orderPk: string
) {
  const persId = persMeta
    ? getRecordPk(pRow, persMeta)
    : `item-${orderPk}-${idx}`;
  const rawConfigCell = persMeta
    ? readField(pRow, persMeta, ['configuracao3d', 'configuracao'])
    : null;
  const attachmentCell = persMeta
    ? readField(pRow, persMeta, ['arquivo3d', 'arquivo_3d_'])
    : null;

  const parsedBlob = parseJsonSafe<StoredPersonalizationSummary | null>(
    rawConfigCell,
    null
  );

  // Download complete JSON file from NocoDB Attachment column ("arquivo 3d")
  let downloadedFile: StoredPersonalizationFile | null = null;
  const attachmentSource = attachmentCell ?? parsedBlob?.attachment ?? null;
  if (attachmentSource) {
    downloadedFile = await downloadAttachmentJson<StoredPersonalizationFile>(
      attachmentSource
    );
  }

  const rawSizeText = persMeta
    ? String(readField(pRow, persMeta, ['tamanhodabolsa', 'tamanho']) ?? 'M')
        .trim()
        .toUpperCase()
    : 'M';
  const size: BagSizeId = rawSizeText.startsWith('P')
    ? 'P'
    : rawSizeText.startsWith('G')
      ? 'G'
      : 'M';

  const bodyColor =
    (persMeta &&
      sanitizeString(
        String(readField(pRow, persMeta, ['cordabolsa']) ?? '#DBD6BE'),
        32
      )) ||
    '#DBD6BE';
  const handleColor =
    (persMeta &&
      sanitizeString(
        String(readField(pRow, persMeta, ['cordaalca']) ?? bodyColor),
        32
      )) ||
    bodyColor;

  const cfg =
    downloadedFile?.configuration ??
    parsedBlob?.configuration ?? {
      id:
        (persMeta &&
          sanitizeString(
            String(readField(pRow, persMeta, ['idprojeto3d']) ?? ''),
            64
          )) ||
        parsedBlob?.projectId ||
        `bag-${persId}`,
      size,
      bodyColor,
      handleColor,
      unifiedColor: bodyColor === handleColor,
      elements: [],
      drawingStrokes: [],
      drawingVisible: true,
      modelProvider: 'procedural-v1',
      updatedAt: fallbackCreatedAt,
    };

  const item = {
    id: persId,
    configuration: cfg,
    quantity: Math.max(
      1,
      Number(downloadedFile?.quantity ?? parsedBlob?.quantity ?? 1)
    ),
    unitPrice: Number(
      downloadedFile?.unitPrice ??
        parsedBlob?.unitPrice ??
        DEFAULT_BAG_SIZES[size].price
    ),
    previewDataUrl:
      downloadedFile?.previewDataUrl ?? parsedBlob?.previewDataUrl ?? '',
    createdAt: downloadedFile?.createdAt ?? fallbackCreatedAt,
  };

  return {
    item,
    fileName: parsedBlob?.fileName || `personalizacao-${persId}.json`,
    attachment: attachmentSource,
    summary: parsedBlob ?? null,
    fullFile: downloadedFile,
  };
}

function buildErpItemsFromHydrated(
  hydratedItems: Array<{
    item: {
      id: string;
      configuration: Record<string, unknown>;
      quantity: number;
      unitPrice: number;
      previewDataUrl: string;
    };
    fileName?: string;
    attachment?: unknown;
  }>
) {
  return hydratedItems.map(({ item, fileName, attachment }) => {
    const rawSize = String(item.configuration.size ?? 'M').toUpperCase();
    const size: BagSizeId =
      rawSize === 'P' || rawSize === 'G' ? rawSize : 'M';
    const spec = DEFAULT_BAG_SIZES[size];
    const elements = Array.isArray(item.configuration.elements)
      ? (item.configuration.elements as Array<Record<string, unknown>>)
      : [];

    const uploadedFiles: Array<{
      elementId: string;
      type: 'print' | 'botton';
      dataUrl: string;
    }> = [];

    for (const el of elements) {
      if (
        el?.type === 'print' &&
        el?.isCustomUpload &&
        typeof el?.imageUrl === 'string'
      ) {
        uploadedFiles.push({
          elementId: String(el.id ?? ''),
          type: 'print',
          dataUrl: el.imageUrl,
        });
      } else if (
        el?.type === 'botton' &&
        el?.isCustomPhoto &&
        typeof el?.imageUrl === 'string'
      ) {
        uploadedFiles.push({
          elementId: String(el.id ?? ''),
          type: 'botton',
          dataUrl: el.imageUrl,
        });
      }
    }

    return {
      itemId: item.id,
      personalizacaoId: item.id,
      sku: `IE-ECO-${size}`,
      size,
      dimensionsCm: {
        width: spec.widthCm,
        height: spec.heightCm,
        depth: spec.depthCm,
      },
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      itemSubtotal: Math.round(item.unitPrice * item.quantity * 100) / 100,
      previewImageDataUrl: item.previewDataUrl,
      uploadedFiles,
      configurationFileUrl: `/api/personalizacoes/${encodeURIComponent(item.id)}/configuracao-3d`,
      configurationDownloadUrl: `/api/personalizacoes/${encodeURIComponent(item.id)}/configuracao-3d?download=1`,
      configurationFileName: fileName,
      attachment: attachment ?? undefined,
      bag3DConfiguration: item.configuration,
    };
  });
}

function slimErpPayloadForPedidoRow(erpPayload: {
  items: Array<Record<string, unknown>>;
  [key: string]: unknown;
}) {
  return {
    ...erpPayload,
    items: erpPayload.items.map((it) => {
      const cfg = (it.bag3DConfiguration ?? {}) as Record<string, unknown>;
      const rawEls = Array.isArray(cfg.elements)
        ? (cfg.elements as Array<Record<string, unknown>>)
        : [];
      return {
        ...it,
        previewImageDataUrl: '',
        uploadedFiles: [],
        bag3DConfiguration: {
          ...cfg,
          elements: rawEls.map((el) => ({
            ...el,
            imageUrl:
              typeof el.imageUrl === 'string' && el.imageUrl.startsWith('data:')
                ? '[stored_in_personalizacao_arquivo_3d]'
                : el.imageUrl,
          })),
        },
      };
    }),
  };
}

async function hydrateOrderRow(
  row: Record<string, unknown>,
  pedidosMeta: NocoTableMeta,
  persMeta: NocoTableMeta | null,
  pagMeta: NocoTableMeta | null,
  customerId: string,
  customerEmail: string
) {
  const orderPk = getRecordPk(row, pedidosMeta);
  const code =
    sanitizeString(
      String(
        readField(row, pedidosMeta, [
          'numeropedido',
          'idpedidoexterno',
          'chaveidempotencia',
          'codigo',
        ]) ?? `IE-${orderPk}`
      ),
      40
    ) || `IE-${orderPk}`;

  const createdAt =
    sanitizeString(
      String(
        readField(row, pedidosMeta, ['datapedido', 'CreatedAt', 'created_at']) ??
          new Date().toISOString()
      ),
      60
    ) || new Date().toISOString();

  const eventosJson = parseJsonSafe<{
    currentStepIndex?: number;
    deliveryMode?: 'monte_alto_sp' | 'correios';
    customerSnapshot?: { name?: string; email?: string; phone?: string };
    shippingAddress?: Partial<Address>;
    pricing?: {
      subtotal?: number;
      originalSubtotal?: number;
      promotionalSubtotal?: number;
      discountAmount?: number;
      shippingFee?: number;
      originalShippingFee?: number;
      freeShippingApplied?: boolean;
      shippingLabel?: string;
      total?: number;
      firstPurchasePromoApplied?: boolean;
      firstPurchaseDiscountAmount?: number;
      christmasPromoApplied?: boolean;
      christmasDiscountRate?: number;
      christmasDiscountAmount?: number;
      christmasCampaignName?: string;
      loyaltyCouponApplied?: boolean;
      loyaltyCouponCode?: string;
      loyaltyDiscountAmount?: number;
    };
    payment?: {
      method?: PaymentMethod;
      label?: string;
      last4?: string;
      installments?: number;
      status?: 'Aprovado' | 'Aprovado (Demonstrativo)';
      paidAt?: string;
    };
    erpPayload?: Record<string, unknown>;
    deliveryConfirmation?: Partial<OrderDeliveryConfirmation>;
    review?: {
      rating: 1 | 2 | 3 | 4 | 5;
      comment?: string;
      submittedAt: string;
      orderId: string;
      orderCode: string;
    };
  } | null>(readField(row, pedidosMeta, ['eventosrastreio', 'observacoes']), null);

  const statusText = String(
    readField(row, pedidosMeta, ['status']) ?? ''
  ).trim();
  const paymentStatusNoco = String(
    readField(row, pedidosMeta, ['statuspagamento']) ?? ''
  ).trim();

  // Nunca marcar o pedido como entregue automaticamente sem confirmação explícita do cliente
  const isDeliveryConfirmed = Boolean(
    eventosJson?.deliveryConfirmation?.confirmed === true
  );
  const currentStepIndex = isDeliveryConfirmed ? 1 : 0;

  // Linked Personalizacoes (hydrating complete JSON attachments sequentially)
  const linkedPers = persMeta
    ? await fetchFullLinkedRecords({
        sourceTable: 'pedidos',
        sourceRecordId: orderPk,
        targetTable: 'personalizacoes',
        linkAliasHints: ['personalizacaos', 'personalizacoes', 'personalizacao'],
      })
    : [];

  const hydratedEntries = [];
  for (let idx = 0; idx < linkedPers.length; idx++) {
    const entry = await hydratePersonalizationRecord(
      linkedPers[idx],
      persMeta,
      createdAt,
      idx,
      orderPk
    );
    hydratedEntries.push(entry);
  }
  let finalHydratedEntries = hydratedEntries;
  if (finalHydratedEntries.length === 0) {
    const itensMeta = await getTableMeta('itensPedido').catch(() => null);
    if (itensMeta) {
      const linkedItens = await fetchFullLinkedRecords({
        sourceTable: 'pedidos',
        sourceRecordId: orderPk,
        targetTable: 'itensPedido',
        linkAliasHints: ['itens', 'itenspedido', 'itenspedidos'],
      });
      finalHydratedEntries = linkedItens.map((itRow, idx) => {
        const itemPk = getRecordPk(itRow, itensMeta) || `item-${orderPk}-${idx}`;
        const rawCfg = parseJsonSafe<Record<string, unknown> | null>(
          readField(itRow, itensMeta, ['configuracao3d']),
          null
        );
        const cfgObj =
          (rawCfg?.configuration as Record<string, unknown> | undefined) ??
          rawCfg ?? {
            id:
              sanitizeString(
                String(
                  readField(itRow, itensMeta, ['idconfiguracaoexterna']) ?? ''
                ),
                64
              ) || `bag-${itemPk}`,
            size: 'M',
            bodyColor: '#DBD6BE',
            handleColor: '#DBD6BE',
            unifiedColor: true,
            elements: [],
            drawingStrokes: [],
            drawingVisible: true,
            modelProvider: 'procedural-v1',
            updatedAt: createdAt,
          };
        return {
          item: {
            id: itemPk,
            configuration: cfgObj,
            quantity: Math.max(
              1,
              parseNumberCell(readField(itRow, itensMeta, ['quantidade']), 1)
            ),
            unitPrice: parseNumberCell(
              readField(itRow, itensMeta, ['valorunitario']),
              DEFAULT_BAG_SIZES.M.price
            ),
            previewDataUrl: '',
            createdAt,
          },
          fileName: `item-${itemPk}.json`,
          attachment: readField(itRow, itensMeta, ['modelo3dpersonalizado']) ?? null,
          summary: null,
          fullFile: null,
        };
      });
    }
  }
  const items = finalHydratedEntries.map((e) => e.item);

  // Linked Pagamento (lendo status real da tabela pagamentos)
  const linkedPays = pagMeta
    ? await fetchFullLinkedRecords({
        sourceTable: 'pedidos',
        sourceRecordId: orderPk,
        targetTable: 'pagamentos',
        linkAliasHints: ['pagamentos', 'pagamento'],
      })
    : [];
  const firstPay = linkedPays[0];
  const payObs =
    firstPay && pagMeta
      ? parseJsonSafe<{
          method?: PaymentMethod;
          label?: string;
          last4?: string;
          installments?: number;
          status?: 'Aprovado' | 'Aprovado (Demonstrativo)';
          paidAt?: string;
        } | null>(
          readField(firstPay, pagMeta, ['obsrvacoes', 'observacoes']),
          null
        )
      : null;

  const payTableStatusRaw =
    firstPay && pagMeta
      ? String(
          readField(firstPay, pagMeta, ['statusdopagamento']) ?? ''
        ).trim()
      : '';
  const payTableFormaRaw =
    firstPay && pagMeta
      ? String(
          readField(firstPay, pagMeta, ['formadepagamento']) ?? ''
        ).trim()
      : '';
  const payTableDateRaw =
    firstPay && pagMeta
      ? String(readField(firstPay, pagMeta, ['datadopagamento']) ?? '').trim()
      : '';

  const discountAmount = parseNumberCell(
    readField(row, pedidosMeta, ['descontogeral']),
    eventosJson?.pricing?.discountAmount ?? 0
  );
  const shippingFee = parseNumberCell(
    readField(row, pedidosMeta, ['fretecobrado']),
    eventosJson?.pricing?.shippingFee ?? 0
  );
  const subtotalFromItems =
    Math.round(
      items.reduce((acc, it) => acc + it.unitPrice * it.quantity, 0) * 100
    ) / 100;
  const subtotal =
    eventosJson?.pricing?.subtotal ??
    parseNumberCell(
      readField(row, pedidosMeta, ['subtotalitens']),
      subtotalFromItems
    );
  const total =
    eventosJson?.pricing?.total ??
    Math.max(0, Math.round((subtotal - discountAmount + shippingFee) * 100) / 100);

  const normalizedPayStatus =
    payTableStatusRaw.toLowerCase() === 'aprovado' || !payTableStatusRaw
      ? ('Aprovado' as const)
      : (payTableStatusRaw as 'Aprovado');

  const payment = {
    method:
      eventosJson?.payment?.method ??
      payObs?.method ??
      (payTableFormaRaw.toLowerCase().includes('pix')
        ? ('pix_demo' as const)
        : ('credit_card_demo' as const)),
    label:
      eventosJson?.payment?.label ??
      payObs?.label ??
      (payTableFormaRaw || 'Cartão de Crédito'),
    last4: eventosJson?.payment?.last4 ?? payObs?.last4,
    installments: eventosJson?.payment?.installments ?? payObs?.installments,
    status: normalizedPayStatus,
    paidAt: eventosJson?.payment?.paidAt ?? payObs?.paidAt ?? (payTableDateRaw || createdAt),
  };

  let shippingAddress: Address = {
    id: sanitizeString(String(eventosJson?.shippingAddress?.id ?? ''), 64) || `addr-${orderPk}`,
    label: sanitizeString(String(eventosJson?.shippingAddress?.label ?? ''), 60) || 'Endereço de entrega',
    cep: sanitizeString(String(eventosJson?.shippingAddress?.cep ?? ''), 20),
    street: sanitizeString(String(eventosJson?.shippingAddress?.street ?? ''), 180) || 'Endereço cadastrado',
    number: sanitizeString(String(eventosJson?.shippingAddress?.number ?? ''), 30),
    complement: sanitizeString(String(eventosJson?.shippingAddress?.complement ?? ''), 120),
    ...(eventosJson?.shippingAddress?.reference
      ? { reference: sanitizeString(String(eventosJson.shippingAddress.reference), 180) }
      : {}),
    neighborhood: sanitizeString(String(eventosJson?.shippingAddress?.neighborhood ?? ''), 120),
    city: sanitizeString(String(eventosJson?.shippingAddress?.city ?? ''), 120),
    state: normalizeBrazilianUf(eventosJson?.shippingAddress?.state ?? ''),
    isDefault: Boolean(eventosJson?.shippingAddress?.isDefault ?? true),
  };

  if (!shippingAddress.city || !shippingAddress.state) {
    const enderecosMeta = await getTableMeta('enderecos').catch(() => null);
    if (enderecosMeta) {
      const linkedAddrs = await fetchFullLinkedRecords({
        sourceTable: 'pedidos',
        sourceRecordId: orderPk,
        targetTable: 'enderecos',
        linkAliasHints: ['enderecoentrega', 'enderecos', 'endereco'],
      });
      if (linkedAddrs[0]) {
        const mappedAddr = mapAddressRow(linkedAddrs[0], enderecosMeta);
        shippingAddress = {
          ...mappedAddr,
          ...shippingAddress,
          city: shippingAddress.city || mappedAddr.city,
          state: shippingAddress.state || mappedAddr.state,
          cep: shippingAddress.cep || mappedAddr.cep,
          street:
            shippingAddress.street !== 'Endereço cadastrado'
              ? shippingAddress.street
              : mappedAddr.street,
          neighborhood: shippingAddress.neighborhood || mappedAddr.neighborhood,
          number: shippingAddress.number || mappedAddr.number,
        };
      }
    }
  }

  const customerSnapshot = {
    name: eventosJson?.customerSnapshot?.name || 'Cliente',
    email: eventosJson?.customerSnapshot?.email || customerEmail,
    phone: eventosJson?.customerSnapshot?.phone || '',
  };

  const reconstructedErpItems =
    finalHydratedEntries.length > 0
      ? buildErpItemsFromHydrated(finalHydratedEntries)
      : Array.isArray(eventosJson?.erpPayload?.items)
        ? (eventosJson.erpPayload.items as Array<Record<string, unknown>>)
        : [];

  const nocoTracking = mapTrackingToNocoStatus(
    isDeliveryConfirmed,
    shippingAddress
  );

  const normalizedConfirmation: OrderDeliveryConfirmation | undefined =
    isDeliveryConfirmed
      ? {
          confirmed: true,
          statusLabel: 'Pedido entregue',
          confirmedAt:
            sanitizeString(
              String(eventosJson?.deliveryConfirmation?.confirmedAt ?? ''),
              60
            ) || createdAt,
          previousStatus: getErpDefinitionByStep(0, shippingAddress).label,
          erpSyncStatus:
            eventosJson?.deliveryConfirmation?.erpSyncStatus === 'synced'
              ? 'synced'
              : 'pending_erp_connection',
          ...(eventosJson?.deliveryConfirmation?.erpSyncedAt
            ? {
                erpSyncedAt: sanitizeString(
                  String(eventosJson.deliveryConfirmation.erpSyncedAt),
                  60
                ),
              }
            : {}),
          ...(eventosJson?.deliveryConfirmation?.erpReferenceId
            ? {
                erpReferenceId: sanitizeString(
                  String(eventosJson.deliveryConfirmation.erpReferenceId),
                  80
                ),
              }
            : {}),
          erpPreparedPayload: buildErpDeliveryConfirmationPayload(
            {
              id: orderPk,
              code,
              customerId,
              customerSnapshot,
              shippingAddress,
            },
            sanitizeString(
              String(eventosJson?.deliveryConfirmation?.confirmedAt ?? ''),
              60
            ) || createdAt,
            eventosJson?.deliveryConfirmation?.erpSyncStatus === 'synced'
              ? 'synced'
              : 'pending_erp_connection'
          ),
        }
      : undefined;

  const hydratedFreeShippingApplied =
    typeof eventosJson?.pricing?.freeShippingApplied === 'boolean'
      ? eventosJson.pricing.freeShippingApplied
      : shippingFee === 0 && isMonteAltoFreeShippingAddress(shippingAddress);
  const hydratedOriginalShippingFee =
    typeof eventosJson?.pricing?.originalShippingFee === 'number'
      ? eventosJson.pricing.originalShippingFee
      : shippingFee;
  const hydratedShippingLabel =
    sanitizeString(String(eventosJson?.pricing?.shippingLabel ?? ''), 80) ||
    (hydratedFreeShippingApplied
      ? MONTE_ALTO_FREE_SHIPPING_LABEL
      : shippingFee > 0
        ? 'Frete (Correios)'
        : undefined);

  const erpPayload = {
    schemaVersion: '1.0',
    targetModule: 'Pedidos de Clientes',
    integrationStatus:
      normalizedConfirmation?.erpSyncStatus ?? 'pending_erp_connection',
    ...(eventosJson?.erpPayload ?? {}),
    orderReference: code,
    createdAt,
    customer: {
      id: customerId,
      ...customerSnapshot,
    },
    deliveryAddress: shippingAddress,
    items: reconstructedErpItems,
    financials: {
      productsSubtotal: subtotal,
      ...(typeof eventosJson?.pricing?.originalSubtotal === 'number'
        ? { originalSubtotal: eventosJson.pricing.originalSubtotal }
        : {}),
      ...(typeof eventosJson?.pricing?.promotionalSubtotal === 'number'
        ? { promotionalSubtotal: eventosJson.pricing.promotionalSubtotal }
        : {}),
      discountAmount,
      shippingFee,
      originalShippingFee: hydratedOriginalShippingFee,
      freeShippingApplied: hydratedFreeShippingApplied,
      ...(hydratedShippingLabel ? { shippingLabel: hydratedShippingLabel } : {}),
      finalTotal: total,
      firstPurchasePromoUsed:
        eventosJson?.pricing?.firstPurchasePromoApplied ??
        (!eventosJson?.pricing?.loyaltyCouponApplied && discountAmount > 0),
      ...(typeof eventosJson?.pricing?.firstPurchaseDiscountAmount === 'number'
        ? {
            firstPurchaseDiscountAmount:
              eventosJson.pricing.firstPurchaseDiscountAmount,
          }
        : {}),
      ...(eventosJson?.pricing?.christmasPromoApplied
        ? {
            christmasPromoApplied: true,
            christmasDiscountRate:
              eventosJson.pricing.christmasDiscountRate ??
              CHRISTMAS_2027_DISCOUNT_RATE,
            christmasDiscountAmount:
              eventosJson.pricing.christmasDiscountAmount ?? 0,
            christmasCampaignName:
              eventosJson.pricing.christmasCampaignName ??
              CHRISTMAS_2027_PROMO_NAME,
          }
        : {}),
      ...(eventosJson?.pricing?.loyaltyCouponCode
        ? {
            loyaltyCouponCode: eventosJson.pricing.loyaltyCouponCode,
            loyaltyDiscountAmount:
              eventosJson.pricing.loyaltyDiscountAmount ?? discountAmount,
          }
        : {}),
    },
    payment,
  };

  const baseHydratedOrder: Order = {
    id: orderPk,
    code,
    customerId,
    customerSnapshot,
    shippingAddress,
    items: items as unknown as Order['items'],
    pricing: {
      subtotal,
      ...(typeof eventosJson?.pricing?.originalSubtotal === 'number'
        ? { originalSubtotal: eventosJson.pricing.originalSubtotal }
        : {}),
      ...(typeof eventosJson?.pricing?.promotionalSubtotal === 'number'
        ? { promotionalSubtotal: eventosJson.pricing.promotionalSubtotal }
        : {}),
      discountAmount,
      shippingFee,
      originalShippingFee: hydratedOriginalShippingFee,
      freeShippingApplied: hydratedFreeShippingApplied,
      ...(hydratedShippingLabel ? { shippingLabel: hydratedShippingLabel } : {}),
      total,
      firstPurchasePromoApplied:
        eventosJson?.pricing?.firstPurchasePromoApplied ??
        (!eventosJson?.pricing?.loyaltyCouponApplied && discountAmount > 0),
      ...(typeof eventosJson?.pricing?.firstPurchaseDiscountAmount === 'number'
        ? {
            firstPurchaseDiscountAmount:
              eventosJson.pricing.firstPurchaseDiscountAmount,
          }
        : {}),
      ...(eventosJson?.pricing?.christmasPromoApplied
        ? {
            christmasPromoApplied: true,
            christmasDiscountRate:
              eventosJson.pricing.christmasDiscountRate ??
              CHRISTMAS_2027_DISCOUNT_RATE,
            christmasDiscountAmount:
              eventosJson.pricing.christmasDiscountAmount ?? 0,
            christmasCampaignName:
              eventosJson.pricing.christmasCampaignName ??
              CHRISTMAS_2027_PROMO_NAME,
          }
        : {}),
      ...(eventosJson?.pricing?.loyaltyCouponApplied
        ? {
            loyaltyCouponApplied: true,
            loyaltyCouponCode: eventosJson.pricing.loyaltyCouponCode,
            loyaltyDiscountAmount:
              eventosJson.pricing.loyaltyDiscountAmount ?? discountAmount,
          }
        : {}),
    },
    orderStatus: isDeliveryConfirmed
      ? 'Entregue'
      : nocoTracking.pedidoStatus,
    paymentStatusNoco: payTableStatusRaw || paymentStatusNoco || undefined,
    payment,
    deliveryMode: nocoTracking.deliveryMode,
    currentStepIndex,
    erpStatusCode: isDeliveryConfirmed
      ? 'ENTREGA_CONFIRMADA_CLIENTE'
      : nocoTracking.stepDef.code,
    erpStatusLabel: isDeliveryConfirmed
      ? 'Pedido entregue'
      : nocoTracking.stepDef.label,
    ...(normalizedConfirmation
      ? { deliveryConfirmation: normalizedConfirmation }
      : {}),
    ...(eventosJson?.review ? { review: eventosJson.review } : {}),
    timeline: buildErpTimelineFromStep(
      currentStepIndex,
      createdAt,
      normalizedConfirmation,
      'erp_wms_sync',
      undefined,
      shippingAddress
    ),
    isDemonstrativeTracking: true as const,
    erpPayload: erpPayload as unknown as Order['erpPayload'],
    createdAt,
  };

  return normalizeOrderForErpView(baseHydratedOrder);
}

async function fetchCustomerFullOrders(customerId: string, customerEmail: string) {
  const clientesMeta = await getTableMeta('clientes');
  const pedidosMeta = await getTableMeta('pedidos');
  const persMeta = await getTableMeta('personalizacoes').catch(() => null);
  const pagMeta = await getTableMeta('pagamentos').catch(() => null);

  // Prefer linked records via Clientes -> PedidosClientes; only scan direct list if no link column exists
  const linkedOrders = await fetchFullLinkedRecords({
    sourceTable: 'clientes',
    sourceRecordId: customerId,
    targetTable: 'pedidos',
    linkAliasHints: ['pedidosclientes', 'pedidos'],
  });

  let orderRows = linkedOrders;
  const hasOrderLinkCol = Boolean(
    findLinkColumn(clientesMeta, pedidosMeta.id, ['pedidosclientes', 'pedidos'])
  );
  if (orderRows.length === 0 && !hasOrderLinkCol) {
    const { list } = await listRecords('pedidos', { limit: 100 });
    orderRows = list.filter((row) => {
      const clienteCell = readField(row, pedidosMeta, ['cliente', 'clientes']);
      if (clienteCell && typeof clienteCell === 'object') {
        const obj = clienteCell as Record<string, unknown>;
        if (String(obj.Id ?? obj.id ?? '') === customerId) return true;
      }
      return false;
    });
  }

  const orders = [];
  for (const row of orderRows) {
    const mappedOrder = await hydrateOrderRow(
      row,
      pedidosMeta,
      persMeta,
      pagMeta,
      customerId,
      customerEmail
    );
    orders.push(mappedOrder);
  }

  orders.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  return orders;
}

// --- Health & Diagnostics ---
nocodbRouter.get('/health', (_req: Request, res: Response) => {
  const status = getNocoConfigStatus();
  res.json({
    ok: true,
    service: 'inside-ecobag-api',
    nocodbConfigured: status.configured,
    missingVars: status.missingVars,
  });
});

nocodbRouter.get(
  '/nocodb/status',
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const inspection = await inspectAllTables();
      res.status(inspection.configured ? 200 : 503).json(inspection);
    } catch (err) {
      next(err);
    }
  }
);

// --- Produtos ---
nocodbRouter.get(
  '/produtos',
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const configStatus = getNocoConfigStatus();
      const { sizes } = await fetchCatalogFromNocoDB();
      res.json({
        source: configStatus.configured ? 'nocodb' : 'fallback',
        sizes,
      });
    } catch (err) {
      next(err);
    }
  }
);

// --- Consulta Automática de CEP (API oficial ViaCEP) ---
nocodbRouter.get('/cep/:cep', async (req: Request, res: Response) => {
  const cepDigits = String(req.params.cep ?? '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(cepDigits)) {
    res.status(400).json({
      error: 'Informe um CEP válido com 8 dígitos.',
      code: 'INVALID_CEP',
    });
    return;
  }

  let viaCepExplicitNotFound = false;

  // 1. Consulta principal na API oficial ViaCEP
  try {
    const viaCepRes = await fetch(
      `https://viacep.com.br/ws/${cepDigits}/json/`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(7500),
      }
    );

    if (viaCepRes.ok) {
      const rawText = await viaCepRes.text();
      if (rawText) {
        const data = JSON.parse(rawText) as {
          cep?: string;
          logradouro?: string;
          complemento?: string;
          bairro?: string;
          localidade?: string;
          uf?: string;
          erro?: boolean | string;
        };

        if (
          data?.erro === true ||
          String(data?.erro ?? '')
            .trim()
            .toLowerCase() === 'true'
        ) {
          viaCepExplicitNotFound = true;
        } else if (data?.localidade && data?.uf) {
          res.json({
            cep: formatCepDisplay(cepDigits),
            street: sanitizeString(data.logradouro, 180),
            neighborhood: sanitizeString(data.bairro, 120),
            city: sanitizeString(data.localidade, 120),
            state: sanitizeString(data.uf, 2).toUpperCase(),
            source: 'viacep',
          });
          return;
        }
      }
    }
  } catch {
    // Segue para contingência quando ViaCEP estiver indisponível
  }

  // 2. Contingência OpenCEP (resgata também CEPs gerais municipais como 15910-000)
  let openCepExplicitNotFound = false;
  try {
    const openRes = await fetch(`https://opencep.com/v1/${cepDigits}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5500),
    });

    if (openRes.status === 404) {
      openCepExplicitNotFound = true;
    } else if (openRes.ok) {
      const rawText = await openRes.text();
      if (rawText) {
        const data = JSON.parse(rawText) as {
          logradouro?: string;
          bairro?: string;
          localidade?: string;
          uf?: string;
          error?: boolean;
        };
        if (data?.error) {
          openCepExplicitNotFound = true;
        } else if (data?.localidade && data?.uf) {
          res.json({
            cep: formatCepDisplay(cepDigits),
            street: sanitizeString(data.logradouro, 180),
            neighborhood: sanitizeString(data.bairro, 120),
            city: sanitizeString(data.localidade, 120),
            state: sanitizeString(data.uf, 2).toUpperCase(),
            source: 'opencep',
          });
          return;
        }
      }
    }
  } catch {
    // Segue para BrasilAPI
  }

  if (viaCepExplicitNotFound && openCepExplicitNotFound) {
    res.status(404).json({
      error:
        'CEP não encontrado. Verifique os dígitos informados ou preencha o endereço manualmente.',
      code: 'CEP_NOT_FOUND',
    });
    return;
  }

  // 3. Contingência BrasilAPI (somente se retornar 200 OK)
  try {
    const brRes = await fetch(
      `https://brasilapi.com.br/api/cep/v1/${cepDigits}`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5500),
      }
    );

    if (brRes.ok) {
      const rawText = await brRes.text();
      if (rawText) {
        const data = JSON.parse(rawText) as {
          street?: string;
          neighborhood?: string;
          city?: string;
          state?: string;
        };
        if (data?.city && data?.state) {
          res.json({
            cep: formatCepDisplay(cepDigits),
            street: sanitizeString(data.street, 180),
            neighborhood: sanitizeString(data.neighborhood, 120),
            city: sanitizeString(data.city, 120),
            state: sanitizeString(data.state, 2).toUpperCase(),
            source: 'brasilapi',
          });
          return;
        }
      }
    }
  } catch {
    // Falha de conexão na contingência
  }

  if (viaCepExplicitNotFound) {
    res.status(404).json({
      error:
        'CEP não encontrado. Verifique os dígitos informados ou preencha o endereço manualmente.',
      code: 'CEP_NOT_FOUND',
    });
    return;
  }

  res.status(503).json({
    error:
      'Não foi possível consultar o CEP no momento. Você pode preencher o endereço manualmente.',
    code: 'CEP_LOOKUP_UNAVAILABLE',
  });
});

// --- Clientes: Login / Lookup ---
nocodbRouter.post(
  '/clientes/login',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const email = sanitizeString(req.body?.email, 160).toLowerCase();
      if (!isValidEmail(email)) {
        res.status(400).json({ error: 'Informe um e-mail válido.' });
        return;
      }

      const cachedLogin = loginCache.get(email);
      if (
        cachedLogin &&
        Date.now() - cachedLogin.fetchedAt < LOGIN_CACHE_TTL_MS
      ) {
        res.json(cachedLogin.payload);
        return;
      }

      let pending = loginInFlight.get(email);
      if (!pending) {
        pending = (async () => {
          const { meta: custMeta, record: custRow } = await findRecordByAliases(
            'clientes',
            ['email', 'emailcliente', 'mail'],
            email,
            true
          );

          if (!custRow) {
            return null;
          }

          const customerId = getRecordPk(custRow, custMeta);
          const addresses = await fetchCustomerAddresses(customerId);
          const orders = await fetchCustomerFullOrders(customerId, email);
          const { loyalty } = await syncAndPersistCustomerLoyalty({
            customerRow: custRow,
            customerMeta: custMeta,
            orders,
          });

          const profile = mapCustomerRow(
            custRow,
            custMeta,
            addresses,
            orders.length > 0,
            loyalty
          );

          const payload: LoginResponsePayload = { customer: profile, orders };
          loginCache.set(email, { fetchedAt: Date.now(), payload });
          ordersCache.set(`${customerId}:${email}`, {
            fetchedAt: Date.now(),
            orders,
          });
          return payload;
        })().finally(() => {
          loginInFlight.delete(email);
        });
        loginInFlight.set(email, pending);
      }

      const payload = await pending;
      if (!payload) {
        res.status(404).json({
          error: 'Nenhuma conta encontrada com este e-mail no NocoDB.',
        });
        return;
      }

      res.json(payload);
    } catch (err) {
      next(err);
    }
  }
);

// --- Fidelidade Digital & Consulta ERP/WMS ---
nocodbRouter.get(
  '/fidelidade',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const customerId = sanitizeString(req.query.customerId, 64);
      const email = sanitizeString(req.query.email, 160).toLowerCase();
      if (!customerId && !email) {
        res.status(400).json({ error: 'Informe customerId ou email.' });
        return;
      }

      const found = email
        ? await findRecordByAliases(
            'clientes',
            ['email', 'emailcliente', 'mail'],
            email,
            true
          )
        : await getRecordByPk('clientes', customerId);

      if (!found.record) {
        res.status(404).json({ error: 'Cliente não encontrado.' });
        return;
      }

      const resolvedId = getRecordPk(found.record, found.meta);
      const resolvedEmail = sanitizeString(
        String(
          readField(found.record, found.meta, ['email', 'emailcliente', 'mail']) ??
            email
        ),
        160
      ).toLowerCase();

      const orders = await fetchCustomerFullOrders(resolvedId, resolvedEmail);
      const { loyalty } = await syncAndPersistCustomerLoyalty({
        customerRow: found.record,
        customerMeta: found.meta,
        orders,
      });

      res.json({
        loyalty,
        erpSync: buildErpLoyaltySyncInfo(loyalty),
      });
    } catch (err) {
      next(err);
    }
  }
);

nocodbRouter.get(
  '/erp/fidelidade',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const customerId = sanitizeString(req.query.customerId, 64);
      const email = sanitizeString(req.query.email, 160).toLowerCase();

      if (customerId || email) {
        const found = email
          ? await findRecordByAliases(
              'clientes',
              ['email', 'emailcliente', 'mail'],
              email,
              true
            )
          : await getRecordByPk('clientes', customerId);
        if (!found.record) {
          res.status(404).json({ error: 'Cliente não encontrado.' });
          return;
        }
        const cid = getRecordPk(found.record, found.meta);
        const cemail = sanitizeString(
          String(
            readField(found.record, found.meta, ['email', 'emailcliente', 'mail']) ??
              email
          ),
          160
        ).toLowerCase();
        const orders = await fetchCustomerFullOrders(cid, cemail);
        const { loyalty } = await syncAndPersistCustomerLoyalty({
          customerRow: found.record,
          customerMeta: found.meta,
          orders,
        });
        res.json({
          targetModule: 'Pedidos de Clientes / Fidelidade',
          customerId: cid,
          customerEmail: cemail,
          loyalty,
          erpLoyalty: buildErpLoyaltySyncInfo(loyalty),
        });
        return;
      }

      const { meta, list } = await listRecords('clientes', { limit: 100 });
      const records = list.map((row) => {
        const cid = getRecordPk(row, meta);
        const obs = String(readField(row, meta, ['observacoes', 'obs']) ?? '');
        const cemail = sanitizeString(
          String(readField(row, meta, ['email', 'emailcliente', 'mail']) ?? ''),
          160
        );
        const cname = sanitizeString(
          String(readField(row, meta, ['nome', 'nomecompleto', 'name']) ?? ''),
          140
        );
        const loyalty = parseLoyaltyLedgerFromObservacoes(obs, cid);
        return {
          ...buildErpLoyaltySyncInfo(loyalty),
          customerName: cname,
          customerEmail: cemail,
        };
      });

      res.json({
        targetModule: 'Pedidos de Clientes / Fidelidade',
        count: records.length,
        records,
      });
    } catch (err) {
      next(err);
    }
  }
);

// --- Clientes: Register / Upsert (Non-destructive) ---
nocodbRouter.post(
  '/clientes',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const name = sanitizeString(req.body?.name, 140);
      const email = sanitizeString(req.body?.email, 160).toLowerCase();
      const phone = sanitizeString(req.body?.phone, 40);

      if (!name || !isValidEmail(email) || !phone) {
        res.status(400).json({
          error: 'Nome, e-mail válido e telefone são obrigatórios.',
        });
        return;
      }

      const existing = await findRecordByAliases(
        'clientes',
        ['email', 'emailcliente', 'mail'],
        email,
        true
      );

      let savedMeta: NocoTableMeta;
      let savedRow: Record<string, unknown>;
      let addresses: ReturnType<typeof mapAddressRow>[] = [];
      let hasOrders = false;

      if (existing.record) {
        const pk = getRecordPk(existing.record, existing.meta);
        const existingName = sanitizeString(
          String(
            readField(existing.record, existing.meta, [
              'nome',
              'nomecompleto',
              'name',
            ]) ?? ''
          ),
          140
        );
        const existingPhone = sanitizeString(
          String(
            readField(existing.record, existing.meta, [
              'telefone',
              'whatsapp',
              'phone',
            ]) ?? ''
          ),
          40
        );

        if (existingName === name && existingPhone === phone) {
          savedMeta = existing.meta;
          savedRow = existing.record;
        } else {
          const updated = await updateRecord('clientes', pk, [
            { aliases: ['nome', 'nomecompleto', 'name'], value: name },
            { aliases: ['telefone', 'whatsapp', 'phone'], value: phone },
          ]);
          savedMeta = updated.meta;
          savedRow = { ...existing.record, ...updated.record };
        }

        addresses = await fetchCustomerAddresses(pk);
        const existingObs = String(
          readField(savedRow, savedMeta, ['observacoes', 'obs']) ?? ''
        );
        hasOrders = existingObs.includes(PROMO_MARKER)
          ? true
          : await hasCustomerPriorOrders(pk);
        invalidateCustomerCaches(email, pk);
      } else {
        const created = await createRecord('clientes', [
          { aliases: ['nome', 'nomecompleto', 'name'], value: name },
          { aliases: ['tipopessoa'], value: 'Fisica' },
          { aliases: ['email', 'emailcliente', 'mail'], value: email },
          { aliases: ['telefone', 'whatsapp', 'phone'], value: phone },
          { aliases: ['usuarioexterno'], value: email },
          { aliases: ['situacao'], value: 'Ativo' },
          { aliases: ['origem'], value: 'Site' },
        ]);
        savedMeta = created.meta;
        savedRow = created.record;
        invalidateCustomerCaches(email, getRecordPk(savedRow, savedMeta));
      }

      const profile = mapCustomerRow(savedRow, savedMeta, addresses, hasOrders);
      res.status(existing.record ? 200 : 201).json({ customer: profile });
    } catch (err) {
      next(err);
    }
  }
);

nocodbRouter.patch(
  '/clientes/:id',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = sanitizeString(req.params.id, 64);
      const name = sanitizeString(req.body?.name, 140);
      const phone = sanitizeString(req.body?.phone, 40);
      if (!id || !name || !phone) {
        res.status(400).json({ error: 'ID, nome e telefone são obrigatórios.' });
        return;
      }

      const { meta, record } = await updateRecord('clientes', id, [
        { aliases: ['nome', 'nomecompleto', 'name'], value: name },
        { aliases: ['telefone', 'whatsapp', 'phone'], value: phone },
      ]);

      const email = String(
        readField(record, meta, ['email', 'emailcliente', 'mail']) ?? ''
      );
      const addresses = await fetchCustomerAddresses(id);
      const hasOrders = await hasCustomerPriorOrders(id);
      invalidateCustomerCaches(email, id);

      res.json({
        customer: mapCustomerRow(record, meta, addresses, hasOrders),
      });
    } catch (err) {
      next(err);
    }
  }
);

// --- Endereços ---
nocodbRouter.post(
  '/enderecos',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const customerId = sanitizeString(req.body?.customerId, 64);
      const label = sanitizeString(req.body?.label, 60) || 'Endereço';
      const cepDigits = normalizeCep(String(req.body?.cep ?? ''));
      const street = sanitizeString(req.body?.street, 180);
      const number = sanitizeString(req.body?.number, 30);
      const complement = sanitizeString(req.body?.complement, 120);
      const reference = sanitizeString(req.body?.reference, 180);
      const neighborhood = sanitizeString(req.body?.neighborhood, 120);
      const city = sanitizeString(req.body?.city, 120);
      const state = normalizeBrazilianUf(req.body?.state);
      const isDefault = Boolean(req.body?.isDefault);

      if (
        !customerId ||
        cepDigits.length !== 8 ||
        !street ||
        !number ||
        !city ||
        !VALID_BRAZILIAN_UFS.has(state)
      ) {
        res.status(400).json({
          error:
            'Preencha todos os campos obrigatórios do endereço (CEP com 8 dígitos, rua, número, cidade e UF brasileira válida).',
        });
        return;
      }

      const { meta, record } = await createRecord('enderecos', [
        { aliases: ['identificacao', 'apelido', 'label'], value: label },
        { aliases: ['finalidade'], value: 'Entrega' },
        { aliases: ['cep'], value: formatCepDisplay(cepDigits) },
        { aliases: ['rua', 'logradouro'], value: street },
        { aliases: ['numero'], value: number },
        { aliases: ['complemento'], value: complement },
        { aliases: ['bairro'], value: neighborhood },
        { aliases: ['cidade'], value: city },
        { aliases: ['estado', 'uf'], value: state },
        { aliases: ['pais'], value: 'Brasil' },
        {
          aliases: ['referencia'],
          value: encodeAddressReferenceField(reference, isDefault),
        },
        { aliases: ['ativo'], value: true },
      ]);

      const addressPk = getRecordPk(record, meta);
      const linked = await linkRecordsWithRetry({
        sourceTable: 'enderecos',
        sourceRecordId: addressPk,
        targetTable: 'clientes',
        targetRecordId: customerId,
        linkAliasHints: ['cliente', 'clientes'],
      });
      if (!linked) {
        await deleteRecord('enderecos', addressPk).catch(() => {});
        throw new NocoApiError(
          'Não foi possível vincular o endereço ao cadastro do cliente no NocoDB.',
          502
        );
      }

      invalidateCustomerCaches(undefined, customerId);
      res.status(201).json({ address: mapAddressRow(record, meta) });
    } catch (err) {
      next(err);
    }
  }
);

nocodbRouter.delete(
  '/enderecos/:id',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = sanitizeString(req.params.id, 64);
      if (!id) {
        res.status(400).json({ error: 'ID do endereço inválido.' });
        return;
      }
      // Non-destructive soft deactivation when Ativo column exists; fallback delete if preferred
      try {
        await updateRecord('enderecos', id, [
          { aliases: ['ativo'], value: false },
        ]);
      } catch {
        await deleteRecord('enderecos', id);
      }
      invalidateCustomerCaches();
      res.json({ ok: true, id });
    } catch (err) {
      next(err);
    }
  }
);

// --- Pedidos ---
nocodbRouter.get(
  '/pedidos',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const customerId = sanitizeString(req.query.customerId, 64);
      const email = sanitizeString(req.query.email, 160).toLowerCase();
      if (!customerId && !email) {
        res.status(400).json({ error: 'Informe customerId ou email.' });
        return;
      }

      const cacheKey = `${customerId}:${email}`;
      const cached = ordersCache.get(cacheKey);
      if (cached && Date.now() - cached.fetchedAt < ORDERS_CACHE_TTL_MS) {
        res.json({ orders: cached.orders });
        return;
      }

      let pending = ordersInFlight.get(cacheKey);
      if (!pending) {
        pending = fetchCustomerFullOrders(customerId, email)
          .then((orders) => {
            ordersCache.set(cacheKey, { fetchedAt: Date.now(), orders });
            return orders;
          })
          .finally(() => {
            ordersInFlight.delete(cacheKey);
          });
        ordersInFlight.set(cacheKey, pending);
      }

      const orders = await pending;
      res.json({ orders });
    } catch (err) {
      next(err);
    }
  }
);

nocodbRouter.post(
  '/pedidos',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const customerInput = req.body?.customer ?? {};
      const addressInput = req.body?.shippingAddress ?? {};
      const itemsInput = (
        Array.isArray(req.body?.items) ? req.body.items : []
      ) as Array<Record<string, unknown>>;
      const paymentInput = req.body?.payment ?? {};
      const rawIdempotencyKey = sanitizeString(req.body?.idempotencyKey, 80);
      const requestedCouponCode = sanitizeString(
        req.body?.loyaltyCouponCode,
        64
      ).toUpperCase();

      const name = sanitizeString(customerInput.name, 140);
      const email = sanitizeString(customerInput.email, 160).toLowerCase();
      const phone = sanitizeString(customerInput.phone, 40);
      const phoneDigits = phone.replace(/\D/g, '');

      if (!name || !isValidEmail(email) || phoneDigits.length < 8) {
        res.status(400).json({
          error:
            'Informe nome completo, e-mail válido e telefone com DDD para concluir o pedido.',
        });
        return;
      }

      const cepDigits = normalizeCep(String(addressInput.cep ?? ''));
      const street = sanitizeString(addressInput.street, 180);
      const number = sanitizeString(addressInput.number, 30);
      const complement = sanitizeString(addressInput.complement, 120);
      const reference = sanitizeString(addressInput.reference, 180);
      const neighborhood = sanitizeString(addressInput.neighborhood, 120);
      const city = sanitizeString(addressInput.city, 120);
      const state = normalizeBrazilianUf(addressInput.state);

      if (
        cepDigits.length !== 8 ||
        !street ||
        !number ||
        !city ||
        !VALID_BRAZILIAN_UFS.has(state)
      ) {
        res.status(400).json({
          error:
            'Endereço incompleto ou inválido. Verifique CEP (8 dígitos), rua, número, cidade e UF válida.',
        });
        return;
      }

      if (itemsInput.length === 0 || itemsInput.length > 30) {
        res.status(400).json({
          error: 'O pedido precisa conter entre 1 e 30 ecobags.',
        });
        return;
      }

      const paymentMethodRaw = sanitizeString(paymentInput.method, 40);
      if (
        paymentMethodRaw !== 'credit_card_demo' &&
        paymentMethodRaw !== 'pix_demo' &&
        paymentMethodRaw !== 'boleto_demo'
      ) {
        res.status(400).json({
          error: 'Selecione um método de pagamento válido.',
        });
        return;
      }
      const paymentMethod: PaymentMethod = paymentMethodRaw;

      const last4Digits = sanitizeString(
        String(paymentInput.last4 ?? '').replace(/\D/g, ''),
        4
      );
      if (
        paymentMethod === 'credit_card_demo' &&
        last4Digits.length > 0 &&
        last4Digits.length < 4
      ) {
        res.status(400).json({
          error: 'Informe os 4 últimos dígitos do cartão ou deixe em branco.',
        });
        return;
      }
      const installments =
        paymentMethod === 'credit_card_demo'
          ? Math.max(
              1,
              Math.min(12, Math.round(Number(paymentInput.installments) || 1))
            )
          : undefined;

      // 0. Idempotency guard: avoid duplicate order creation on double-clicks/retries
      if (rawIdempotencyKey) {
        const dupLookup = await findRecordByAliases(
          'pedidos',
          ['chaveidempotencia'],
          rawIdempotencyKey,
          false
        ).catch(() => ({ meta: null, record: null }));
        if (dupLookup.record && dupLookup.meta) {
          const dupCustomerLookup = await findRecordByAliases(
            'clientes',
            ['email', 'emailcliente', 'mail'],
            email,
            true
          ).catch(() => ({ meta: null, record: null }));
          const dupOrderPk = getRecordPk(dupLookup.record, dupLookup.meta);
          if (dupCustomerLookup.record && dupCustomerLookup.meta) {
            const dupCid = getRecordPk(
              dupCustomerLookup.record,
              dupCustomerLookup.meta
            );
            const [dupAddrs, dupOrders, persMeta, pagMeta] = await Promise.all([
              fetchCustomerAddresses(dupCid),
              fetchCustomerFullOrders(dupCid, email),
              getTableMeta('personalizacoes').catch(() => null),
              getTableMeta('pagamentos').catch(() => null),
            ]);
            let matchedOrder =
              dupOrders.find((o) => o.id === dupOrderPk) ?? dupOrders[0];
            if (!matchedOrder) {
              matchedOrder = await hydrateOrderRow(
                dupLookup.record,
                dupLookup.meta,
                persMeta,
                pagMeta,
                dupCid,
                email
              );
            }
            const ordersForLoyalty = dupOrders.some(
              (o) => o.id === matchedOrder.id
            )
              ? dupOrders
              : [matchedOrder, ...dupOrders];
            const { loyalty } = await syncAndPersistCustomerLoyalty({
              customerRow: dupCustomerLookup.record,
              customerMeta: dupCustomerLookup.meta,
              orders: ordersForLoyalty,
            });
            const dupCust = mapCustomerRow(
              dupCustomerLookup.record,
              dupCustomerLookup.meta,
              dupAddrs,
              ordersForLoyalty.length > 0,
              loyalty
            );
            res.status(200).json({ order: matchedOrder, customer: dupCust });
            return;
          }
        }
      }

      // 1. Canonical prices & Product IDs from Produtos
      const { sizes: catalog, productIds } = await fetchCatalogFromNocoDB();

      const validatedItems = itemsInput.map((rawItem, idx) => {
        const cfg = (rawItem?.configuration ?? {}) as Record<string, unknown>;
        const rawSize = String(cfg.size ?? 'M').trim().toUpperCase();
        const size: BagSizeId =
          rawSize === 'P' || rawSize === 'G' ? rawSize : 'M';
        const quantity = Math.max(
          1,
          Math.min(99, Math.round(Number(rawItem?.quantity) || 1))
        );
        const unitPrice = catalog[size].price;
        return {
          id: sanitizeString(rawItem?.id, 64) || `item-${Date.now()}-${idx}`,
          configuration: {
            id: sanitizeString(cfg.id, 64) || `bag-${Date.now()}-${idx}`,
            size,
            bodyColor: sanitizeString(cfg.bodyColor, 32) || '#DBD6BE',
            handleColor: sanitizeString(cfg.handleColor, 32) || '#DBD6BE',
            unifiedColor: cfg.unifiedColor !== false,
            elements: Array.isArray(cfg.elements) ? cfg.elements : [],
            drawingStrokes: Array.isArray(cfg.drawingStrokes)
              ? cfg.drawingStrokes
              : [],
            drawingVisible: cfg.drawingVisible !== false,
            modelProvider:
              cfg.modelProvider === 'glb-official'
                ? ('glb-official' as const)
                : ('procedural-v1' as const),
            updatedAt: new Date().toISOString(),
          },
          quantity,
          unitPrice,
          previewDataUrl:
            typeof rawItem?.previewDataUrl === 'string' &&
            rawItem.previewDataUrl.startsWith('data:image/') &&
            rawItem.previewDataUrl.length <= 4_000_000
              ? rawItem.previewDataUrl
              : '',
          createdAt: new Date().toISOString(),
        };
      });

      const subtotal =
        Math.round(
          validatedItems.reduce(
            (sum: number, item) => sum + item.unitPrice * item.quantity,
            0
          ) * 100
        ) / 100;

      // 2. Find or create Customer in Clientes (non-destructive)
      const existingCustomer = await findRecordByAliases(
        'clientes',
        ['email', 'emailcliente', 'mail'],
        email,
        true
      );

      let customerMeta: NocoTableMeta;
      let customerRow: Record<string, unknown>;
      const isNewCustomer = !existingCustomer.record;

      if (existingCustomer.record) {
        const pk = getRecordPk(existingCustomer.record, existingCustomer.meta);
        const existingName = sanitizeString(
          String(
            readField(existingCustomer.record, existingCustomer.meta, [
              'nome',
              'nomecompleto',
              'name',
            ]) ?? ''
          ),
          140
        );
        const existingPhone = sanitizeString(
          String(
            readField(existingCustomer.record, existingCustomer.meta, [
              'telefone',
              'whatsapp',
              'phone',
            ]) ?? ''
          ),
          40
        );

        if (existingName === name && existingPhone === phone) {
          customerMeta = existingCustomer.meta;
          customerRow = existingCustomer.record;
        } else {
          const updated = await updateRecord('clientes', pk, [
            { aliases: ['nome', 'nomecompleto', 'name'], value: name },
            { aliases: ['telefone', 'whatsapp', 'phone'], value: phone },
          ]);
          customerMeta = updated.meta;
          customerRow = { ...existingCustomer.record, ...updated.record };
        }
      } else {
        const created = await createRecord('clientes', [
          { aliases: ['nome', 'nomecompleto', 'name'], value: name },
          { aliases: ['tipopessoa'], value: 'Fisica' },
          { aliases: ['email', 'emailcliente', 'mail'], value: email },
          { aliases: ['telefone', 'whatsapp', 'phone'], value: phone },
          { aliases: ['usuarioexterno'], value: email },
          { aliases: ['situacao'], value: 'Ativo' },
          { aliases: ['origem'], value: 'Site' },
        ]);
        customerMeta = created.meta;
        customerRow = created.record;
      }

      const customerId = getRecordPk(customerRow, customerMeta);
      const existingObs = String(
        readField(customerRow, customerMeta, ['observacoes', 'obs']) ?? ''
      );

      // Load historical orders & reconcile Loyalty Card BEFORE pricing/coupon validation
      const priorOrders = isNewCustomer
        ? []
        : await fetchCustomerFullOrders(customerId, email);
      const parsedPriorLoyalty = parseLoyaltyLedgerFromObservacoes(
        existingObs,
        customerId
      );
      const currentLoyalty = reconcileLoyaltyState({
        customerId,
        currentState: parsedPriorLoyalty,
        orders: toLoyaltyCandidatesFromHydrated(priorOrders),
      });

      const nowIso = new Date().toISOString();
      const christmasPromoApplied = isChristmas2027PromoActive(nowIso);
      const promotionalSubtotal = christmasPromoApplied
        ? Math.round(
            validatedItems.reduce(
              (sum: number, item) =>
                sum +
                getEcobagPromotionalPricing(item.unitPrice, nowIso)
                  .effectivePrice *
                  item.quantity,
              0
            ) * 100
          ) / 100
        : subtotal;
      const christmasDiscountAmount = christmasPromoApplied
        ? Math.max(
            0,
            Math.round((subtotal - promotionalSubtotal) * 100) / 100
          )
        : 0;

      // Validate Loyalty Coupon on server if supplied
      let loyaltyCouponApplied = false;
      let validatedCouponCode: string | undefined;
      let loyaltyDiscountAmount = 0;

      if (requestedCouponCode) {
        const couponCheck = validateLoyaltyCouponForCustomer(
          currentLoyalty,
          requestedCouponCode
        );
        if (!couponCheck.valid) {
          res.status(400).json({
            error: couponCheck.reason,
            code: 'INVALID_LOYALTY_COUPON',
          });
          return;
        }
        loyaltyCouponApplied = true;
        validatedCouponCode = couponCheck.coupon.code;
        loyaltyDiscountAmount =
          Math.round(
            promotionalSubtotal * couponCheck.coupon.discountRate * 100
          ) / 100;
      }

      // First-purchase 5% promotion (preserved intact when loyalty coupon is not used)
      let isEligibleFirstPurchase = false;
      if (!loyaltyCouponApplied) {
        if (isNewCustomer) {
          isEligibleFirstPurchase = true;
        } else if (
          !existingObs.includes(PROMO_MARKER) &&
          priorOrders.length === 0
        ) {
          isEligibleFirstPurchase = true;
        }
      }

      const firstPurchaseDiscountAmount = isEligibleFirstPurchase
        ? Math.round(promotionalSubtotal * 0.05 * 100) / 100
        : 0;
      const extraDiscountAmount = loyaltyCouponApplied
        ? loyaltyDiscountAmount
        : firstPurchaseDiscountAmount;
      const discountAmount =
        Math.round((christmasDiscountAmount + extraDiscountAmount) * 100) / 100;
      const shippingCalc = calculateShippingForAddress({
        address: { city, state, cep: formatCepDisplay(cepDigits) },
        items: validatedItems,
      });
      const shippingFee = shippingCalc.shippingFee;
      const originalShippingFee = shippingCalc.originalShippingFee;
      const freeShippingApplied = shippingCalc.freeShippingApplied;
      const shippingLabel = shippingCalc.shippingLabel;
      const total = Math.max(
        0,
        Math.round((subtotal - discountAmount + shippingFee) * 100) / 100
      );

      // 3. Reuse matching Address or create new Address in Enderecos
      const mappedAddresses = isNewCustomer
        ? []
        : await fetchCustomerAddresses(customerId);
      const formattedCep = formatCepDisplay(cepDigits);
      let savedAddress = mappedAddresses.find(
        (a) =>
          normalizeCep(a.cep) === cepDigits &&
          a.number.trim().toLowerCase() === number.toLowerCase()
      );

      if (savedAddress) {
        const needsAddressSync =
          savedAddress.street !== street ||
          (savedAddress.complement ?? '') !== complement ||
          (savedAddress.reference ?? '') !== reference ||
          savedAddress.neighborhood !== neighborhood ||
          savedAddress.city !== city ||
          savedAddress.state !== state;

        if (needsAddressSync) {
          const updatedAddr = await updateRecord('enderecos', savedAddress.id, [
            { aliases: ['rua', 'logradouro'], value: street },
            { aliases: ['complemento'], value: complement },
            { aliases: ['bairro'], value: neighborhood },
            { aliases: ['cidade'], value: city },
            { aliases: ['estado', 'uf'], value: state },
            {
              aliases: ['referencia'],
              value: encodeAddressReferenceField(
                reference,
                savedAddress.isDefault
              ),
            },
          ]).catch(() => null);

          savedAddress = updatedAddr
            ? mapAddressRow(updatedAddr.record, updatedAddr.meta)
            : {
                ...savedAddress,
                street,
                complement,
                ...(reference ? { reference } : {}),
                neighborhood,
                city,
                state,
              };
        }
      } else {
        const isFirstAddr = mappedAddresses.length === 0;
        const createdAddr = await createRecord('enderecos', [
          {
            aliases: ['identificacao', 'apelido', 'label'],
            value: 'Endereço principal',
          },
          { aliases: ['finalidade'], value: 'Entrega' },
          { aliases: ['cep'], value: formattedCep },
          { aliases: ['rua', 'logradouro'], value: street },
          { aliases: ['numero'], value: number },
          { aliases: ['complemento'], value: complement },
          { aliases: ['bairro'], value: neighborhood },
          { aliases: ['cidade'], value: city },
          { aliases: ['estado', 'uf'], value: state },
          { aliases: ['pais'], value: 'Brasil' },
          { aliases: ['destinatario'], value: name },
          { aliases: ['telefoneentrega'], value: phone },
          {
            aliases: ['referencia'],
            value: encodeAddressReferenceField(reference, isFirstAddr),
          },
          { aliases: ['ativo'], value: true },
        ]);
        savedAddress = mapAddressRow(createdAddr.record, createdAddr.meta);
        mappedAddresses.push(savedAddress);
        const addrLinked = await linkRecordsWithRetry({
          sourceTable: 'enderecos',
          sourceRecordId: savedAddress.id,
          targetTable: 'clientes',
          targetRecordId: customerId,
          linkAliasHints: ['cliente', 'clientes'],
        });
        if (!addrLinked) {
          throw new NocoApiError(
            'Não foi possível vincular o endereço de entrega ao cadastro do cliente.',
            502
          );
        }
      }

      // 4. Build Order & ERP payload
      const orderCode = `IE-${String(Math.floor(10000 + Math.random() * 89999))}`;
      const idempotencyStored = rawIdempotencyKey || orderCode;
      const paymentLabel =
        paymentMethod === 'credit_card_demo'
          ? `Cartão de Crédito${
              last4Digits ? ` •••• ${last4Digits}` : ''
            }`
          : paymentMethod === 'pix_demo'
            ? 'PIX Instantâneo'
            : 'Boleto Bancário';

      const paymentInfo = {
        method: paymentMethod,
        label: paymentLabel,
        last4:
          paymentMethod === 'credit_card_demo'
            ? last4Digits || '0000'
            : undefined,
        installments,
        status: 'Aprovado' as const,
        paidAt: nowIso,
      };

      const erpPayload: Record<string, unknown> & {
        items: Array<Record<string, unknown>>;
        financials: Record<string, unknown>;
      } = {
        schemaVersion: '1.0',
        targetModule: 'Pedidos de Clientes',
        integrationStatus: 'pending_erp_connection',
        orderReference: orderCode,
        createdAt: nowIso,
        customer: { id: customerId, name, email, phone },
        deliveryAddress: savedAddress,
        items: validatedItems.map((item) => {
          const spec = catalog[item.configuration.size];
          return {
            itemId: item.id,
            sku: `IE-ECO-${item.configuration.size}`,
            size: item.configuration.size,
            dimensionsCm: {
              width: spec.widthCm,
              height: spec.heightCm,
              depth: spec.depthCm,
            },
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            itemSubtotal: Math.round(item.unitPrice * item.quantity * 100) / 100,
            previewImageDataUrl: item.previewDataUrl,
            uploadedFiles: [],
            bag3DConfiguration: item.configuration,
          };
        }),
        financials: {
          productsSubtotal: subtotal,
          originalSubtotal: subtotal,
          promotionalSubtotal,
          discountAmount,
          shippingFee,
          originalShippingFee,
          freeShippingApplied,
          shippingLabel,
          finalTotal: total,
          firstPurchasePromoUsed: isEligibleFirstPurchase,
          firstPurchaseDiscountAmount,
          ...(christmasPromoApplied
            ? {
                christmasPromoApplied: true,
                christmasDiscountRate: CHRISTMAS_2027_DISCOUNT_RATE,
                christmasDiscountAmount,
                christmasCampaignName: CHRISTMAS_2027_PROMO_NAME,
              }
            : {}),
          ...(loyaltyCouponApplied
            ? {
                loyaltyCouponCode: validatedCouponCode,
                loyaltyDiscountAmount,
              }
            : {}),
        },
        payment: paymentInfo,
      };

      const briefingSummary = validatedItems
        .map((it, i) => {
          const els = it.configuration.elements as Array<{ type?: string }>;
          return `Item ${i + 1}: Ecobag ${it.configuration.size} (${it.quantity}x) · Corpo ${it.configuration.bodyColor} · Alça ${it.configuration.handleColor} · ${els.length} elemento(s)`;
        })
        .join('\n');

      const currentStepIndex = 0;
      const nocoTracking = mapTrackingToNocoStatus(false, savedAddress);
      const timeline = buildErpTimelineFromStep(
        currentStepIndex,
        nowIso,
        undefined,
        'erp_wms_sync',
        undefined,
        savedAddress
      );
      const nocoFormaPagamento =
        paymentMethod === 'pix_demo'
          ? 'PIX'
          : paymentMethod === 'boleto_demo'
            ? 'Boleto'
            : 'Cartao';

      // Track created record IDs for atomic rollback if any step fails
      let createdOrderId: string | null = null;
      const createdPersIds: string[] = [];
      let createdPayId: string | null = null;

      try {
        // 5. Insert Order in PedidosClientes
        const createdOrder = await createRecord('pedidos', [
          { aliases: ['numeropedido', 'codigo'], value: orderCode },
          { aliases: ['datapedido'], value: nowIso },
          {
            aliases: ['status'],
            value: nocoTracking.pedidoStatus,
          },
          { aliases: ['canal'], value: 'Site 3D' },
          { aliases: ['fretecobrado'], value: shippingFee },
          { aliases: ['descontogeral'], value: discountAmount },
          { aliases: ['formapagamento'], value: nocoFormaPagamento },
          { aliases: ['statuspagamento'], value: 'Pago' },
          {
            aliases: ['provedorpagamento'],
            value: 'Inside Ecobag',
          },
          { aliases: ['referenciapagamento'], value: `PAY-${orderCode}` },
          { aliases: ['briefingpersonalizacao'], value: briefingSummary },
          {
            aliases: ['idprojeto3d'],
            value: validatedItems[0]?.configuration.id,
          },
          { aliases: ['statusarte'], value: 'Aprovada' },
          {
            aliases: ['statusentrega'],
            value: nocoTracking.entregaStatus,
          },
          {
            aliases: ['servicocontratado'],
            value: nocoTracking.servicoContratado,
          },
          { aliases: ['dataexpedicao'], value: nowIso },
          {
            aliases: ['eventosrastreio'],
            value: {
              currentStepIndex,
              deliveryMode: nocoTracking.deliveryMode,
              erpStatusCode: nocoTracking.stepDef.code,
              erpStatusLabel: nocoTracking.stepDef.label,
              timeline,
              customerSnapshot: { name, email, phone },
              shippingAddress: savedAddress,
              pricing: {
                subtotal,
                originalSubtotal: subtotal,
                promotionalSubtotal,
                discountAmount,
                shippingFee,
                originalShippingFee,
                freeShippingApplied,
                shippingLabel,
                total,
                firstPurchasePromoApplied: isEligibleFirstPurchase,
                firstPurchaseDiscountAmount,
                ...(christmasPromoApplied
                  ? {
                      christmasPromoApplied: true,
                      christmasDiscountRate: CHRISTMAS_2027_DISCOUNT_RATE,
                      christmasDiscountAmount,
                      christmasCampaignName: CHRISTMAS_2027_PROMO_NAME,
                    }
                  : {}),
                ...(loyaltyCouponApplied
                  ? {
                      loyaltyCouponApplied: true,
                      loyaltyCouponCode: validatedCouponCode,
                      loyaltyDiscountAmount,
                    }
                  : {}),
              },
              payment: paymentInfo,
              erpPayload: slimErpPayloadForPedidoRow(erpPayload),
            },
          },
          { aliases: ['idpedidoexterno'], value: orderCode },
          { aliases: ['chaveidempotencia'], value: idempotencyStored },
          {
            aliases: ['observacoes'],
            value: `Pedido ${orderCode} (${name} · ${email}) · Total ${total.toFixed(2)}${
              freeShippingApplied ? ` · ${MONTE_ALTO_FREE_SHIPPING_LABEL}` : ` · Frete ${shippingFee.toFixed(2)}`
            }${
              christmasPromoApplied ? ' · Promoção Natal 2027 (-15%)' : ''
            }${validatedCouponCode ? ` · Cupom ${validatedCouponCode}` : ''}`,
          },
        ]);

        createdOrderId = getRecordPk(createdOrder.record, createdOrder.meta);
        if (!createdOrderId) {
          throw new NocoApiError(
            'Não foi possível confirmar o registro do pedido no NocoDB.',
            502
          );
        }

        const [linkedClientOk, linkedAddrOk] = await Promise.all([
          linkRecordsWithRetry({
            sourceTable: 'pedidos',
            sourceRecordId: createdOrderId,
            targetTable: 'clientes',
            targetRecordId: customerId,
            linkAliasHints: ['cliente', 'clientes'],
          }),
          linkRecordsWithRetry({
            sourceTable: 'pedidos',
            sourceRecordId: createdOrderId,
            targetTable: 'enderecos',
            targetRecordId: savedAddress.id,
            linkAliasHints: ['enderecoentrega', 'enderecos', 'endereco'],
          }),
        ]);

        if (!linkedClientOk || !linkedAddrOk) {
          throw new NocoApiError(
            'Falha ao vincular o pedido ao cliente ou endereço de entrega no NocoDB.',
            502
          );
        }

        // Sincroniza registro inicial de entrega na tabela entregas (não bloqueante)
        await syncOrderDeliveryToEntregasTable({
          orderId: createdOrderId,
          orderCode,
          addressId: savedAddress.id,
          addressSummary: savedAddress,
          isConfirmed: false,
          eventTimestampIso: nowIso,
        });

        // 6. Upload complete 3D configuration JSON to NocoDB Storage & create Personalizacao rows
        const persistedItems: Array<{
          item: (typeof validatedItems)[number];
          fileName: string;
          attachment: NocoAttachmentItem | null;
          persId: string;
        }> = [];
        for (let itemIndex = 0; itemIndex < validatedItems.length; itemIndex++) {
          const item = validatedItems[itemIndex];
          const els = item.configuration.elements as Array<{
            id?: string;
            type?: string;
            text?: string;
            name?: string;
            side?: string;
            imageUrl?: string;
            isCustomUpload?: boolean;
            isCustomPhoto?: boolean;
          }>;
          const textsList = els
            .filter((e) => e.type === 'text')
            .map((e) => `${e.side ?? 'front'}: "${e.text ?? ''}"`);
          const bottonsList = els
            .filter((e) => e.type === 'botton')
            .map((e) => `${e.side ?? 'front'}: ${e.name ?? 'Botton'}`);
          const printsList = els
            .filter((e) => e.type === 'print')
            .map((e) => `${e.side ?? 'front'}: ${e.name ?? 'Estampa'}`);

          const sizeLabel =
            item.configuration.size === 'P'
              ? 'Pequena'
              : item.configuration.size === 'G'
                ? 'Grande'
                : 'Media';

          const fullFilePayload: StoredPersonalizationFile = {
            schemaVersion: '2.0',
            source: 'Inside Ecobag 3D Studio',
            orderCode,
            projectId: item.configuration.id,
            createdAt: nowIso,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            configuration: item.configuration,
            previewDataUrl: item.previewDataUrl,
          };
          const fullJsonString = JSON.stringify(fullFilePayload);
          const byteSize = Buffer.byteLength(fullJsonString, 'utf8');
          const sha256 = crypto
            .createHash('sha256')
            .update(fullJsonString, 'utf8')
            .digest('hex');
          const safeProjectSlug =
            item.configuration.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) ||
            `item-${itemIndex + 1}`;
          const fileName = `personalizacao-${orderCode}-${itemIndex + 1}-${safeProjectSlug}.json`;

          const uploadedAttachments = await uploadJsonAttachment(
            fileName,
            fullJsonString
          );

          const summaryReferencePayload: StoredPersonalizationSummary = {
            schemaVersion: '2.0',
            storage: 'nocodb_attachment',
            attachmentColumn: 'arquivo 3d',
            fileName,
            mimeType: 'application/json',
            byteSize,
            sha256,
            orderCode,
            projectId: item.configuration.id,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            summary: {
              size: item.configuration.size,
              bodyColor: item.configuration.bodyColor,
              handleColor: item.configuration.handleColor,
              unifiedColor: item.configuration.unifiedColor,
              elementsCount: els.length,
              elementsSummary: els.slice(0, 60).map((e) => ({
                id: typeof e.id === 'string' ? e.id : undefined,
                type: e.type,
                side: e.side,
                name: typeof e.name === 'string' ? e.name.slice(0, 80) : undefined,
                text: typeof e.text === 'string' ? e.text.slice(0, 120) : undefined,
                hasImageData: Boolean(
                  typeof e.imageUrl === 'string' && e.imageUrl.startsWith('data:')
                ),
              })),
              drawingStrokesCount: item.configuration.drawingStrokes.length,
              drawingVisible: item.configuration.drawingVisible,
              hasPreviewImage: Boolean(item.previewDataUrl),
            },
            attachment: uploadedAttachments[0] ?? null,
          };

          const createdPers = await createRecord('personalizacoes', [
            {
              aliases: ['title'],
              value: `${orderCode} · Ecobag ${item.configuration.size} (${item.quantity}x)`,
            },
            { aliases: ['tamanhodabolsa'], value: sizeLabel },
            { aliases: ['cordabolsa'], value: item.configuration.bodyColor },
            { aliases: ['cordaalca'], value: item.configuration.handleColor },
            { aliases: ['idprojeto3d'], value: item.configuration.id },
            {
              aliases: ['arquivo3d', 'arquivo_3d_'],
              value: uploadedAttachments,
            },
            {
              aliases: ['textopersonalizado'],
              value:
                textsList.length > 0
                  ? textsList.join(' | ').slice(0, 50_000)
                  : 'Sem texto',
            },
            {
              aliases: ['bottons'],
              value:
                bottonsList.length > 0
                  ? bottonsList.join(' | ').slice(0, 50_000)
                  : 'Sem bottons',
            },
            {
              aliases: ['elementosadicionais'],
              value: `Qtd: ${item.quantity} · Valor un.: ${item.unitPrice.toFixed(2)} · Estampas: ${
                printsList.length > 0 ? printsList.join(', ') : 'Nenhuma'
              } · Traços livres: ${item.configuration.drawingStrokes.length} · Arquivo 3D: ${fileName} (${byteSize} bytes)`.slice(
                0,
                50_000
              ),
            },
            {
              aliases: ['configuracao3d'],
              value: JSON.stringify(summaryReferencePayload),
            },
            { aliases: ['datadacriacao'], value: nowIso.slice(0, 10) },
            { aliases: ['status'], value: 'Aprovada' },
            {
              aliases: ['novasatualizacoes'],
              value: `Personalização vinculada ao pedido ${orderCode}. Configuração 3D completa salva no anexo "${fileName}" (${byteSize} bytes).`,
            },
          ]);

          const persId = getRecordPk(createdPers.record, createdPers.meta);
          if (persId) createdPersIds.push(persId);

          const persLinked = await linkRecordsWithRetry({
            sourceTable: 'personalizacoes',
            sourceRecordId: persId,
            targetTable: 'pedidos',
            targetRecordId: createdOrderId,
            linkAliasHints: ['pedidosdosclientes', 'pedidos', 'pedido'],
          });
          if (!persLinked) {
            throw new NocoApiError(
              'Falha ao vincular a personalização 3D ao pedido.',
              502
            );
          }

          const matchedProductId = productIds[item.configuration.size];
          if (matchedProductId) {
            await tryLinkRecords({
              sourceTable: 'personalizacoes',
              sourceRecordId: persId,
              targetTable: 'produtos',
              targetRecordId: matchedProductId,
              linkAliasHints: ['produto', 'produtos'],
            });
          }

          persistedItems.push({
            item,
            fileName,
            attachment: uploadedAttachments[0] ?? null,
            persId,
          });
        }

        // Enrich returned erpPayload items with their NocoDB personalizacao ID & retrieval endpoint
        erpPayload.items = erpPayload.items.map((erpIt, idx) => {
          const persisted = persistedItems[idx];
          if (!persisted) return erpIt;
          return {
            ...erpIt,
            personalizacaoId: persisted.persId,
            configurationFileUrl: `/api/personalizacoes/${encodeURIComponent(persisted.persId)}/configuracao-3d`,
            configurationDownloadUrl: `/api/personalizacoes/${encodeURIComponent(persisted.persId)}/configuracao-3d?download=1`,
            configurationFileName: persisted.fileName,
            attachment: persisted.attachment ?? undefined,
          };
        });

        // 7. Insert Payment into pagamentos (never stores full card data)
        const pagFormaSelect =
          paymentMethod === 'pix_demo'
            ? 'Pix'
            : paymentMethod === 'credit_card_demo'
              ? 'Cartao de credito'
              : undefined;

        const createdPay = await createRecord('pagamentos', [
          { aliases: ['title'], value: `${orderCode} · ${paymentLabel}` },
          { aliases: ['currency', 'valor', 'amount'], value: total },
          { aliases: ['formadepagamento'], value: pagFormaSelect },
          { aliases: ['statusdopagamento'], value: 'aprovado' },
          {
            aliases: ['provedordopagamento'],
            value: 'Inside Ecobag',
          },
          { aliases: ['referenciadopagamento'], value: `PAY-${orderCode}` },
          { aliases: ['datadopagamento'], value: nowIso.slice(0, 10) },
          {
            aliases: ['obsrvacoes', 'observacoes'],
            value: JSON.stringify({
              method: paymentMethod,
              label: paymentLabel,
              last4: paymentInfo.last4,
              installments: paymentInfo.installments,
              status: paymentInfo.status,
              paidAt: nowIso,
              loyaltyCouponCode: validatedCouponCode,
              discountAmount,
              shippingFee,
              freeShippingApplied,
              shippingLabel,
              ...(christmasPromoApplied
                ? {
                    christmasPromoApplied: true,
                    christmasDiscountAmount,
                    christmasCampaignName: CHRISTMAS_2027_PROMO_NAME,
                  }
                : {}),
            }),
          },
        ]);

        createdPayId = getRecordPk(createdPay.record, createdPay.meta);
        if (createdPayId) {
          const [payPedidoOk, payClienteOk] = await Promise.all([
            linkRecordsWithRetry({
              sourceTable: 'pagamentos',
              sourceRecordId: createdPayId,
              targetTable: 'pedidos',
              targetRecordId: createdOrderId,
              linkAliasHints: ['pedido', 'pedidos'],
            }),
            linkRecordsWithRetry({
              sourceTable: 'pagamentos',
              sourceRecordId: createdPayId,
              targetTable: 'clientes',
              targetRecordId: customerId,
              linkAliasHints: ['clientes', 'cliente'],
            }),
          ]);
          if (!payPedidoOk || !payClienteOk) {
            throw new NocoApiError(
              'Falha ao vincular o pagamento ao pedido no NocoDB.',
              502
            );
          }
        }

        // 8. Automatic Digital Loyalty Card progression & ERP/WMS sync
        const updatedLoyalty = reconcileLoyaltyState({
          customerId,
          currentState: currentLoyalty,
          orders: [
            ...toLoyaltyCandidatesFromHydrated(priorOrders),
            {
              id: createdOrderId,
              code: orderCode,
              createdAt: nowIso,
              orderStatus: nocoTracking.pedidoStatus,
              paymentStatus: 'Pago',
              pricingTotal: total,
              itemsCount: validatedItems.length,
              loyaltyCouponCode: validatedCouponCode,
            },
          ],
          nowIso,
        });

        const erpLoyalty = buildErpLoyaltySyncInfo(
          updatedLoyalty,
          validatedCouponCode,
          loyaltyCouponApplied ? loyaltyDiscountAmount : undefined
        );
        erpPayload.loyalty = erpLoyalty;

        // Sync updated loyalty info onto PedidosClientes & Clientes
        await updateRecord('pedidos', createdOrderId, [
          {
            aliases: ['eventosrastreio'],
            value: {
              currentStepIndex,
              deliveryMode: nocoTracking.deliveryMode,
              erpStatusCode: nocoTracking.stepDef.code,
              erpStatusLabel: nocoTracking.stepDef.label,
              timeline,
              customerSnapshot: { name, email, phone },
              shippingAddress: savedAddress,
              pricing: {
                subtotal,
                originalSubtotal: subtotal,
                promotionalSubtotal,
                discountAmount,
                shippingFee,
                originalShippingFee,
                freeShippingApplied,
                shippingLabel,
                total,
                firstPurchasePromoApplied: isEligibleFirstPurchase,
                firstPurchaseDiscountAmount,
                ...(christmasPromoApplied
                  ? {
                      christmasPromoApplied: true,
                      christmasDiscountRate: CHRISTMAS_2027_DISCOUNT_RATE,
                      christmasDiscountAmount,
                      christmasCampaignName: CHRISTMAS_2027_PROMO_NAME,
                    }
                  : {}),
                ...(loyaltyCouponApplied
                  ? {
                      loyaltyCouponApplied: true,
                      loyaltyCouponCode: validatedCouponCode,
                      loyaltyDiscountAmount,
                    }
                  : {}),
              },
              payment: paymentInfo,
              erpPayload: slimErpPayloadForPedidoRow(erpPayload),
            },
          },
          {
            aliases: ['observacoes'],
            value: `Pedido ${orderCode} (${name} · ${email}) · Total ${total.toFixed(2)}${
              freeShippingApplied ? ` · ${MONTE_ALTO_FREE_SHIPPING_LABEL}` : ` · Frete ${shippingFee.toFixed(2)}`
            }${
              christmasPromoApplied ? ' · Promoção Natal 2027 (-15%)' : ''
            } · Fidelidade ${updatedLoyalty.activeCard.cardId} (${updatedLoyalty.activeCard.stamps.length}/3 selos)${
              validatedCouponCode ? ` · Cupom usado: ${validatedCouponCode}` : ''
            }${
              updatedLoyalty.availableCoupon
                ? ` · Cupom liberado: ${updatedLoyalty.availableCoupon.code}`
                : ''
            }`,
          },
        ]).catch(() => {
          // Non-fatal: customer ledger in Clientes preserves full source of truth
        });

        let nextObs = existingObs;
        if (!nextObs.includes(PROMO_MARKER)) {
          nextObs = nextObs.trim()
            ? `${nextObs.trim()}\n${PROMO_MARKER} (${orderCode})`
            : `${PROMO_MARKER} (${orderCode})`;
        }
        nextObs = serializeLoyaltyToObservacoes(nextObs, updatedLoyalty);
        await updateRecord('clientes', customerId, [
          { aliases: ['observacoes', 'obs'], value: nextObs },
        ]);

        invalidateCustomerCaches(email, customerId);

        const updatedCustomer = mapCustomerRow(
          customerRow,
          customerMeta,
          mappedAddresses,
          true,
          updatedLoyalty
        );
        updatedCustomer.hasUsedFirstPurchasePromo = true;

        const orderResponse = normalizeOrderForErpView({
          id: createdOrderId,
          code: orderCode,
          customerId,
          customerSnapshot: { name, email, phone },
          shippingAddress: savedAddress,
          items: validatedItems,
          pricing: {
            subtotal,
            originalSubtotal: subtotal,
            promotionalSubtotal,
            discountAmount,
            shippingFee,
            originalShippingFee,
            freeShippingApplied,
            shippingLabel,
            total,
            firstPurchasePromoApplied: isEligibleFirstPurchase,
            firstPurchaseDiscountAmount,
            ...(christmasPromoApplied
              ? {
                  christmasPromoApplied: true,
                  christmasDiscountRate: CHRISTMAS_2027_DISCOUNT_RATE,
                  christmasDiscountAmount,
                  christmasCampaignName: CHRISTMAS_2027_PROMO_NAME,
                }
              : {}),
            ...(loyaltyCouponApplied
              ? {
                  loyaltyCouponApplied: true,
                  loyaltyCouponCode: validatedCouponCode,
                  loyaltyDiscountAmount,
                }
              : {}),
          },
          orderStatus: nocoTracking.pedidoStatus,
          payment: paymentInfo,
          deliveryMode: nocoTracking.deliveryMode,
          currentStepIndex,
          erpStatusCode: nocoTracking.stepDef.code,
          erpStatusLabel: nocoTracking.stepDef.label,
          timeline,
          isDemonstrativeTracking: true as const,
          erpPayload: erpPayload as unknown as Order['erpPayload'],
          createdAt: nowIso,
        });

        res.status(201).json({
          order: orderResponse,
          customer: updatedCustomer,
        });
      } catch (persistErr) {
        // Atomic rollback of any partial records created during this failed request
        if (createdPayId) {
          await deleteRecord('pagamentos', createdPayId).catch(() => {});
        }
        for (const pId of createdPersIds) {
          await deleteRecord('personalizacoes', pId).catch(() => {});
        }
        if (createdOrderId) {
          await deleteRecord('pedidos', createdOrderId).catch(() => {});
        }
        throw persistErr;
      }
    } catch (err) {
      next(err);
    }
  }
);

async function verifyOrderOwnership(
  orderId: string,
  existingEvents: Record<string, unknown>,
  customerId?: string,
  customerEmail?: string
): Promise<{ status: 200 | 401 | 403; allowed: boolean }> {
  const cleanCustomerId = sanitizeString(customerId, 64);
  const cleanEmail = sanitizeString(customerEmail, 160).toLowerCase();
  if (!cleanCustomerId && !cleanEmail) {
    return { status: 401, allowed: false };
  }

  const linkedClients = await listLinkedRecords({
    sourceTable: 'pedidos',
    sourceRecordId: orderId,
    targetTable: 'clientes',
    linkAliasHints: ['cliente', 'clientes'],
    limit: 1,
  });
  const clientRow = linkedClients[0];
  if (clientRow) {
    const clientesMeta = await getTableMeta('clientes');
    const linkedPk = getRecordPk(clientRow, clientesMeta);
    const linkedEmail = sanitizeString(
      String(
        readField(clientRow, clientesMeta, ['email', 'emailcliente', 'mail']) ?? ''
      ),
      160
    ).toLowerCase();

    if (cleanCustomerId && linkedPk && cleanCustomerId === linkedPk) {
      return { status: 200, allowed: true };
    }
    if (cleanEmail && linkedEmail && cleanEmail === linkedEmail) {
      return { status: 200, allowed: true };
    }
    return { status: 403, allowed: false };
  }

  const snapEmail = sanitizeString(
    String(
      (existingEvents.customerSnapshot as { email?: string } | undefined)?.email ?? ''
    ),
    160
  ).toLowerCase();
  if (snapEmail && cleanEmail && snapEmail === cleanEmail) {
    return { status: 200, allowed: true };
  }
  return { status: 403, allowed: false };
}

async function resolveOrderAddress(
  orderId: string,
  existingEvents: Record<string, unknown>
): Promise<Address> {
  const rawAddr = (existingEvents.shippingAddress ?? {}) as Partial<Address>;
  let addr: Address = {
    id: sanitizeString(String(rawAddr.id ?? ''), 64) || `addr-${orderId}`,
    label: sanitizeString(String(rawAddr.label ?? ''), 60) || 'Endereço de entrega',
    cep: sanitizeString(String(rawAddr.cep ?? ''), 20),
    street: sanitizeString(String(rawAddr.street ?? ''), 180) || 'Endereço cadastrado',
    number: sanitizeString(String(rawAddr.number ?? ''), 30),
    complement: sanitizeString(String(rawAddr.complement ?? ''), 120),
    ...(rawAddr.reference
      ? { reference: sanitizeString(String(rawAddr.reference), 180) }
      : {}),
    neighborhood: sanitizeString(String(rawAddr.neighborhood ?? ''), 120),
    city: sanitizeString(String(rawAddr.city ?? ''), 120),
    state: normalizeBrazilianUf(rawAddr.state ?? ''),
    isDefault: Boolean(rawAddr.isDefault ?? true),
  };

  if (!addr.city || !addr.state) {
    const enderecosMeta = await getTableMeta('enderecos').catch(() => null);
    if (enderecosMeta) {
      const linkedAddrs = await fetchFullLinkedRecords({
        sourceTable: 'pedidos',
        sourceRecordId: orderId,
        targetTable: 'enderecos',
        linkAliasHints: ['enderecoentrega', 'enderecos', 'endereco'],
      });
      if (linkedAddrs[0]) {
        const mapped = mapAddressRow(linkedAddrs[0], enderecosMeta);
        addr = {
          ...mapped,
          ...addr,
          city: addr.city || mapped.city,
          state: addr.state || mapped.state,
          cep: addr.cep || mapped.cep,
        };
      }
    }
  }
  return addr;
}

nocodbRouter.patch(
  '/pedidos/:id/etapa',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = sanitizeString(req.params.id, 64);
      if (!id) {
        res.status(400).json({ error: 'ID do pedido inválido.' });
        return;
      }

      const meta = await getTableMeta('pedidos');
      const { record: existingRow } = await getRecordByPk('pedidos', id);
      if (!existingRow) {
        res.status(404).json({ error: 'Pedido não encontrado.' });
        return;
      }

      const existingEvents = parseJsonSafe<Record<string, unknown>>(
        readField(existingRow, meta, ['eventosrastreio']),
        {}
      );
      const createdAt = String(
        readField(existingRow, meta, ['datapedido', 'CreatedAt']) ??
          new Date().toISOString()
      );
      const shippingAddress = await resolveOrderAddress(id, existingEvents);

      // Regra obrigatória: nunca marcar como "Pedido entregue" antes da confirmação explícita do cliente
      const existingConf = existingEvents.deliveryConfirmation as
        | OrderDeliveryConfirmation
        | undefined;
      const isConfirmed = Boolean(existingConf?.confirmed === true);
      const safeStepIndex = isConfirmed ? 1 : 0;
      const nocoTracking = mapTrackingToNocoStatus(isConfirmed, shippingAddress);
      const timeline = buildErpTimelineFromStep(
        safeStepIndex,
        createdAt,
        isConfirmed ? existingConf : undefined,
        'erp_wms_sync',
        undefined,
        shippingAddress
      );

      await updateRecord('pedidos', id, [
        {
          aliases: ['status'],
          value: nocoTracking.pedidoStatus,
        },
        {
          aliases: ['statusentrega'],
          value: nocoTracking.entregaStatus,
        },
        {
          aliases: ['servicocontratado'],
          value: nocoTracking.servicoContratado,
        },
        {
          aliases: ['eventosrastreio'],
          value: {
            ...existingEvents,
            currentStepIndex: safeStepIndex,
            deliveryMode: nocoTracking.deliveryMode,
            erpStatusCode: isConfirmed
              ? 'ENTREGA_CONFIRMADA_CLIENTE'
              : nocoTracking.stepDef.code,
            erpStatusLabel: isConfirmed
              ? 'Pedido entregue'
              : nocoTracking.stepDef.label,
            shippingAddress,
            timeline,
          },
        },
      ]);

      invalidateCustomerCaches();

      res.json({
        ok: true,
        id,
        currentStepIndex: safeStepIndex,
        status: isConfirmed ? 'Pedido entregue' : nocoTracking.stepDef.label,
      });
    } catch (err) {
      next(err);
    }
  }
);

nocodbRouter.post(
  '/pedidos/:id/confirmar-entrega',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = sanitizeString(req.params.id, 64);
      if (!id) {
        res.status(400).json({ error: 'ID do pedido inválido.' });
        return;
      }

      const meta = await getTableMeta('pedidos');
      const { record: existingRow } = await getRecordByPk('pedidos', id);
      if (!existingRow) {
        res.status(404).json({ error: 'Pedido não encontrado.' });
        return;
      }

      const existingEvents = parseJsonSafe<Record<string, unknown>>(
        readField(existingRow, meta, ['eventosrastreio']),
        {}
      );

      const ownership = await verifyOrderOwnership(
        id,
        existingEvents,
        req.body?.customerId,
        req.body?.customerEmail
      );
      if (!ownership.allowed) {
        res.status(ownership.status).json({
          error:
            ownership.status === 401
              ? 'Identificação do cliente obrigatória para confirmar o recebimento.'
              : 'Acesso negado a este pedido.',
        });
        return;
      }

      const createdAt = String(
        readField(existingRow, meta, ['datapedido', 'CreatedAt']) ??
          new Date().toISOString()
      );
      const orderCode =
        sanitizeString(
          String(
            readField(existingRow, meta, [
              'numeropedido',
              'idpedidoexterno',
              'codigo',
            ]) ?? ''
          ),
          40
        ) || `IE-${id}`;

      const linkedClients = await listLinkedRecords({
        sourceTable: 'pedidos',
        sourceRecordId: id,
        targetTable: 'clientes',
        linkAliasHints: ['cliente', 'clientes'],
        limit: 1,
      });
      const clientesMeta = await getTableMeta('clientes');
      const clientRow = linkedClients[0];
      const ownerCustomerId =
        (clientRow ? getRecordPk(clientRow, clientesMeta) : '') ||
        sanitizeString(req.body?.customerId, 64);
      const ownerCustomerEmail =
        (clientRow
          ? sanitizeString(
              String(
                readField(clientRow, clientesMeta, [
                  'email',
                  'emailcliente',
                  'mail',
                ]) ?? ''
              ),
              160
            )
          : '') ||
        sanitizeString(
          String(
            (existingEvents.customerSnapshot as { email?: string } | undefined)
              ?.email ?? req.body?.customerEmail ?? ''
          ),
          160
        );
      const ownerCustomerName = sanitizeString(
        String(
          (existingEvents.customerSnapshot as { name?: string } | undefined)
            ?.name ?? 'Cliente'
        ),
        140
      );
      const ownerCustomerPhone = sanitizeString(
        String(
          (existingEvents.customerSnapshot as { phone?: string } | undefined)
            ?.phone ?? ''
        ),
        40
      );

      const shippingAddress = await resolveOrderAddress(id, existingEvents);
      const persMeta = await getTableMeta('personalizacoes').catch(() => null);
      const pagMeta = await getTableMeta('pagamentos').catch(() => null);

      const existingConf = existingEvents.deliveryConfirmation as
        | Partial<OrderDeliveryConfirmation>
        | undefined;
      if (existingConf?.confirmed === true) {
        const hydratedExisting = await hydrateOrderRow(
          existingRow,
          meta,
          persMeta,
          pagMeta,
          ownerCustomerId,
          ownerCustomerEmail
        );
        res.json({
          ok: true,
          id,
          deliveryConfirmation: hydratedExisting.deliveryConfirmation,
          order: hydratedExisting,
        });
        return;
      }

      // Timestamp exato registrado no servidor para NocoDB + ERP/WMS
      const confirmedAt = new Date().toISOString();
      const nocoTracking = mapTrackingToNocoStatus(true, shippingAddress);
      const dispatchDef = getErpDefinitionByStep(0, shippingAddress);

      const basePreparedPayload = buildErpDeliveryConfirmationPayload(
        {
          id,
          code: orderCode,
          customerId: ownerCustomerId,
          customerSnapshot: {
            name: ownerCustomerName,
            email: ownerCustomerEmail,
            phone: ownerCustomerPhone,
          },
          shippingAddress,
        },
        confirmedAt,
        'pending_erp_connection'
      );

      const erpDispatch = await dispatchDeliveryConfirmationToErpWebhook(
        basePreparedPayload
      );
      const erpSyncStatus = erpDispatch.synced
        ? ('synced' as const)
        : ('pending_erp_connection' as const);

      const erpPreparedPayload = buildErpDeliveryConfirmationPayload(
        {
          id,
          code: orderCode,
          customerId: ownerCustomerId,
          customerSnapshot: {
            name: ownerCustomerName,
            email: ownerCustomerEmail,
            phone: ownerCustomerPhone,
          },
          shippingAddress,
        },
        confirmedAt,
        erpSyncStatus
      );

      const deliveryConfirmation: OrderDeliveryConfirmation = {
        confirmed: true,
        statusLabel: 'Pedido entregue',
        confirmedAt,
        previousStatus: dispatchDef.label,
        erpSyncStatus,
        ...(erpDispatch.syncedAt ? { erpSyncedAt: erpDispatch.syncedAt } : {}),
        ...(erpDispatch.referenceId
          ? { erpReferenceId: erpDispatch.referenceId }
          : {}),
        erpPreparedPayload,
      };

      const updatedTimeline = buildErpTimelineFromStep(
        1,
        createdAt,
        deliveryConfirmation,
        'customer_confirmation',
        existingEvents.timeline as Order['timeline'] | undefined,
        shippingAddress
      );

      const existingErpPayload =
        existingEvents.erpPayload &&
        typeof existingEvents.erpPayload === 'object'
          ? (existingEvents.erpPayload as Record<string, unknown>)
          : {};

      const existingObs = String(
        readField(existingRow, meta, ['observacoes']) ?? ''
      ).trim();
      const confirmationAuditLine = `Recebimento confirmado pelo cliente em ${confirmedAt} · Status: Pedido entregue`;
      const nextObs = existingObs
        ? `${existingObs} | ${confirmationAuditLine}`
        : confirmationAuditLine;

      await updateRecord('pedidos', id, [
        { aliases: ['status'], value: 'Entregue' },
        { aliases: ['statusentrega'], value: 'Entregue' },
        { aliases: ['dataentrega'], value: confirmedAt },
        {
          aliases: ['servicocontratado'],
          value: nocoTracking.servicoContratado,
        },
        { aliases: ['observacoes'], value: nextObs.slice(0, 50_000) },
        {
          aliases: ['eventosrastreio'],
          value: {
            ...existingEvents,
            currentStepIndex: 1,
            deliveryMode: nocoTracking.deliveryMode,
            erpStatusCode: 'ENTREGA_CONFIRMADA_CLIENTE',
            erpStatusLabel: 'Pedido entregue',
            shippingAddress,
            timeline: updatedTimeline,
            deliveryConfirmation,
            erpPayload: {
              ...existingErpPayload,
              integrationStatus: erpSyncStatus,
              deliveryConfirmation: erpPreparedPayload,
            },
          },
        },
      ]);

      await syncOrderDeliveryToEntregasTable({
        orderId: id,
        orderCode,
        addressId: shippingAddress.id,
        addressSummary: shippingAddress,
        isConfirmed: true,
        eventTimestampIso: confirmedAt,
      });

      invalidateCustomerCaches(ownerCustomerEmail, ownerCustomerId);

      const { record: updatedRow } = await getRecordByPk('pedidos', id);
      const hydratedUpdatedOrder = updatedRow
        ? await hydrateOrderRow(
            updatedRow,
            meta,
            persMeta,
            pagMeta,
            ownerCustomerId,
            ownerCustomerEmail
          )
        : undefined;

      res.json({
        ok: true,
        id,
        deliveryConfirmation,
        ...(hydratedUpdatedOrder ? { order: hydratedUpdatedOrder } : {}),
      });
    } catch (err) {
      next(err);
    }
  }
);

nocodbRouter.post(
  '/pedidos/:id/avaliacao',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = sanitizeString(req.params.id, 64);
      if (!id) {
        res.status(400).json({ error: 'ID do pedido inválido.' });
        return;
      }

      const rawRating = Number(req.body?.rating);
      if (!Number.isInteger(rawRating) || rawRating < 1 || rawRating > 5) {
        res.status(400).json({ error: 'Selecione uma nota entre 1 e 5 estrelas.' });
        return;
      }

      const comment = sanitizeString(req.body?.comment, 1000);

      const meta = await getTableMeta('pedidos');
      const { record: existingRow } = await getRecordByPk('pedidos', id);
      if (!existingRow) {
        res.status(404).json({ error: 'Pedido não encontrado.' });
        return;
      }

      const existingEvents = parseJsonSafe<Record<string, unknown>>(
        readField(existingRow, meta, ['eventosrastreio']),
        {}
      );

      const ownership = await verifyOrderOwnership(
        id,
        existingEvents,
        req.body?.customerId,
        req.body?.customerEmail
      );
      if (!ownership.allowed) {
        res.status(ownership.status).json({
          error:
            ownership.status === 401
              ? 'Identificação do cliente obrigatória para avaliar o pedido.'
              : 'Acesso negado a este pedido.',
        });
        return;
      }

      const existingConf = existingEvents.deliveryConfirmation as
        | { confirmed?: boolean }
        | undefined;

      if (!existingConf?.confirmed) {
        res.status(400).json({
          error: 'Confirme o recebimento do pedido antes de enviar sua avaliação.',
        });
        return;
      }

      if (existingEvents.review) {
        res.status(409).json({
          error: 'Este pedido já foi avaliado.',
          review: existingEvents.review,
        });
        return;
      }

      const orderCode =
        sanitizeString(
          String(
            readField(existingRow, meta, [
              'numeropedido',
              'idpedidoexterno',
              'codigo',
            ]) ?? ''
          ),
          40
        ) || `IE-${id}`;

      const review = {
        rating: rawRating as 1 | 2 | 3 | 4 | 5,
        ...(comment ? { comment } : {}),
        submittedAt: new Date().toISOString(),
        orderId: id,
        orderCode,
      };

      await updateRecord('pedidos', id, [
        {
          aliases: ['eventosrastreio'],
          value: {
            ...existingEvents,
            review,
          },
        },
      ]);

      invalidateCustomerCaches();

      res.status(201).json({
        ok: true,
        id,
        review,
      });
    } catch (err) {
      next(err);
    }
  }
);

// --- ERP / WMS Recovery Endpoints for Full 3D Personalization JSON ---
nocodbRouter.get(
  '/personalizacoes/:id/configuracao-3d',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = sanitizeString(req.params.id, 64);
      if (!id) {
        res.status(400).json({ error: 'ID da personalização inválido.' });
        return;
      }

      const { meta, record } = await getRecordByPk('personalizacoes', id);
      if (!record) {
        res.status(404).json({ error: 'Personalização não encontrada.' });
        return;
      }

      const createdAt =
        sanitizeString(
          String(
            readField(record, meta, ['datadacriacao', 'CreatedAt', 'created_at']) ??
              new Date().toISOString()
          ),
          60
        ) || new Date().toISOString();

      const hydrated = await hydratePersonalizationRecord(
        record,
        meta,
        createdAt,
        0,
        id
      );

      const safeDownloadName =
        hydrated.fileName.replace(/[^a-zA-Z0-9._-]/g, '_') ||
        `personalizacao-${id}.json`;

      if (req.query.download === '1' || req.query.download === 'true') {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeDownloadName}"`
        );
      }

      const fullPayload: StoredPersonalizationFile = hydrated.fullFile ?? {
        schemaVersion: '2.0',
        source: 'Inside Ecobag 3D Studio',
        projectId: String(hydrated.item.configuration.id ?? id),
        createdAt: hydrated.item.createdAt,
        quantity: hydrated.item.quantity,
        unitPrice: hydrated.item.unitPrice,
        configuration: hydrated.item.configuration,
        previewDataUrl: hydrated.item.previewDataUrl,
      };

      res.json({
        personalizacaoId: id,
        fileName: safeDownloadName,
        summary: hydrated.summary,
        ...fullPayload,
      });
    } catch (err) {
      next(err);
    }
  }
);

nocodbRouter.get(
  '/pedidos/:id/erp',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idOrCode = sanitizeString(req.params.id, 64);
      if (!idOrCode) {
        res.status(400).json({ error: 'ID ou código do pedido inválido.' });
        return;
      }

      const pedidosMeta = await getTableMeta('pedidos');
      let orderRow: Record<string, unknown> | null = null;

      if (/^\d+$/.test(idOrCode)) {
        const direct = await getRecordByPk('pedidos', idOrCode);
        orderRow = direct.record;
      }
      if (!orderRow) {
        const byCode = await findRecordByAliases(
          'pedidos',
          ['numeropedido', 'idpedidoexterno', 'chaveidempotencia', 'codigo'],
          idOrCode,
          true
        );
        orderRow = byCode.record;
      }

      if (!orderRow) {
        res.status(404).json({ error: 'Pedido não encontrado.' });
        return;
      }

      const orderPk = getRecordPk(orderRow, pedidosMeta);
      const linkedClients = await listLinkedRecords({
        sourceTable: 'pedidos',
        sourceRecordId: orderPk,
        targetTable: 'clientes',
        linkAliasHints: ['cliente', 'clientes'],
        limit: 1,
      });
      const clientesMeta = await getTableMeta('clientes');
      const clientRow = linkedClients[0];
      const customerId = clientRow ? getRecordPk(clientRow, clientesMeta) : '';
      const customerEmail = clientRow
        ? sanitizeString(
            String(
              readField(clientRow, clientesMeta, ['email', 'emailcliente', 'mail']) ??
                ''
            ),
            160
          )
        : '';

      const persMeta = await getTableMeta('personalizacoes').catch(() => null);
      const pagMeta = await getTableMeta('pagamentos').catch(() => null);

      const hydratedOrder = await hydrateOrderRow(
        orderRow,
        pedidosMeta,
        persMeta,
        pagMeta,
        customerId,
        customerEmail
      );

      res.json({
        orderId: hydratedOrder.id,
        orderCode: hydratedOrder.code,
        erpPayload: hydratedOrder.erpPayload,
      });
    } catch (err) {
      next(err);
    }
  }
);

// --- API 404 Catch-All (prevents unmatched /api/* calls from returning HTML 404) ---
nocodbRouter.use((req: Request, res: Response) => {
  res.status(404).json({
    error: `Endpoint de API não encontrado (${req.method} ${req.originalUrl}).`,
    code: 'API_ROUTE_NOT_FOUND',
  });
});

// --- Centralized Error Middleware ---
nocodbRouter.use(
  (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof NocoNotConfiguredError) {
      res.status(503).json({
        error: err.message,
        code: 'NOCODB_NOT_CONFIGURED',
        missingVars: err.missingVars,
      });
      return;
    }

    if (err instanceof NocoApiError) {
      res.status(err.status).json({
        error: err.message,
        code: 'NOCODB_API_ERROR',
      });
      return;
    }

    const message =
      err instanceof Error
        ? err.message
        : 'Erro interno ao processar requisição.';
    res.status(500).json({ error: message, code: 'INTERNAL_ERROR' });
  }
);
