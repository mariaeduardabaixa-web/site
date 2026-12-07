import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Award,
  CheckCircle2,
  CreditCard,
  Gift,
  Loader2,
  Lock,
  MapPin,
  QrCode,
  Receipt,
  ShieldCheck,
  ShoppingBag,
  UserCheck,
} from 'lucide-react';
import { BAG_SIZES, formatBRL } from '../data/catalog';
import { ApiClientError, apiClient, isNocoNotConfiguredError } from '../services/apiClient';
import {
  formatCepMask,
  lookupCepByDigits,
  normalizeBrazilianUf,
  sanitizeCepDigits,
  VALID_BRAZILIAN_UFS,
} from '../services/cepService';
import { reconcileLoyaltyState } from '../services/loyaltyService';
import {
  calculateOrderPricing,
  getEcobagPromotionalPricing,
} from '../services/promotionService';
import { storageService } from '../services/storageService';
import {
  Address,
  CartItem,
  CustomerProfile,
  Order,
  PaymentMethod,
} from '../types';
import { BrandLogo } from './BrandLogo';

function makeIdempotencyKey(): string {
  return `ch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const DEMO_INITIAL_ADDRESS = {
  cep: '15910-067',
  street: 'Doutor Raul da Rocha Medeiros',
  neighborhood: 'Centro',
  city: 'Monte Alto',
  state: 'SP',
  number: '100',
} as const;

interface CheckoutPageProps {
  items: CartItem[];
  customer: CustomerProfile | null;
  allOrders: Order[];
  onBackToCart: () => void;
  onCustomerAuthenticated: (customer: CustomerProfile) => void;
  onOrderConfirmed: (order: Order, updatedCustomer: CustomerProfile) => void;
}

export const CheckoutPage: React.FC<CheckoutPageProps> = ({
  items,
  customer,
  allOrders,
  onBackToCart,
  onCustomerAuthenticated,
  onOrderConfirmed,
}) => {
  // Auth / Identification mode
  const [authMode, setAuthMode] = useState<'register' | 'login'>('register');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);

  // Customer form state
  const [name, setName] = useState(customer?.name ?? '');
  const [email, setEmail] = useState(customer?.email ?? '');
  const [phone, setPhone] = useState(customer?.phone ?? '');
  const [saveForFuture, setSaveForFuture] = useState(
    customer?.savedForFuture ?? true
  );

  // Address & Shipping state
  const defaultAddr =
    customer?.addresses.find((a) => a.isDefault) ?? customer?.addresses[0];
  const initialCep = formatCepMask(
    defaultAddr?.cep || DEMO_INITIAL_ADDRESS.cep
  );
  const isUsingInitialDemoAddressRef = useRef<boolean>(!defaultAddr);
  const [cep, setCep] = useState(initialCep);
  const [street, setStreet] = useState(
    defaultAddr?.street ?? DEMO_INITIAL_ADDRESS.street
  );
  const [number, setNumber] = useState(
    defaultAddr?.number ?? DEMO_INITIAL_ADDRESS.number
  );
  const [complement, setComplement] = useState(defaultAddr?.complement ?? '');
  const [reference, setReference] = useState(defaultAddr?.reference ?? '');
  const [neighborhood, setNeighborhood] = useState(
    defaultAddr?.neighborhood ?? DEMO_INITIAL_ADDRESS.neighborhood
  );
  const [city, setCity] = useState(
    defaultAddr?.city ?? DEMO_INITIAL_ADDRESS.city
  );
  const [stateUf, setStateUf] = useState(
    normalizeBrazilianUf(defaultAddr?.state || DEMO_INITIAL_ADDRESS.state)
  );
  const [cepLookupState, setCepLookupState] = useState<
    'idle' | 'loading' | 'success' | 'not_found' | 'error'
  >('idle');
  const [cepFeedback, setCepFeedback] = useState<string | null>(null);
  const lastQueriedCepRef = useRef<string>(
    sanitizeCepDigits(initialCep)
  );
  const cepAbortRef = useRef<AbortController | null>(null);
  const cepDebounceRef = useRef<number | null>(null);
  const cepInputRef = useRef<HTMLInputElement | null>(null);
  const numberInputRef = useRef<HTMLInputElement | null>(null);

  // Payment state (never stores full card data)
  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>('credit_card_demo');
  const [cardDisplayLast4, setCardDisplayLast4] = useState('');
  const [cardHolder, setCardHolder] = useState('');
  const [installments, setInstallments] = useState(1);

  // Loyalty coupon toggle/code state
  const [applyLoyaltyCoupon, setApplyLoyaltyCoupon] = useState<boolean>(false);
  const [customCouponInput, setCustomCouponInput] = useState('');

  const [formError, setFormError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Stable idempotency key per cart session; resets only if cart contents change
  const cartSignature = useMemo(
    () =>
      items
        .map((i) => `${i.id}:${i.quantity}:${i.configuration?.updatedAt ?? ''}`)
        .join('|'),
    [items]
  );
  const idempotencyKeyRef = useRef<string>(makeIdempotencyKey());
  const prevCartSigRef = useRef<string>(cartSignature);
  if (prevCartSigRef.current !== cartSignature) {
    prevCartSigRef.current = cartSignature;
    idempotencyKeyRef.current = makeIdempotencyKey();
  }

  // Keep loyalty status synchronized from server when customer opens checkout
  useEffect(() => {
    if (!customer?.id && !customer?.email) return;
    let cancelled = false;
    apiClient
      .getLoyalty(customer.id, customer.email)
      .then(({ loyalty }) => {
        if (cancelled) return;
        const updated = storageService.upsertCustomer({
          ...customer,
          loyalty,
        });
        onCustomerAuthenticated(updated);
      })
      .catch(() => {
        // Keep current cached loyalty if offline
      });
    return () => {
      cancelled = true;
    };
    // Run on customer identity change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id, customer?.email]);

  const identifiedCustomer = useMemo(() => {
    if (customer) return customer;
    if (email.trim()) {
      return storageService.findCustomerByEmail(email);
    }
    return null;
  }, [customer, email]);

  const availableLoyaltyCoupon =
    identifiedCustomer?.loyalty?.availableCoupon &&
    identifiedCustomer.loyalty.availableCoupon.status === 'available'
      ? identifiedCustomer.loyalty.availableCoupon
      : null;

  useEffect(() => {
    if (availableLoyaltyCoupon && !customCouponInput) {
      setCustomCouponInput(availableLoyaltyCoupon.code);
    }
    if (!availableLoyaltyCoupon) {
      setApplyLoyaltyCoupon(false);
    }
  }, [availableLoyaltyCoupon, customCouponInput]);

  const customerOrders = useMemo(() => {
    if (!identifiedCustomer) return [];
    return allOrders.filter((o) => o.customerId === identifiedCustomer.id);
  }, [identifiedCustomer, allOrders]);

  const currentAddress: Address = {
    id: defaultAddr?.id ?? `addr-${Date.now()}`,
    label: 'Endereço principal',
    cep,
    street,
    number,
    complement,
    reference: reference.trim() || undefined,
    neighborhood,
    city,
    state: normalizeBrazilianUf(stateUf),
    isDefault: true,
  };

  useEffect(() => {
    if (!customer) return;
    setName((prev) => prev || customer.name || '');
    setEmail((prev) => prev || customer.email || '');
    setPhone((prev) => prev || customer.phone || '');
    const addr =
      customer.addresses.find((a) => a.isDefault) ?? customer.addresses[0];
    if (
      addr &&
      (isUsingInitialDemoAddressRef.current ||
        (!cep.trim() && !street.trim() && !city.trim()))
    ) {
      const masked = formatCepMask(addr.cep);
      isUsingInitialDemoAddressRef.current = false;
      lastQueriedCepRef.current = masked.replace(/\D/g, '');
      setCep(masked);
      setStreet(addr.street);
      setNumber(addr.number);
      setComplement(addr.complement ?? '');
      setReference(addr.reference ?? '');
      setNeighborhood(addr.neighborhood);
      setCity(addr.city);
      setStateUf(normalizeBrazilianUf(addr.state));
    }
    // Sync only when customer profile arrives asynchronously without overwriting edits
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id]);

  useEffect(() => {
    return () => {
      if (cepDebounceRef.current !== null) {
        window.clearTimeout(cepDebounceRef.current);
      }
      cepAbortRef.current?.abort();
    };
  }, []);

  const lookupCepAddress = async (cepDigits: string) => {
    const cleanDigits = sanitizeCepDigits(cepDigits);
    if (cleanDigits.length !== 8) return;

    if (cepDebounceRef.current !== null) {
      window.clearTimeout(cepDebounceRef.current);
      cepDebounceRef.current = null;
    }

    cepAbortRef.current?.abort();
    const controller = new AbortController();
    cepAbortRef.current = controller;
    lastQueriedCepRef.current = cleanDigits;

    setCepLookupState('loading');
    setCepFeedback(null);

    try {
      const result = await lookupCepByDigits(cleanDigits, controller.signal);
      if (controller.signal.aborted) return;

      if (result.status === 'success') {
        const resolved = result.data;
        isUsingInitialDemoAddressRef.current = false;
        setStreet(resolved.street || '');
        setNeighborhood(resolved.neighborhood || '');
        setCity(resolved.city || '');
        setStateUf(normalizeBrazilianUf(resolved.state));
        setCepLookupState('success');
        if (!resolved.street && !resolved.neighborhood) {
          setCepFeedback(
            'CEP encontrado. Complete rua e bairro manualmente e informe o número.'
          );
        } else {
          setCepFeedback(null);
        }
        if (!number.trim()) {
          window.requestAnimationFrame(() => {
            numberInputRef.current?.focus();
          });
        }
        return;
      }

      if (result.status === 'not_found') {
        setCepLookupState('not_found');
        setCepFeedback(result.message);
        return;
      }

      lastQueriedCepRef.current = '';
      setCepLookupState('error');
      setCepFeedback(result.message);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      lastQueriedCepRef.current = '';
      setCepLookupState('error');
      setCepFeedback(
        'Não foi possível consultar o CEP no momento. Você pode preencher o endereço manualmente.'
      );
    }
  };

  const handleCepChange = (
    rawValue: string,
    options?: { immediate?: boolean; isBackspace?: boolean }
  ) => {
    if (cepDebounceRef.current !== null) {
      window.clearTimeout(cepDebounceRef.current);
      cepDebounceRef.current = null;
    }
    if (formError) setFormError(null);

    let digits = sanitizeCepDigits(rawValue);
    if (
      options?.isBackspace &&
      cep.includes('-') &&
      !rawValue.includes('-') &&
      digits.length >= 5 &&
      digits === sanitizeCepDigits(cep)
    ) {
      digits = digits.slice(0, 4) + digits.slice(5);
    }

    const masked = formatCepMask(digits);
    isUsingInitialDemoAddressRef.current = false;
    setCep(masked);

    if (digits.length < 8) {
      cepAbortRef.current?.abort();
      lastQueriedCepRef.current = '';
      setCepLookupState('idle');
      setCepFeedback(null);
      return;
    }

    if (digits !== lastQueriedCepRef.current) {
      if (options?.immediate) {
        void lookupCepAddress(digits);
      } else {
        cepDebounceRef.current = window.setTimeout(() => {
          cepDebounceRef.current = null;
          void lookupCepAddress(digits);
        }, 120);
      }
    }
  };

  const activeCouponCodeToUse = applyLoyaltyCoupon
    ? (customCouponInput.trim() || availableLoyaltyCoupon?.code || '').toUpperCase()
    : '';

  const pricing = calculateOrderPricing({
    items,
    customer: identifiedCustomer,
    customerOrders,
    allOrders,
    emailToCheck: email,
    address: currentAddress,
    hasAddressProvided: Boolean(
      city.trim() && VALID_BRAZILIAN_UFS.has(normalizeBrazilianUf(stateUf))
    ),
    applyLoyaltyCoupon,
    loyaltyCouponCode: activeCouponCodeToUse,
  });

  const handleLoginSubmit = async (e?: React.FormEvent | React.KeyboardEvent) => {
    if (e) e.preventDefault();
    setLoginError(null);
    const trimmedEmail = loginEmail.trim();
    if (!trimmedEmail) {
      setLoginError('Informe seu e-mail cadastrado para entrar.');
      return;
    }

    setIsLoggingIn(true);
    try {
      let found: CustomerProfile | null = null;
      try {
        const res = await apiClient.loginByEmail(trimmedEmail);
        found = storageService.upsertCustomer(res.customer);
        storageService.mergeOrdersFromServer(res.orders);
      } catch (err) {
        if (isNocoNotConfiguredError(err)) {
          found = storageService.findCustomerByEmail(trimmedEmail);
        } else {
          setLoginError(
            err instanceof Error
              ? err.message
              : 'Nenhuma conta encontrada com este e-mail. Use a aba "Criar cadastro" abaixo.'
          );
          return;
        }
      }

      if (!found) {
        setLoginError(
          'Nenhuma conta encontrada com este e-mail. Use a aba "Criar cadastro" abaixo.'
        );
        return;
      }

      onCustomerAuthenticated(found);
      setName(found.name);
      setEmail(found.email);
      setPhone(found.phone);
      setSaveForFuture(found.savedForFuture);
      const addr = found.addresses.find((a) => a.isDefault) ?? found.addresses[0];
      if (addr) {
        const masked = formatCepMask(addr.cep);
        isUsingInitialDemoAddressRef.current = false;
        lastQueriedCepRef.current = masked.replace(/\D/g, '');
        setCep(masked);
        setStreet(addr.street);
        setNumber(addr.number);
        setComplement(addr.complement ?? '');
        setReference(addr.reference ?? '');
        setNeighborhood(addr.neighborhood);
        setCity(addr.city);
        setStateUf(normalizeBrazilianUf(addr.state));
        setCepLookupState('idle');
        setCepFeedback(null);
      }
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleConfirmOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setFormError(null);

    if (items.length === 0) {
      setFormError('Seu carrinho está vazio. Adicione uma ecobag antes de finalizar.');
      return;
    }

    const cleanName = name.trim();
    const cleanEmail = email.trim();
    const cleanPhone = phone.trim();
    const phoneDigits = cleanPhone.replace(/\D/g, '');

    if (!cleanName || !cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setFormError('Informe um nome completo e um e-mail válido.');
      return;
    }

    if (phoneDigits.length < 8) {
      setFormError('Informe um telefone ou WhatsApp válido com DDD.');
      return;
    }

    if (cepDebounceRef.current !== null) {
      window.clearTimeout(cepDebounceRef.current);
      cepDebounceRef.current = null;
    }

    const rawCepValue = cepInputRef.current?.value ?? cep;
    const cepDigits = sanitizeCepDigits(rawCepValue);
    let resolvedStreet = street.trim();
    let resolvedNeighborhood = neighborhood.trim();
    let resolvedCity = city.trim();
    let normalizedUf = normalizeBrazilianUf(stateUf);

    if (cepDigits.length !== 8) {
      setFormError('Informe um CEP válido com 8 dígitos (ex: 01310-100).');
      cepInputRef.current?.focus();
      return;
    }

    const maskedCep = formatCepMask(cepDigits);
    if (cep !== maskedCep) {
      setCep(maskedCep);
    }

    // Se o CEP tem 8 dígitos mas a consulta ViaCEP ainda está em andamento ou não preencheu os campos, conclui a busca antes de validar
    const cepChangedWithoutLookup = lastQueriedCepRef.current !== cepDigits;
    if (
      cepLookupState === 'loading' ||
      (cepLookupState !== 'not_found' &&
        (cepChangedWithoutLookup ||
          !resolvedCity ||
          !VALID_BRAZILIAN_UFS.has(normalizedUf) ||
          !resolvedStreet))
    ) {
      cepAbortRef.current?.abort();
      setIsSubmitting(true);
      try {
        const cepResult = await lookupCepByDigits(cepDigits);
        if (cepResult.status === 'success') {
          resolvedStreet =
            (cepChangedWithoutLookup
              ? cepResult.data.street.trim() || resolvedStreet
              : resolvedStreet || cepResult.data.street.trim());
          resolvedNeighborhood =
            (cepChangedWithoutLookup
              ? cepResult.data.neighborhood.trim() || resolvedNeighborhood
              : resolvedNeighborhood || cepResult.data.neighborhood.trim());
          resolvedCity =
            (cepChangedWithoutLookup
              ? cepResult.data.city.trim() || resolvedCity
              : resolvedCity || cepResult.data.city.trim());
          const fetchedUf = normalizeBrazilianUf(cepResult.data.state);
          normalizedUf =
            cepChangedWithoutLookup && VALID_BRAZILIAN_UFS.has(fetchedUf)
              ? fetchedUf
              : VALID_BRAZILIAN_UFS.has(normalizedUf)
                ? normalizedUf
                : fetchedUf;

          setStreet(resolvedStreet);
          setNeighborhood(resolvedNeighborhood);
          setCity(resolvedCity);
          setStateUf(normalizedUf);
          setCepLookupState('success');
          lastQueriedCepRef.current = cepDigits;
        }
      } catch {
        // Mantém os valores informados no formulário caso a consulta falhe
      } finally {
        setIsSubmitting(false);
      }
    }

    if (!VALID_BRAZILIAN_UFS.has(normalizedUf)) {
      setFormError('Informe uma UF brasileira válida com 2 letras (ex: SP).');
      return;
    }
    if (!resolvedCity) {
      setFormError('Informe a cidade do endereço de entrega.');
      return;
    }
    if (!resolvedStreet) {
      setFormError('Informe a rua ou avenida do endereço de entrega.');
      return;
    }
    if (!number.trim()) {
      setFormError('Informe o número da residência para entrega.');
      numberInputRef.current?.focus();
      return;
    }

    if (
      paymentMethod === 'credit_card_demo' &&
      cardDisplayLast4.length > 0 &&
      cardDisplayLast4.length < 4
    ) {
      setFormError('Informe os 4 últimos dígitos do cartão ou deixe o campo em branco.');
      return;
    }

    const normalizedAddressPayload = {
      label: currentAddress.label,
      cep: formatCepMask(cepDigits),
      street: resolvedStreet,
      number: number.trim(),
      complement: complement.trim() || undefined,
      reference: reference.trim() || undefined,
      neighborhood: resolvedNeighborhood,
      city: resolvedCity,
      state: normalizedUf,
      isDefault: currentAddress.isDefault,
    };

    setIsSubmitting(true);
    try {
      const response = await apiClient.createOrder({
        customer: {
          name: cleanName,
          email: cleanEmail,
          phone: cleanPhone,
          savedForFuture: saveForFuture,
        },
        shippingAddress: normalizedAddressPayload,
        items,
        payment: {
          method: paymentMethod,
          last4:
            paymentMethod === 'credit_card_demo'
              ? cardDisplayLast4.slice(-4) || '0000'
              : undefined,
          installments:
            paymentMethod === 'credit_card_demo' ? installments : undefined,
        },
        idempotencyKey: idempotencyKeyRef.current,
        ...(activeCouponCodeToUse
          ? { loyaltyCouponCode: activeCouponCodeToUse }
          : {}),
      });

      idempotencyKeyRef.current = makeIdempotencyKey();
      onOrderConfirmed(response.order, response.customer);
      return;
    } catch (err) {
      if (!isNocoNotConfiguredError(err)) {
        setFormError(
          err instanceof Error
            ? err.message
            : 'Não foi possível concluir seu pedido no momento. Seus dados foram preservados; tente novamente.'
        );
        return;
      }
    } finally {
      setIsSubmitting(false);
    }

    // Fallback local exclusivamente quando o ambiente estiver sem NocoDB configurado
    const finalPricing = calculateOrderPricing({
      items,
      customer: identifiedCustomer,
      customerOrders,
      allOrders,
      emailToCheck: cleanEmail,
      address: normalizedAddressPayload,
      hasAddressProvided: true,
      applyLoyaltyCoupon,
      loyaltyCouponCode: activeCouponCodeToUse,
    });

    const existingByEmail = storageService.findCustomerByEmail(cleanEmail);
    const baseCustomer: CustomerProfile = existingByEmail
      ? {
          ...existingByEmail,
          name: cleanName,
          phone: cleanPhone,
          savedForFuture: saveForFuture,
          addresses: existingByEmail.addresses.some(
            (a) =>
              a.cep === currentAddress.cep && a.number === currentAddress.number
          )
            ? existingByEmail.addresses
            : [
                ...existingByEmail.addresses.map((a) => ({
                  ...a,
                  isDefault: false,
                })),
                { ...currentAddress, state: normalizedUf },
              ],
        }
      : {
          id: `cust-${Date.now()}`,
          name: cleanName,
          email: cleanEmail,
          phone: cleanPhone,
          savedForFuture: saveForFuture,
          hasUsedFirstPurchasePromo: false,
          addresses: [{ ...currentAddress, state: normalizedUf }],
          createdAt: new Date().toISOString(),
        };

    const savedCustomer = storageService.upsertCustomer(baseCustomer);

    const paymentLabel =
      paymentMethod === 'credit_card_demo'
        ? `Cartão de Crédito${
            cardDisplayLast4 ? ` •••• ${cardDisplayLast4.slice(-4)}` : ''
          }`
        : paymentMethod === 'pix_demo'
          ? 'PIX Instantâneo'
          : 'Boleto Bancário';

    const nowIso = new Date().toISOString();
    const orderCode = `IE-${String(Math.floor(10000 + Math.random() * 89999))}`;

    const newOrder = storageService.createOrder({
      id: `ord-${Date.now()}`,
      code: orderCode,
      customerId: savedCustomer.id,
      customerSnapshot: {
        name: savedCustomer.name,
        email: savedCustomer.email,
        phone: savedCustomer.phone,
      },
      shippingAddress: { ...currentAddress, state: normalizedUf },
      items,
      pricing: {
        subtotal: finalPricing.subtotal,
        originalSubtotal: finalPricing.originalSubtotal,
        promotionalSubtotal: finalPricing.promotionalSubtotal,
        discountAmount: finalPricing.discountAmount,
        shippingFee: finalPricing.shippingFee,
        originalShippingFee: finalPricing.originalShippingFee,
        freeShippingApplied: finalPricing.freeShippingApplied,
        shippingLabel: finalPricing.shippingLabel,
        total: finalPricing.total,
        firstPurchasePromoApplied: finalPricing.isEligible,
        firstPurchaseDiscountAmount: finalPricing.firstPurchaseDiscountAmount,
        ...(finalPricing.christmasPromoApplied
          ? {
              christmasPromoApplied: true,
              christmasDiscountRate: finalPricing.christmasDiscountRate,
              christmasDiscountAmount: finalPricing.christmasDiscountAmount,
              christmasCampaignName: finalPricing.christmasCampaignName,
            }
          : {}),
        ...(finalPricing.loyaltyCouponApplied
          ? {
              loyaltyCouponApplied: true,
              loyaltyCouponCode: finalPricing.loyaltyCouponCode,
              loyaltyDiscountAmount:
                finalPricing.loyaltyDiscountAmount ?? finalPricing.discountAmount,
            }
          : {}),
      },
      payment: {
        method: paymentMethod,
        label: paymentLabel,
        last4:
          paymentMethod === 'credit_card_demo'
            ? cardDisplayLast4.slice(-4) || '0000'
            : undefined,
        installments:
          paymentMethod === 'credit_card_demo' ? installments : undefined,
        status: 'Aprovado',
        paidAt: nowIso,
      },
      isDemonstrativeTracking: true,
      createdAt: nowIso,
    });

    const updatedOrdersForCustomer = storageService.getOrdersByCustomer(
      savedCustomer.id
    );
    const updatedLoyalty = reconcileLoyaltyState({
      customerId: savedCustomer.id,
      currentState: savedCustomer.loyalty,
      orders: updatedOrdersForCustomer.map((o) => ({
        id: o.id,
        code: o.code,
        createdAt: o.createdAt,
        orderStatus: o.orderStatus,
        paymentStatus: o.payment.status,
        pricingTotal: o.pricing.total,
        itemsCount: Math.max(1, o.items.length),
        loyaltyCouponCode: o.pricing.loyaltyCouponCode,
      })),
      nowIso,
    });

    const finalCustomer = storageService.upsertCustomer({
      ...savedCustomer,
      hasUsedFirstPurchasePromo: true,
      loyalty: updatedLoyalty,
    });

    idempotencyKeyRef.current = makeIdempotencyKey();
    onOrderConfirmed(newOrder, finalCustomer);
  };

  return (
    <div className="min-h-screen flex flex-col bg-white text-[#181A1F]">
      <header className="w-full max-w-6xl mx-auto px-6 py-5 flex items-center justify-between gap-6 border-b border-[#E5E2D8]">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onBackToCart}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5A606B] hover:text-[#181A1F]"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Voltar ao carrinho</span>
          </button>
          <span className="h-4 w-px bg-[#DBD6BE]" />
          <BrandLogo size="sm" />
        </div>

        <div className="flex items-center gap-1.5 text-xs font-medium text-[#5A606B]">
          <Lock className="w-3.5 h-3.5 text-[#536895]" />
          <span>Finalização segura</span>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-6 py-8 sm:py-10">
        <form
          onSubmit={handleConfirmOrder}
          noValidate
          className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start"
        >
          {/* Coluna Esquerda: Cadastro/Login, Endereço e Pagamento */}
          <div className="lg:col-span-7 space-y-6">
            {/* 1. Cadastro e Login */}
            <section className="rounded-2xl bg-white border border-[#E5E2D8] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <UserCheck className="w-5 h-5 text-[#536895]" />
                  <h2 className="text-lg font-semibold text-[#181A1F]">
                    1. Identificação do cliente
                  </h2>
                </div>

                {!customer && (
                  <div className="flex gap-1 p-1 rounded-xl bg-[#F2EFE4]">
                    <button
                      type="button"
                      onClick={() => setAuthMode('register')}
                      className={`px-3 py-1 rounded-lg text-xs font-medium ${
                        authMode === 'register'
                          ? 'bg-white text-[#181A1F] shadow-sm'
                          : 'text-[#5A606B]'
                      }`}
                    >
                      Criar cadastro
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuthMode('login')}
                      className={`px-3 py-1 rounded-lg text-xs font-medium ${
                        authMode === 'login'
                          ? 'bg-white text-[#181A1F] shadow-sm'
                          : 'text-[#5A606B]'
                      }`}
                    >
                      Já tenho conta
                    </button>
                  </div>
                )}
              </div>

              {authMode === 'login' && !customer ? (
                <div className="space-y-3 rounded-xl bg-[#FAF9F5] border border-[#E5E2D8] p-4">
                  <label className="block text-xs font-medium text-[#5A606B]">
                    Informe seu e-mail cadastrado
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="email"
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleLoginSubmit(e);
                        }
                      }}
                      placeholder="cliente@exemplo.com"
                      className="flex-1 rounded-xl border border-[#DBD6BE] bg-white px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                    />
                    <button
                      type="button"
                      disabled={isLoggingIn}
                      onClick={handleLoginSubmit}
                      className="px-4 py-2.5 rounded-xl bg-[#536895] text-white text-xs font-semibold hover:bg-[#41547D] disabled:opacity-60"
                    >
                      {isLoggingIn ? 'Buscando...' : 'Entrar'}
                    </button>
                  </div>
                  {loginError && (
                    <p className="text-xs text-red-700">{loginError}</p>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-[#5A606B] mb-1">
                      Nome completo *
                    </label>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Maria Silva"
                      className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5A606B] mb-1">
                      E-mail *
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="maria@exemplo.com"
                      className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5A606B] mb-1">
                      Telefone / WhatsApp *
                    </label>
                    <input
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="(11) 99999-9999"
                      className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                    />
                  </div>
                  <label className="sm:col-span-2 inline-flex items-center gap-2 text-xs text-[#2D3139] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={saveForFuture}
                      onChange={(e) => setSaveForFuture(e.target.checked)}
                      className="rounded accent-[#536895]"
                    />
                    Salvar meus dados para futuras compras
                  </label>
                </div>
              )}
            </section>

            {/* 2. Endereço de entrega */}
            <section className="rounded-2xl bg-white border border-[#E5E2D8] p-6 space-y-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <MapPin className="w-5 h-5 text-[#536895]" />
                  <h2 className="text-lg font-semibold text-[#181A1F]">
                    2. Endereço de entrega
                  </h2>
                </div>
                {cepLookupState === 'loading' && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#536895]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Consultando CEP...</span>
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-6 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#5A606B] mb-1">
                    CEP *
                  </label>
                  <div className="relative">
                    <input
                      ref={cepInputRef}
                      type="text"
                      name="cep"
                      autoComplete="postal-code"
                      inputMode="numeric"
                      required
                      value={cep}
                      onChange={(e) => {
                        const native = e.nativeEvent as InputEvent | undefined;
                        handleCepChange(e.target.value, {
                          isBackspace: native?.inputType === 'deleteContentBackward',
                        });
                      }}
                      onPaste={(e) => {
                        const pasted = e.clipboardData?.getData('text') ?? '';
                        const pastedDigits = pasted.replace(/\D/g, '');
                        if (pastedDigits.length === 8) {
                          e.preventDefault();
                          handleCepChange(pastedDigits, { immediate: true });
                        }
                      }}
                      onBlur={(e) => {
                        const digits = sanitizeCepDigits(e.target.value);
                        if (digits.length === 8) {
                          handleCepChange(digits, { immediate: true });
                        }
                      }}
                      placeholder="00000-000"
                      className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 pr-8 text-sm font-mono focus:outline-none focus:border-[#536895]"
                    />
                    {cepLookupState === 'loading' && (
                      <Loader2
                        aria-hidden="true"
                        className="w-4 h-4 text-[#536895] animate-spin absolute right-3 top-1/2 -translate-y-1/2"
                      />
                    )}
                  </div>
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-xs font-medium text-[#5A606B] mb-1">
                    Rua / Avenida *
                  </label>
                  <input
                    type="text"
                    required
                    value={street}
                    onChange={(e) => {
                      isUsingInitialDemoAddressRef.current = false;
                      setStreet(e.target.value);
                    }}
                    placeholder="Av. Paulista"
                    className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                  />
                </div>

                {cepFeedback && (
                  <div className="sm:col-span-6 -mt-1 flex flex-wrap items-center gap-2">
                    <p
                      role={cepLookupState === 'not_found' ? 'alert' : undefined}
                      className={`text-xs ${
                        cepLookupState === 'not_found'
                          ? 'text-red-700'
                          : 'text-[#5A606B]'
                      }`}
                    >
                      {cepFeedback}
                    </p>
                    {cepLookupState === 'error' && sanitizeCepDigits(cep).length === 8 && (
                      <button
                        type="button"
                        onClick={() => void lookupCepAddress(cep)}
                        className="text-xs font-semibold text-[#536895] hover:underline"
                      >
                        Tentar consultar novamente
                      </button>
                    )}
                  </div>
                )}

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#5A606B] mb-1">
                    Número *
                  </label>
                  <input
                    ref={numberInputRef}
                    type="text"
                    required
                    value={number}
                    onChange={(e) => {
                      isUsingInitialDemoAddressRef.current = false;
                      setNumber(e.target.value);
                    }}
                    placeholder="Ex: 1000"
                    className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#5A606B] mb-1">
                    Complemento (opcional)
                  </label>
                  <input
                    type="text"
                    value={complement}
                    onChange={(e) => {
                      isUsingInitialDemoAddressRef.current = false;
                      setComplement(e.target.value);
                    }}
                    placeholder="Apto 42"
                    className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#5A606B] mb-1">
                    Ponto de referência (opcional)
                  </label>
                  <input
                    type="text"
                    value={reference}
                    onChange={(e) => {
                      isUsingInitialDemoAddressRef.current = false;
                      setReference(e.target.value);
                    }}
                    placeholder="Próximo à praça"
                    className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#5A606B] mb-1">
                    Bairro
                  </label>
                  <input
                    type="text"
                    name="neighborhood"
                    value={neighborhood}
                    onChange={(e) => {
                      isUsingInitialDemoAddressRef.current = false;
                      setNeighborhood(e.target.value);
                    }}
                    placeholder="Bela Vista"
                    className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#5A606B] mb-1">
                    Cidade *
                  </label>
                  <input
                    type="text"
                    name="city"
                    autoComplete="address-level2"
                    required
                    value={city}
                    onChange={(e) => {
                      isUsingInitialDemoAddressRef.current = false;
                      setCity(e.target.value);
                    }}
                    placeholder="São Paulo"
                    className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#5A606B] mb-1">
                    Estado (UF) *
                  </label>
                  <input
                    type="text"
                    name="state"
                    autoComplete="address-level1"
                    required
                    value={stateUf}
                    onChange={(e) => {
                      isUsingInitialDemoAddressRef.current = false;
                      const val = e.target.value;
                      if (val.trim().length > 2) {
                        const normalized = normalizeBrazilianUf(val);
                        setStateUf(
                          VALID_BRAZILIAN_UFS.has(normalized)
                            ? normalized
                            : val.toUpperCase()
                        );
                      } else {
                        setStateUf(val.toUpperCase());
                      }
                    }}
                    onBlur={() => setStateUf((prev) => normalizeBrazilianUf(prev))}
                    placeholder="SP"
                    className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3.5 py-2.5 text-sm uppercase focus:outline-none focus:border-[#536895]"
                  />
                </div>
              </div>
            </section>

            {/* 3. Pagamento */}
            <section className="rounded-2xl bg-white border border-[#E5E2D8] p-6 space-y-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <CreditCard className="w-5 h-5 text-[#536895]" />
                  <h2 className="text-lg font-semibold text-[#181A1F]">
                    3. Pagamento
                  </h2>
                </div>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#5A606B]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#536895]" />
                  Ambiente protegido
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {(
                  [
                    {
                      id: 'credit_card_demo',
                      label: 'Cartão de crédito',
                      Icon: CreditCard,
                    },
                    { id: 'pix_demo', label: 'PIX', Icon: QrCode },
                    {
                      id: 'boleto_demo',
                      label: 'Boleto',
                      Icon: Receipt,
                    },
                  ] as const
                ).map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setPaymentMethod(id)}
                    className={`flex items-center justify-center gap-2 py-3 px-3 rounded-xl border text-xs font-semibold transition-colors ${
                      paymentMethod === id
                        ? 'border-[#536895] bg-[#536895]/8 text-[#536895]'
                        : 'border-[#E5E2D8] text-[#5A606B] hover:border-[#DBD6BE]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {label}
                  </button>
                ))}
              </div>

              {paymentMethod === 'credit_card_demo' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-[#5A606B] mb-1">
                      Nome impresso no cartão
                    </label>
                    <input
                      type="text"
                      value={cardHolder}
                      onChange={(e) => setCardHolder(e.target.value)}
                      placeholder="MARIA SILVA"
                      className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3 py-2 text-xs uppercase focus:outline-none focus:border-[#536895]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5A606B] mb-1">
                      4 últimos dígitos
                    </label>
                    <input
                      type="text"
                      maxLength={4}
                      value={cardDisplayLast4}
                      onChange={(e) =>
                        setCardDisplayLast4(e.target.value.replace(/\D/g, ''))
                      }
                      placeholder="4242"
                      className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#536895]"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-xs font-medium text-[#5A606B] mb-1">
                      Parcelamento
                    </label>
                    <select
                      value={installments}
                      onChange={(e) => setInstallments(Number(e.target.value))}
                      className="w-full rounded-xl border border-[#DBD6BE] bg-[#FAF9F5] px-3 py-2 text-xs focus:outline-none focus:border-[#536895]"
                    >
                      <option value={1}>
                        1x de {formatBRL(pricing.total)} sem juros
                      </option>
                      <option value={2}>
                        2x de {formatBRL(pricing.total / 2)} sem juros
                      </option>
                      <option value={3}>
                        3x de {formatBRL(pricing.total / 3)} sem juros
                      </option>
                    </select>
                  </div>
                </div>
              )}

              {paymentMethod === 'pix_demo' && (
                <div className="rounded-xl border border-[#E5E2D8] bg-[#FAF9F5] p-4 text-xs text-[#5A606B]">
                  Ao confirmar, o pagamento via PIX será processado para
                  liberação imediata do seu pedido.
                </div>
              )}

              {paymentMethod === 'boleto_demo' && (
                <div className="rounded-xl border border-[#E5E2D8] bg-[#FAF9F5] p-4 text-xs text-[#5A606B]">
                  Ao confirmar, seu pedido será registrado para pagamento via
                  boleto bancário.
                </div>
              )}
            </section>
          </div>

          {/* Coluna Direita: Revisão Final do Pedido */}
          <aside className="lg:col-span-5 rounded-2xl bg-white border border-[#E5E2D8] p-6 space-y-5 sticky top-6">
            <h2 className="text-lg font-semibold text-[#181A1F]">
              Revisão do pedido
            </h2>

            {/* Itens */}
            <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
              {items.map((item) => {
                const sizeSpec =
                  BAG_SIZES[item.configuration?.size] ?? BAG_SIZES.M;
                const priceInfo = getEcobagPromotionalPricing(item.unitPrice);
                const originalLineTotal = item.unitPrice * item.quantity;
                const effectiveLineTotal =
                  priceInfo.effectivePrice * item.quantity;
                return (
                  <div
                    key={item.id}
                    className="flex items-center gap-3 pb-3 border-b border-[#F2EFE4]"
                  >
                    {item.previewDataUrl ? (
                      <img
                        src={item.previewDataUrl}
                        alt={`Ecobag ${sizeSpec.name}`}
                        className="w-14 h-14 rounded-lg bg-[#F2EFE4] object-contain p-1 shrink-0"
                      />
                    ) : (
                      <div className="w-14 h-14 rounded-lg bg-[#F2EFE4] flex items-center justify-center shrink-0">
                        <ShoppingBag className="w-5 h-5 text-[#536895]" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      {priceInfo.promoActive && priceInfo.badgeLabel && (
                        <span className="inline-flex items-center px-1.5 py-0.5 mb-0.5 rounded bg-[#536895] text-white text-[9.5px] font-semibold">
                          {priceInfo.badgeLabel}
                        </span>
                      )}
                      <p className="text-xs font-semibold text-[#181A1F] truncate">
                        {sizeSpec.name}
                      </p>
                      <p className="text-[11px] text-[#5A606B]">
                        Qtd: {item.quantity} ×{' '}
                        {priceInfo.promoActive ? (
                          <>
                            <span className="line-through mr-1">
                              {formatBRL(priceInfo.originalPrice)}
                            </span>
                            <span className="font-semibold text-[#536895]">
                              {formatBRL(priceInfo.promotionalPrice)}
                            </span>
                          </>
                        ) : (
                          formatBRL(item.unitPrice)
                        )}
                      </p>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      {priceInfo.promoActive ? (
                        <>
                          <div className="text-[10px] text-[#5A606B] line-through">
                            {formatBRL(originalLineTotal)}
                          </div>
                          <div className="text-xs font-semibold text-[#536895]">
                            {formatBRL(effectiveLineTotal)}
                          </div>
                        </>
                      ) : (
                        <span className="text-xs font-semibold">
                          {formatBRL(originalLineTotal)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Cartão Fidelidade — Cupom de 20% disponível */}
            {availableLoyaltyCoupon && (
              <div className="rounded-xl border border-[#536895]/30 bg-[#FAF8F4] p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#536895]">
                    <Award className="w-4 h-4 shrink-0" />
                    <span>Cartão Fidelidade · Cupom de 20% liberado</span>
                  </div>
                </div>
                <p className="text-xs text-[#5A606B]">
                  Você completou 3 compras e desbloqueou o cupom{' '}
                  <strong className="font-mono text-[#181A1F]">
                    {availableLoyaltyCoupon.code}
                  </strong>{' '}
                  (uso único).
                </p>
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#181A1F] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={applyLoyaltyCoupon}
                    onChange={(e) => setApplyLoyaltyCoupon(e.target.checked)}
                    className="rounded accent-[#536895]"
                  />
                  <span>Aplicar cupom de 20% neste pedido</span>
                </label>
              </div>
            )}

            {/* Campanha Promoção Especial de Natal 2027 */}
            {pricing.christmasPromoApplied && (
              <div className="rounded-xl border border-[#536895]/30 bg-[#FAF8F4] p-4 space-y-1">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#536895]">
                  <Gift className="w-4 h-4 shrink-0" />
                  <span>15% OFF – Promoção de Natal</span>
                </div>
                <p className="text-xs text-[#181A1F]">
                  Desconto de 15% da Promoção Especial de Natal 2027 aplicado em todas as ecobags (01 a 24/12/2027).
                </p>
              </div>
            )}

            {/* Promoção de Primeira Compra (preservada intacta) */}
            {!pricing.loyaltyCouponApplied &&
              (pricing.isEligible ? (
                <div className="rounded-xl bg-[#536895]/8 border border-[#536895]/25 p-4 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#536895]">
                    <Gift className="w-4 h-4 shrink-0" />
                    <span>Sua primeira compra tem vantagens!</span>
                  </div>
                  <ul className="text-xs text-[#181A1F] space-y-1 pl-6 list-disc">
                    <li>Desconto de 5% aplicado.</li>
                  </ul>
                </div>
              ) : (
                <div className="rounded-xl bg-[#F2EFE4] p-3 text-xs text-[#5A606B]">
                  {pricing.reason}
                </div>
              ))}

            {/* 1. Subtotal, 2. Desconto, 3. Total final */}
            <div className="space-y-2.5 text-sm pt-1">
              <div className="flex justify-between">
                <span className="text-[#5A606B]">
                  1. Subtotal dos produtos
                </span>
                <span className="font-mono font-medium tabular-nums">
                  {formatBRL(pricing.subtotal)}
                </span>
              </div>

              {pricing.christmasPromoApplied &&
                (pricing.christmasDiscountAmount ?? 0) > 0 && (
                  <div className="flex justify-between">
                    <span className="text-[#5A606B]">
                      15% OFF – Promoção de Natal
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-[#536895]">
                      -{formatBRL(pricing.christmasDiscountAmount ?? 0)}
                    </span>
                  </div>
                )}

              {(() => {
                const extraDiscountAmount = pricing.loyaltyCouponApplied
                  ? pricing.loyaltyDiscountAmount ??
                    (pricing.christmasPromoApplied
                      ? 0
                      : pricing.discountAmount)
                  : pricing.isEligible
                    ? pricing.firstPurchaseDiscountAmount ??
                      (pricing.christmasPromoApplied
                        ? 0
                        : pricing.discountAmount)
                    : 0;
                return (
                  <div className="flex justify-between">
                    <span className="text-[#5A606B]">
                      {pricing.loyaltyCouponApplied
                        ? '2. Cupom fidelidade (-20%)'
                        : '2. Desconto de 5%'}
                    </span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        extraDiscountAmount > 0
                          ? 'text-[#536895]'
                          : 'text-[#5A606B]'
                      }`}
                    >
                      {extraDiscountAmount > 0
                        ? `-${formatBRL(extraDiscountAmount)}`
                        : formatBRL(0)}
                    </span>
                  </div>
                );
              })()}

              <div className="flex justify-between items-center gap-2">
                <span className="text-[#5A606B]">Frete</span>
                {pricing.freeShippingApplied ? (
                  <span className="font-semibold text-[#536895] text-right">
                    {pricing.shippingLabel || 'Frete grátis – Monte Alto/SP'}
                  </span>
                ) : pricing.shippingCalculated ? (
                  <span className="font-mono font-medium tabular-nums text-[#181A1F]">
                    {formatBRL(pricing.shippingFee)}
                  </span>
                ) : (
                  <span className="text-xs text-[#5A606B]">
                    Informe cidade e UF
                  </span>
                )}
              </div>

              <div className="pt-3 border-t border-[#E5E2D8] flex justify-between items-baseline">
                <span className="font-semibold text-[#181A1F]">
                  3. Total final
                </span>
                <span className="text-2xl font-semibold text-[#181A1F] font-mono tabular-nums">
                  {formatBRL(pricing.total)}
                </span>
              </div>
            </div>

            {formError && (
              <div
                role="alert"
                className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-700"
              >
                {formError}
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3.5 px-5 rounded-xl bg-[#536895] text-white text-sm font-semibold hover:bg-[#41547D] transition-colors inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-60"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>
                {isSubmitting ? 'Confirmando pedido...' : 'Confirmar pedido'}
              </span>
            </button>
          </aside>
        </form>
      </main>
    </div>
  );
};
