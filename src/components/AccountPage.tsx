import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Award,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  LogOut,
  MapPin,
  MessageSquareWarning,
  Package,
  PackageCheck,
  Paperclip,
  Plus,
  ShoppingBag,
  Star,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  BAG_SIZES,
  COMPLAINT_REASONS,
  formatBRL,
} from '../data/catalog';
import {
  ApiClientError,
  apiClient,
  isNocoNotConfiguredError,
} from '../services/apiClient';
import {
  formatCepMask,
  lookupCepByDigits,
  normalizeBrazilianUf,
  sanitizeCepDigits,
  VALID_BRAZILIAN_UFS,
} from '../services/cepService';
import {
  canCustomerConfirmDelivery,
  getOrderCurrentStatus,
} from '../services/erpService';
import {
  isMonteAltoFreeShippingAddress,
  MONTE_ALTO_FREE_SHIPPING_LABEL,
} from '../services/promotionService';
import { storageService } from '../services/storageService';
import {
  Address,
  ComplaintReason,
  ComplaintTicket,
  CustomerProfile,
  Order,
  OrderTimelineEntry,
} from '../types';
import { BrandLogo } from './BrandLogo';
import { LoyaltyCard } from './LoyaltyCard';

export type AccountTab =
  | 'profile'
  | 'addresses'
  | 'orders'
  | 'loyalty'
  | 'support';

interface AccountPageProps {
  customer: CustomerProfile | null;
  orders: Order[];
  complaints: ComplaintTicket[];
  initialTab?: AccountTab;
  highlightedOrderId?: string | null;
  onBackHome: () => void;
  onStartPersonalize: () => void;
  onCustomerChange: (customer: CustomerProfile | null) => void;
  onOrdersChange: () => void;
  onComplaintsChange: () => void;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Falha ao ler anexo'));
    reader.readAsDataURL(file);
  });
}

function formatDateBR(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('pt-BR');
}

function formatDateTimeBR(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const datePart = date.toLocaleDateString('pt-BR');
  const timePart = date.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${datePart} às ${timePart}`;
}

function cleanPaymentText(value?: string): string {
  if (!value) return '';
  return value
    .replace(/\s*\(Demonstrativo\)/gi, '')
    .replace(/\s*\(Demo\)/gi, '')
    .replace(/Pagamento Demonstrativo/gi, 'Pagamento confirmado')
    .trim();
}

function getItemPreviewUrl(order: Order, itemIndex: number): string {
  const item = order.items[itemIndex];
  const direct = item?.previewDataUrl?.trim();
  if (direct) return direct;
  const erpItem = order.erpPayload?.items?.[itemIndex];
  if (erpItem?.previewImageDataUrl?.trim()) {
    return erpItem.previewImageDataUrl.trim();
  }
  return '';
}

function summarizeOrderSizes(order: Order): string {
  if (!order.items.length) return 'Personalizada';
  const uniqueSizes = Array.from(
    new Set(order.items.map((item) => BAG_SIZES[item.configuration.size]?.name ?? item.configuration.size))
  );
  return uniqueSizes.join(', ');
}

function getOrderTotalQuantity(order: Order): number {
  return order.items.reduce((sum, item) => sum + Math.max(1, item.quantity), 0);
}

export const AccountPage: React.FC<AccountPageProps> = ({
  customer,
  orders,
  complaints,
  initialTab = 'orders',
  highlightedOrderId = null,
  onBackHome,
  onStartPersonalize,
  onCustomerChange,
  onOrdersChange,
  onComplaintsChange,
}) => {
  const [tab, setTab] = useState<AccountTab>(initialTab);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(
    highlightedOrderId ?? orders[0]?.id ?? null
  );

  // Selected timeline step for detail inspection
  const [inspectedStepNumber, setInspectedStepNumber] = useState<number | null>(
    null
  );
  const [mobileExpandedStep, setMobileExpandedStep] = useState<number | null>(
    null
  );

  const trackingSectionRef = useRef<HTMLDivElement | null>(null);
  const detailsSectionRef = useRef<HTMLDivElement | null>(null);

  // Quick login / register inside Account area if not signed in
  const [authEmail, setAuthEmail] = useState('');
  const [authName, setAuthName] = useState('');
  const [authPhone, setAuthPhone] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Profile edit
  const [editName, setEditName] = useState(customer?.name ?? '');
  const [editPhone, setEditPhone] = useState(customer?.phone ?? '');
  const [profileSaved, setProfileSaved] = useState(false);

  // New Address
  const [newLabel, setNewLabel] = useState('Casa');
  const [newCep, setNewCep] = useState('');
  const [newStreet, setNewStreet] = useState('');
  const [newNumber, setNewNumber] = useState('');
  const [newComplement, setNewComplement] = useState('');
  const [newNeighborhood, setNewNeighborhood] = useState('');
  const [newCity, setNewCity] = useState('');
  const [newState, setNewState] = useState('');
  const [newCepLookupState, setNewCepLookupState] = useState<
    'idle' | 'loading' | 'success' | 'not_found' | 'error'
  >('idle');
  const [newCepFeedback, setNewCepFeedback] = useState<string | null>(null);
  const [newAddressError, setNewAddressError] = useState<string | null>(null);
  const newLastQueriedCepRef = useRef('');
  const newCepAbortRef = useRef<AbortController | null>(null);
  const newCepDebounceRef = useRef<number | null>(null);
  const newCepInputRef = useRef<HTMLInputElement | null>(null);
  const newNumberInputRef = useRef<HTMLInputElement | null>(null);

  // Support / Complaint form
  const [ticketOrderCode, setTicketOrderCode] = useState(
    orders[0]?.code ?? ''
  );
  const [ticketReason, setTicketReason] =
    useState<ComplaintReason>('Defeito no produto');
  const [ticketDesc, setTicketDesc] = useState('');
  const [ticketFiles, setTicketFiles] = useState<
    Array<{ name: string; dataUrl: string }>
  >([]);
  const [ticketSuccess, setTicketSuccess] = useState(false);

  // Delivery confirmation and order review
  const [confirmDeliveryOrder, setConfirmDeliveryOrder] =
    useState<Order | null>(null);
  const [confirmingDeliveryBusy, setConfirmingDeliveryBusy] = useState(false);
  const [confirmDeliveryError, setConfirmDeliveryError] = useState<string | null>(
    null
  );
  const [reviewModalOrder, setReviewModalOrder] = useState<Order | null>(null);
  const [reviewStars, setReviewStars] = useState<number>(0);
  const [reviewHoverStars, setReviewHoverStars] = useState<number>(0);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewThankYou, setReviewThankYou] = useState<{
    orderId: string;
    orderCode: string;
    rating: number;
    comment?: string;
  } | null>(null);

  const selectedOrder =
    orders.find((o) => o.id === selectedOrderId) ?? orders[0] ?? null;

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (highlightedOrderId && orders.some((o) => o.id === highlightedOrderId)) {
      setSelectedOrderId(highlightedOrderId);
    } else {
      setSelectedOrderId((prev) =>
        prev && orders.some((o) => o.id === prev) ? prev : (orders[0]?.id ?? null)
      );
    }
  }, [customer?.id, highlightedOrderId, orders]);

  // Synchronize loyalty card state from NocoDB when viewing Account Area
  useEffect(() => {
    if (!customer?.id && !customer?.email) return;
    let cancelled = false;
    apiClient
      .getLoyalty(customer.id, customer.email)
      .then(({ loyalty }) => {
        if (cancelled) return;
        const currentSerialized = JSON.stringify(customer.loyalty ?? null);
        const nextSerialized = JSON.stringify(loyalty);
        if (currentSerialized !== nextSerialized) {
          const updated = storageService.upsertCustomer({
            ...customer,
            loyalty,
          });
          onCustomerChange(updated);
        }
      })
      .catch(() => {
        // Preserves cached loyalty if backend is unavailable
      });
    return () => {
      cancelled = true;
    };
    // Sync when customer identity or order count changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id, customer?.email, orders.length]);

  // Keep inspected step synced with current active step when changing selected order
  useEffect(() => {
    if (!selectedOrder) {
      setInspectedStepNumber(null);
      setMobileExpandedStep(null);
      return;
    }
    const totalSteps = Math.max(1, selectedOrder.timeline.length);
    const activeNum = Math.min(
      totalSteps,
      Math.max(1, selectedOrder.currentStepIndex + 1)
    );
    setInspectedStepNumber(activeNum);
    setMobileExpandedStep(activeNum);
  }, [selectedOrder?.id, selectedOrder?.currentStepIndex, selectedOrder?.timeline.length]);

  const scrollToSection = (target: 'tracking' | 'details') => {
    window.requestAnimationFrame(() => {
      const ref =
        target === 'tracking' ? trackingSectionRef : detailsSectionRef;
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleSelectAndFocusOrder = (
    orderId: string,
    target: 'tracking' | 'details'
  ) => {
    setSelectedOrderId(orderId);
    scrollToSection(target);
  };

  const handleQuickAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!authEmail.trim()) return;

    setAuthBusy(true);
    try {
      try {
        const res = await apiClient.loginByEmail(authEmail.trim());
        const synced = storageService.upsertCustomer(res.customer);
        storageService.mergeOrdersFromServer(res.orders);
        onOrdersChange();
        onCustomerChange(synced);
        setEditName(synced.name);
        setEditPhone(synced.phone);
        return;
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          if (!authName.trim() || !authPhone.trim()) {
            setAuthError(
              'E-mail não cadastrado ainda. Informe também nome e telefone para criar sua conta.'
            );
            return;
          }
          const createdRes = await apiClient.upsertCustomer({
            name: authName.trim(),
            email: authEmail.trim(),
            phone: authPhone.trim(),
            savedForFuture: true,
          });
          const synced = storageService.upsertCustomer(createdRes.customer);
          onCustomerChange(synced);
          setEditName(synced.name);
          setEditPhone(synced.phone);
          return;
        }
        if (!isNocoNotConfiguredError(err)) {
          setAuthError(
            err instanceof Error
              ? err.message
              : 'Não foi possível acessar sua conta no momento.'
          );
          return;
        }
      }

      const existing = storageService.findCustomerByEmail(authEmail);
      if (existing) {
        storageService.setActiveCustomer(existing.id);
        onCustomerChange(existing);
        setEditName(existing.name);
        setEditPhone(existing.phone);
        return;
      }

      if (!authName.trim() || !authPhone.trim()) {
        setAuthError(
          'E-mail não cadastrado ainda. Informe também nome e telefone para criar sua conta.'
        );
        return;
      }

      const created = storageService.upsertCustomer({
        id: `cust-${Date.now()}`,
        name: authName.trim(),
        email: authEmail.trim(),
        phone: authPhone.trim(),
        savedForFuture: true,
        hasUsedFirstPurchasePromo: false,
        addresses: [],
        createdAt: new Date().toISOString(),
      });
      onCustomerChange(created);
      setEditName(created.name);
      setEditPhone(created.phone);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customer) return;
    const nextName = editName.trim() || customer.name;
    const nextPhone = editPhone.trim() || customer.phone;

    try {
      const res = await apiClient.updateCustomer(customer.id, {
        name: nextName,
        phone: nextPhone,
      });
      const synced = storageService.upsertCustomer(res.customer);
      onCustomerChange(synced);
      setProfileSaved(true);
      window.setTimeout(() => setProfileSaved(false), 2200);
      return;
    } catch (err) {
      if (!isNocoNotConfiguredError(err)) {
        return;
      }
    }

    const updated = storageService.upsertCustomer({
      ...customer,
      name: nextName,
      phone: nextPhone,
    });
    onCustomerChange(updated);
    setProfileSaved(true);
    window.setTimeout(() => setProfileSaved(false), 2200);
  };

  useEffect(() => {
    return () => {
      if (newCepDebounceRef.current !== null) {
        window.clearTimeout(newCepDebounceRef.current);
      }
      newCepAbortRef.current?.abort();
    };
  }, []);

  const lookupNewAddressCep = async (rawCep: string) => {
    const digits = sanitizeCepDigits(rawCep);
    if (digits.length !== 8) return;

    if (newCepDebounceRef.current !== null) {
      window.clearTimeout(newCepDebounceRef.current);
      newCepDebounceRef.current = null;
    }

    newCepAbortRef.current?.abort();
    const controller = new AbortController();
    newCepAbortRef.current = controller;
    newLastQueriedCepRef.current = digits;

    setNewCepLookupState('loading');
    setNewCepFeedback(null);

    try {
      const result = await lookupCepByDigits(digits, controller.signal);
      if (controller.signal.aborted) return;

      if (result.status === 'success') {
        const resolved = result.data;
        setNewStreet(resolved.street || '');
        setNewNeighborhood(resolved.neighborhood || '');
        setNewCity(resolved.city || '');
        setNewState(normalizeBrazilianUf(resolved.state));
        setNewCepLookupState('success');
        if (!resolved.street && !resolved.neighborhood) {
          setNewCepFeedback(
            'CEP encontrado. Complete rua e bairro manualmente e informe o número.'
          );
        } else {
          setNewCepFeedback(null);
        }
        if (!newNumber.trim()) {
          window.requestAnimationFrame(() => {
            newNumberInputRef.current?.focus();
          });
        }
        return;
      }

      if (result.status === 'not_found') {
        setNewCepLookupState('not_found');
        setNewCepFeedback(result.message);
        return;
      }

      newLastQueriedCepRef.current = '';
      setNewCepLookupState('error');
      setNewCepFeedback(result.message);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      newLastQueriedCepRef.current = '';
      setNewCepLookupState('error');
      setNewCepFeedback(
        'Não foi possível consultar o CEP no momento. Você pode preencher o endereço manualmente.'
      );
    }
  };

  const handleNewCepChange = (
    rawValue: string,
    options?: { immediate?: boolean; isBackspace?: boolean }
  ) => {
    if (newCepDebounceRef.current !== null) {
      window.clearTimeout(newCepDebounceRef.current);
      newCepDebounceRef.current = null;
    }
    if (newAddressError) setNewAddressError(null);

    let digits = sanitizeCepDigits(rawValue);
    if (
      options?.isBackspace &&
      newCep.includes('-') &&
      !rawValue.includes('-') &&
      digits.length >= 5 &&
      digits === sanitizeCepDigits(newCep)
    ) {
      digits = digits.slice(0, 4) + digits.slice(5);
    }

    const masked = formatCepMask(digits);
    setNewCep(masked);

    if (digits.length < 8) {
      newCepAbortRef.current?.abort();
      newLastQueriedCepRef.current = '';
      setNewCepLookupState('idle');
      setNewCepFeedback(null);
      return;
    }

    if (digits !== newLastQueriedCepRef.current) {
      if (options?.immediate) {
        void lookupNewAddressCep(digits);
      } else {
        newCepDebounceRef.current = window.setTimeout(() => {
          newCepDebounceRef.current = null;
          void lookupNewAddressCep(digits);
        }, 120);
      }
    }
  };

  const handleAddAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewAddressError(null);
    if (!customer) return;

    if (newCepDebounceRef.current !== null) {
      window.clearTimeout(newCepDebounceRef.current);
      newCepDebounceRef.current = null;
    }

    const rawNewCepValue = newCepInputRef.current?.value ?? newCep;
    const cleanDigits = sanitizeCepDigits(rawNewCepValue);
    if (cleanDigits.length !== 8) {
      setNewAddressError('Informe um CEP válido com 8 dígitos (ex: 01310-100).');
      newCepInputRef.current?.focus();
      return;
    }

    const maskedNewCep = formatCepMask(cleanDigits);
    if (newCep !== maskedNewCep) {
      setNewCep(maskedNewCep);
    }

    let resolvedStreet = newStreet.trim();
    let resolvedNeighborhood = newNeighborhood.trim();
    let resolvedCity = newCity.trim();
    let normalizedUf = normalizeBrazilianUf(newState);

    const cepChangedWithoutLookup = newLastQueriedCepRef.current !== cleanDigits;
    if (
      newCepLookupState === 'loading' ||
      (newCepLookupState !== 'not_found' &&
        (cepChangedWithoutLookup ||
          !resolvedCity ||
          !VALID_BRAZILIAN_UFS.has(normalizedUf) ||
          !resolvedStreet))
    ) {
      newCepAbortRef.current?.abort();
      try {
        const cepRes = await lookupCepByDigits(cleanDigits);
        if (cepRes.status === 'success') {
          resolvedStreet =
            (cepChangedWithoutLookup
              ? cepRes.data.street.trim() || resolvedStreet
              : resolvedStreet || cepRes.data.street.trim());
          resolvedNeighborhood =
            (cepChangedWithoutLookup
              ? cepRes.data.neighborhood.trim() || resolvedNeighborhood
              : resolvedNeighborhood || cepRes.data.neighborhood.trim());
          resolvedCity =
            (cepChangedWithoutLookup
              ? cepRes.data.city.trim() || resolvedCity
              : resolvedCity || cepRes.data.city.trim());
          const fetchedUf = normalizeBrazilianUf(cepRes.data.state);
          normalizedUf =
            cepChangedWithoutLookup && VALID_BRAZILIAN_UFS.has(fetchedUf)
              ? fetchedUf
              : VALID_BRAZILIAN_UFS.has(normalizedUf)
                ? normalizedUf
                : fetchedUf;
          setNewStreet(resolvedStreet);
          setNewNeighborhood(resolvedNeighborhood);
          setNewCity(resolvedCity);
          setNewState(normalizedUf);
          setNewCepLookupState('success');
          newLastQueriedCepRef.current = cleanDigits;
        }
      } catch {
        // Mantém os dados preenchidos no formulário
      }
    }

    if (!VALID_BRAZILIAN_UFS.has(normalizedUf)) {
      setNewAddressError('Informe uma UF brasileira válida com 2 letras (ex: SP).');
      return;
    }
    if (!resolvedCity) {
      setNewAddressError('Informe a cidade do endereço.');
      return;
    }
    if (!resolvedStreet) {
      setNewAddressError('Informe a rua ou avenida do endereço.');
      return;
    }
    if (!newNumber.trim()) {
      setNewAddressError('Informe o número da residência.');
      newNumberInputRef.current?.focus();
      return;
    }

    const formattedCep = formatCepMask(cleanDigits);

    try {
      const res = await apiClient.createAddress({
        customerId: customer.id,
        customerEmail: customer.email,
        label: newLabel.trim() || 'Endereço',
        cep: formattedCep,
        street: resolvedStreet,
        number: newNumber.trim(),
        complement: newComplement.trim() || undefined,
        neighborhood: resolvedNeighborhood,
        city: resolvedCity,
        state: normalizedUf,
        isDefault: customer.addresses.length === 0,
      });
      const updated = storageService.saveCustomerAddress(
        customer.id,
        res.address
      );
      if (updated) onCustomerChange(updated);
    } catch (err) {
      if (!isNocoNotConfiguredError(err)) {
        setNewAddressError(
          err instanceof Error
            ? err.message
            : 'Não foi possível salvar o endereço no momento.'
        );
        return;
      }
      const addr: Address = {
        id: `addr-${Date.now()}`,
        label: newLabel.trim() || 'Endereço',
        cep: formattedCep,
        street: resolvedStreet,
        number: newNumber.trim(),
        complement: newComplement.trim() || undefined,
        neighborhood: resolvedNeighborhood,
        city: resolvedCity,
        state: normalizedUf,
        isDefault: customer.addresses.length === 0,
      };
      const updated = storageService.saveCustomerAddress(customer.id, addr);
      if (updated) onCustomerChange(updated);
    }

    setNewCep('');
    setNewStreet('');
    setNewNumber('');
    setNewComplement('');
    setNewNeighborhood('');
    setNewCity('');
    setNewState('');
    newLastQueriedCepRef.current = '';
    setNewCepLookupState('idle');
    setNewCepFeedback(null);
  };

  const handleDeleteAddress = async (addrId: string) => {
    if (!customer) return;
    try {
      await apiClient.deleteAddress(addrId);
    } catch (err) {
      if (!isNocoNotConfiguredError(err)) return;
    }
    const updated = storageService.deleteCustomerAddress(customer.id, addrId);
    if (updated) onCustomerChange(updated);
  };

  const handleConfirmDelivery = async (order: Order) => {
    setConfirmDeliveryError(null);
    setConfirmingDeliveryBusy(true);

    try {
      let updatedOrder: Order | null = null;
      let alreadyConfirmed = Boolean(order.deliveryConfirmation?.confirmed);

      try {
        const res = await apiClient.confirmDelivery(order.id, {
          customerId: customer?.id,
          customerEmail: customer?.email,
        });
        if (res.order) {
          updatedOrder = storageService.upsertOrderFromServer(res.order);
        } else {
          const synced = storageService.confirmOrderDelivery(
            order.id,
            res.deliveryConfirmation
          );
          updatedOrder = synced.order;
        }
      } catch (err) {
        if (!isNocoNotConfiguredError(err)) {
          setConfirmDeliveryError(
            err instanceof Error
              ? err.message
              : 'Não foi possível confirmar o recebimento no momento. Tente novamente.'
          );
          return;
        }
        const localResult = storageService.confirmOrderDelivery(order.id);
        updatedOrder = localResult.order;
        alreadyConfirmed = localResult.alreadyConfirmed;
      }

      setConfirmDeliveryOrder(null);
      setConfirmDeliveryError(null);

      if (updatedOrder && !alreadyConfirmed && !updatedOrder.review) {
        setReviewStars(0);
        setReviewHoverStars(0);
        setReviewComment('');
        setReviewError(null);
        setReviewThankYou(null);
        setReviewModalOrder(updatedOrder);
      }

      onOrdersChange();
    } finally {
      setConfirmingDeliveryBusy(false);
    }
  };

  const openOrderReview = (order: Order) => {
    if (!order.deliveryConfirmation?.confirmed || order.review) return;
    setReviewStars(0);
    setReviewHoverStars(0);
    setReviewComment('');
    setReviewError(null);
    setReviewThankYou(null);
    setReviewModalOrder(order);
  };

  const handleSubmitOrderReview = async (
    targetOrder: Order,
    e?: React.FormEvent
  ) => {
    if (e) e.preventDefault();
    setReviewError(null);

    if (!targetOrder.deliveryConfirmation?.confirmed) {
      setReviewError(
        'É necessário confirmar a entrega do pedido antes de enviar uma avaliação.'
      );
      return;
    }

    if (reviewStars < 1 || reviewStars > 5) {
      setReviewError('Selecione de 1 a 5 estrelas para avaliar seu pedido.');
      return;
    }

    setReviewSubmitting(true);
    const safeRating = reviewStars as 1 | 2 | 3 | 4 | 5;
    const trimmedComment = reviewComment.trim();

    try {
      const localResult = storageService.submitOrderReview(
        targetOrder.id,
        safeRating,
        trimmedComment
      );

      if (localResult.error && !localResult.review) {
        setReviewError(localResult.error);
        return;
      }

      try {
        await apiClient.submitOrderReview(targetOrder.id, {
          rating: safeRating,
          comment: trimmedComment || undefined,
          customerId: customer?.id,
          customerEmail: customer?.email,
        });
      } catch {
        // Mantém avaliação vinculada localmente quando offline
      }

      setReviewThankYou({
        orderId: targetOrder.id,
        orderCode: targetOrder.code,
        rating: safeRating,
        comment: trimmedComment || undefined,
      });
      setReviewStars(0);
      setReviewHoverStars(0);
      setReviewComment('');
      onOrdersChange();
    } finally {
      setReviewSubmitting(false);
    }
  };

  const handleAttachImages = async (files: FileList | null) => {
    if (!files) return;
    const list: Array<{ name: string; dataUrl: string }> = [];
    for (const file of Array.from(files).slice(0, 4)) {
      const dataUrl = await fileToDataUrl(file);
      list.push({ name: file.name, dataUrl });
    }
    setTicketFiles((prev) => [...prev, ...list].slice(0, 4));
  };

  const handleSubmitComplaint = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customer || !ticketDesc.trim()) return;
    const now = new Date().toISOString();
    storageService.createComplaint({
      id: `comp-${Date.now()}`,
      protocol: `ATD-${Math.floor(10000 + Math.random() * 89999)}`,
      customerId: customer.id,
      orderCode: ticketOrderCode || 'Sem pedido vinculado',
      reason: ticketReason,
      description: ticketDesc.trim(),
      attachments: ticketFiles,
      status: 'Solicitação recebida',
      updates: [
        {
          date: now,
          message:
            'Solicitação registrada com sucesso. Nossa equipe de qualidade analisará seu relato.',
        },
      ],
      createdAt: now,
    });
    setTicketDesc('');
    setTicketFiles([]);
    setTicketSuccess(true);
    onComplaintsChange();
    window.setTimeout(() => setTicketSuccess(false), 3000);
  };

  const accountTabs: Array<{
    id: AccountTab;
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'orders', label: 'Meus pedidos', Icon: Package },
    { id: 'loyalty', label: 'Meu Cartão Fidelidade', Icon: Award },
    { id: 'profile', label: 'Meu perfil', Icon: User },
    { id: 'addresses', label: 'Meus endereços', Icon: MapPin },
    {
      id: 'support',
      label: 'Atendimento e reclamações',
      Icon: MessageSquareWarning,
    },
  ];

  const renderTimelineStepDetails = (
    step: OrderTimelineEntry,
    currentStepNumber: number,
    isDeliveryConfirmed: boolean
  ) => {
    const isCurrent = !isDeliveryConfirmed && step.step === currentStepNumber;
    const stateLabel = isCurrent
      ? 'Etapa atual'
      : step.completed
        ? 'Concluída'
        : 'Aguardando';

    return (
      <div className="rounded-xl bg-[#FAF8F4] border border-[#DBD6BE]/70 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="space-y-0.5">
          <p className="font-semibold text-[#181A1F]">
            <span className="font-mono text-[#536895] mr-1.5">
              {String(step.step).padStart(2, '0')}.
            </span>
            {step.status}
          </p>
          {step.note && (
            <p className="text-[#5A606B]">{step.note}</p>
          )}
        </div>
        <div className="flex items-center gap-3 text-[#5A606B]">
          <span
            className={`font-medium ${
              step.completed || isCurrent ? 'text-[#536895]' : 'text-[#5A606B]'
            }`}
          >
            {stateLabel}
          </span>
          {step.completed && step.timestamp && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {formatDateTimeBR(step.timestamp)}
              </span>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen flex flex-col bg-white text-[#181A1F]">
      {/* Cabeçalho reorganizado */}
      <header className="w-full border-b border-[#DBD6BE]/70 bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
          <div className="flex items-center gap-3 sm:gap-5 min-w-0">
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5A606B] hover:text-[#536895] transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Início</span>
            </button>
            <span className="h-4 w-px bg-[#DBD6BE] shrink-0" aria-hidden="true" />
            <div className="shrink-0">
              <BrandLogo size="sm" />
            </div>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={onStartPersonalize}
              className="px-4 py-2 rounded-lg bg-[#536895] text-white text-xs sm:text-sm font-semibold hover:bg-[#41547D] transition-colors whitespace-nowrap shrink-0"
            >
              Nova ecobag
            </button>
            {customer && (
              <button
                type="button"
                onClick={() => {
                  storageService.setActiveCustomer(null);
                  onCustomerChange(null);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#DBD6BE] bg-white text-xs sm:text-sm font-medium text-[#5A606B] hover:text-[#181A1F] hover:border-[#536895]/50 transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sair</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {!customer ? (
          <div className="max-w-md mx-auto rounded-xl bg-white border border-[#DBD6BE] p-6 sm:p-8 space-y-5">
            <div className="space-y-1">
              <h1
                className="text-2xl font-semibold text-[#181A1F]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                Área do cliente
              </h1>
              <p className="text-sm text-[#5A606B]">
                Entre com seu e-mail ou crie um cadastro para acompanhar seus
                pedidos e endereços.
              </p>
            </div>

            <form onSubmit={handleQuickAuth} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-[#5A606B] mb-1">
                  E-mail *
                </label>
                <input
                  type="email"
                  required
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="cliente@exemplo.com"
                  className="w-full rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5A606B] mb-1">
                  Nome (se for novo cadastro)
                </label>
                <input
                  type="text"
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  placeholder="Maria Silva"
                  className="w-full rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5A606B] mb-1">
                  Telefone (se for novo cadastro)
                </label>
                <input
                  type="tel"
                  value={authPhone}
                  onChange={(e) => setAuthPhone(e.target.value)}
                  placeholder="(11) 99999-9999"
                  className="w-full rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                />
              </div>

              {authError && (
                <p className="text-xs text-red-700">{authError}</p>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="w-full py-2.5 rounded-lg bg-[#536895] text-white text-sm font-semibold hover:bg-[#41547D] transition-colors disabled:opacity-60"
              >
                {authBusy ? 'Acessando...' : 'Acessar área do cliente'}
              </button>
            </form>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
            {/* Menu de navegação da conta (compacto e responsivo) */}
            <aside className="lg:col-span-3 space-y-3">
              <div className="px-1">
                <p className="text-sm font-semibold text-[#181A1F] truncate">
                  {customer.name}
                </p>
                <p className="text-xs text-[#5A606B] truncate">
                  {customer.email}
                </p>
              </div>

              <nav
                aria-label="Navegação da conta"
                className="flex lg:flex-col gap-1 overflow-x-auto pb-1 lg:pb-0 border-b lg:border-b-0 border-[#DBD6BE]/60"
              >
                {accountTabs.map(({ id, label, Icon }) => {
                  const isActive = tab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setTab(id)}
                      className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs sm:text-sm transition-colors whitespace-nowrap shrink-0 text-left ${
                        isActive
                          ? 'bg-[#536895]/10 text-[#536895] font-semibold'
                          : 'text-[#5A606B] hover:text-[#181A1F] hover:bg-[#FAF8F4] font-medium'
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isActive ? 'text-[#536895]' : 'text-[#5A606B]'
                        }`}
                      />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </nav>
            </aside>

            {/* Conteúdo Principal */}
            <div className="lg:col-span-9 space-y-6">
              {tab === 'profile' && (
                <section className="rounded-xl bg-white border border-[#DBD6BE]/80 p-5 sm:p-6 space-y-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h1
                      className="text-xl font-semibold text-[#181A1F]"
                      style={{ fontFamily: 'var(--font-display)' }}
                    >
                      Meu perfil
                    </h1>
                    <span className="text-xs text-[#5A606B]">
                      {customer.hasUsedFirstPurchasePromo || orders.length > 0
                        ? 'Desconto de 1ª compra (5%) já utilizado'
                        : '5% de desconto disponível na 1ª compra'}
                    </span>
                  </div>

                  <form
                    onSubmit={handleSaveProfile}
                    className="grid grid-cols-1 sm:grid-cols-2 gap-4"
                  >
                    <div>
                      <label className="block text-xs font-medium text-[#5A606B] mb-1">
                        Nome completo
                      </label>
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#5A606B] mb-1">
                        Telefone
                      </label>
                      <input
                        type="tel"
                        value={editPhone}
                        onChange={(e) => setEditPhone(e.target.value)}
                        className="w-full rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-[#5A606B] mb-1">
                        E-mail
                      </label>
                      <input
                        type="email"
                        disabled
                        value={customer.email}
                        className="w-full rounded-lg border border-[#DBD6BE]/70 bg-[#FAF8F4] px-3.5 py-2.5 text-sm text-[#5A606B]"
                      />
                    </div>
                    <div className="sm:col-span-2 flex items-center gap-3">
                      <button
                        type="submit"
                        className="px-5 py-2.5 rounded-lg bg-[#536895] text-white text-xs sm:text-sm font-semibold hover:bg-[#41547D] transition-colors"
                      >
                        Salvar alterações
                      </button>
                      {profileSaved && (
                        <span className="text-xs font-medium text-[#536895]">
                          Perfil atualizado!
                        </span>
                      )}
                    </div>
                  </form>
                </section>
              )}

              {tab === 'addresses' && (
                <section className="space-y-6">
                  <div className="rounded-xl bg-white border border-[#DBD6BE]/80 p-5 sm:p-6 space-y-4">
                    <h1
                      className="text-xl font-semibold text-[#181A1F]"
                      style={{ fontFamily: 'var(--font-display)' }}
                    >
                      Meus endereços
                    </h1>
                    {customer.addresses.length === 0 ? (
                      <p className="text-sm text-[#5A606B]">
                        Nenhum endereço salvo ainda.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        {customer.addresses.map((addr) => (
                          <div
                            key={addr.id}
                            className="rounded-lg border border-[#DBD6BE]/70 bg-[#FAF8F4] p-4 flex justify-between gap-3"
                          >
                            <div className="text-xs space-y-1">
                              <p className="font-semibold text-[#181A1F]">
                                {addr.label}
                                {addr.isDefault ? ' · Padrão' : ''}
                              </p>
                              <p className="text-[#2D3139]">
                                {addr.street}, {addr.number}
                                {addr.complement ? ` (${addr.complement})` : ''}
                              </p>
                              <p className="text-[#5A606B]">
                                {addr.neighborhood} · {addr.city}/{addr.state}
                              </p>
                              <p className="font-mono text-[#5A606B]">
                                CEP {addr.cep}
                              </p>
                              {addr.reference && (
                                <p className="text-[#5A606B]">
                                  Ref.: {addr.reference}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => handleDeleteAddress(addr.id)}
                              className="p-1.5 h-fit rounded-lg text-[#5A606B] hover:text-red-700 hover:bg-white transition-colors"
                              aria-label="Excluir endereço"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <form
                    onSubmit={handleAddAddress}
                    noValidate
                    className="rounded-xl bg-white border border-[#DBD6BE]/80 p-5 sm:p-6 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-base font-semibold text-[#181A1F] flex items-center gap-2">
                        <Plus className="w-4 h-4 text-[#536895]" />
                        Adicionar novo endereço
                      </h2>
                      {newCepLookupState === 'loading' && (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#536895]">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Consultando CEP...</span>
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
                      <input
                        type="text"
                        value={newLabel}
                        onChange={(e) => setNewLabel(e.target.value)}
                        placeholder="Apelido (Casa, Trabalho)"
                        className="sm:col-span-2 rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3 py-2 text-xs focus:outline-none focus:border-[#536895]"
                      />
                      <div className="sm:col-span-2 relative">
                        <input
                          ref={newCepInputRef}
                          type="text"
                          name="cep"
                          autoComplete="postal-code"
                          inputMode="numeric"
                          required
                          value={newCep}
                          onChange={(e) => {
                            const native = e.nativeEvent as InputEvent | undefined;
                            handleNewCepChange(e.target.value, {
                              isBackspace:
                                native?.inputType === 'deleteContentBackward',
                            });
                          }}
                          onPaste={(e) => {
                            const pasted =
                              e.clipboardData?.getData('text') ?? '';
                            const pastedDigits = pasted.replace(/\D/g, '');
                            if (pastedDigits.length === 8) {
                              e.preventDefault();
                              handleNewCepChange(pastedDigits, {
                                immediate: true,
                              });
                            }
                          }}
                          onBlur={(e) => {
                            const digits = sanitizeCepDigits(e.target.value);
                            if (digits.length === 8) {
                              handleNewCepChange(digits, { immediate: true });
                            }
                          }}
                          placeholder="CEP * (00000-000)"
                          className="w-full rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3 py-2 pr-7 text-xs font-mono focus:outline-none focus:border-[#536895]"
                        />
                        {newCepLookupState === 'loading' && (
                          <Loader2
                            aria-hidden="true"
                            className="w-3.5 h-3.5 text-[#536895] animate-spin absolute right-2.5 top-1/2 -translate-y-1/2"
                          />
                        )}
                      </div>
                      <input
                        type="text"
                        name="state"
                        autoComplete="address-level1"
                        required
                        value={newState}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val.trim().length > 2) {
                            const normalized = normalizeBrazilianUf(val);
                            setNewState(
                              VALID_BRAZILIAN_UFS.has(normalized)
                                ? normalized
                                : val.toUpperCase()
                            );
                          } else {
                            setNewState(val.toUpperCase());
                          }
                        }}
                        onBlur={() =>
                          setNewState((prev) => normalizeBrazilianUf(prev))
                        }
                        placeholder="UF *"
                        className="sm:col-span-2 rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3 py-2 text-xs uppercase focus:outline-none focus:border-[#536895]"
                      />

                      {newCepFeedback && (
                        <div className="sm:col-span-6 -mt-1 flex flex-wrap items-center gap-2">
                          <p
                            role={
                              newCepLookupState === 'not_found' ? 'alert' : undefined
                            }
                            className={`text-xs ${
                              newCepLookupState === 'not_found'
                                ? 'text-red-700'
                                : 'text-[#5A606B]'
                            }`}
                          >
                            {newCepFeedback}
                          </p>
                          {newCepLookupState === 'error' &&
                            sanitizeCepDigits(newCep).length === 8 && (
                              <button
                                type="button"
                                onClick={() => void lookupNewAddressCep(newCep)}
                                className="text-xs font-semibold text-[#536895] hover:underline"
                              >
                                Tentar consultar novamente
                              </button>
                            )}
                        </div>
                      )}

                      <input
                        type="text"
                        required
                        value={newStreet}
                        onChange={(e) => setNewStreet(e.target.value)}
                        placeholder="Rua / Avenida *"
                        className="sm:col-span-4 rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3 py-2 text-xs focus:outline-none focus:border-[#536895]"
                      />
                      <input
                        ref={newNumberInputRef}
                        type="text"
                        required
                        value={newNumber}
                        onChange={(e) => setNewNumber(e.target.value)}
                        placeholder="Número *"
                        className="sm:col-span-2 rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3 py-2 text-xs focus:outline-none focus:border-[#536895]"
                      />
                      <input
                        type="text"
                        value={newComplement}
                        onChange={(e) => setNewComplement(e.target.value)}
                        placeholder="Complemento (opcional)"
                        className="sm:col-span-2 rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3 py-2 text-xs focus:outline-none focus:border-[#536895]"
                      />
                      <input
                        type="text"
                        name="neighborhood"
                        value={newNeighborhood}
                        onChange={(e) => setNewNeighborhood(e.target.value)}
                        placeholder="Bairro"
                        className="sm:col-span-2 rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3 py-2 text-xs focus:outline-none focus:border-[#536895]"
                      />
                      <input
                        type="text"
                        name="city"
                        autoComplete="address-level2"
                        required
                        value={newCity}
                        onChange={(e) => setNewCity(e.target.value)}
                        placeholder="Cidade *"
                        className="sm:col-span-2 rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3 py-2 text-xs focus:outline-none focus:border-[#536895]"
                      />
                    </div>
                    {newAddressError && (
                      <p className="text-xs text-red-700">{newAddressError}</p>
                    )}
                    <button
                      type="submit"
                      className="px-5 py-2.5 rounded-lg bg-[#536895] text-white text-xs sm:text-sm font-semibold hover:bg-[#41547D] transition-colors"
                    >
                      Salvar endereço
                    </button>
                  </form>
                </section>
              )}

              {tab === 'loyalty' && (
                <LoyaltyCard
                  customerId={customer.id}
                  customerName={customer.name}
                  loyalty={customer.loyalty}
                  onStartPersonalize={onStartPersonalize}
                />
              )}

              {tab === 'orders' && (
                <section className="space-y-6">
                  <LoyaltyCard
                    compact
                    customerId={customer.id}
                    customerName={customer.name}
                    loyalty={customer.loyalty}
                    onOpenFullCard={() => setTab('loyalty')}
                  />
                  {orders.length === 0 ? (
                    <div className="rounded-xl bg-white border border-[#DBD6BE]/80 p-10 text-center space-y-3">
                      <ShoppingBag className="w-8 h-8 text-[#536895] mx-auto" />
                      <h1 className="text-lg font-semibold text-[#181A1F]">
                        Você ainda não possui pedidos
                      </h1>
                      <p className="text-sm text-[#5A606B] max-w-md mx-auto">
                        Crie sua primeira ecobag no estúdio 3D para aproveitar
                        5% de desconto na primeira compra.
                      </p>
                      <button
                        type="button"
                        onClick={onStartPersonalize}
                        className="px-5 py-2.5 rounded-lg bg-[#536895] text-white text-xs sm:text-sm font-semibold hover:bg-[#41547D] transition-colors"
                      >
                        Personalizar agora
                      </button>
                    </div>
                  ) : (
                    <>
                      {/* 1. Lista limpa de pedidos */}
                      <div className="space-y-3">
                        <div className="flex items-baseline justify-between gap-2">
                          <h1
                            className="text-xl font-semibold text-[#181A1F]"
                            style={{ fontFamily: 'var(--font-display)' }}
                          >
                            Meus pedidos
                          </h1>
                          <span className="text-xs text-[#5A606B] tabular-nums">
                            {orders.length}{' '}
                            {orders.length === 1 ? 'pedido' : 'pedidos'}
                          </span>
                        </div>

                        <div className="rounded-xl bg-white border border-[#DBD6BE]/80 divide-y divide-[#DBD6BE]/50 overflow-hidden">
                          {orders.map((ord) => {
                            const active = selectedOrder?.id === ord.id;
                            const ordStatus = getOrderCurrentStatus(ord);
                            const previewUrl = getItemPreviewUrl(ord, 0);
                            const sizeSummary = summarizeOrderSizes(ord);
                            const totalQty = getOrderTotalQuantity(ord);

                            return (
                              <div
                                key={ord.id}
                                className={`p-4 sm:p-5 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                                  active ? 'bg-[#FAF8F4]' : 'bg-white'
                                }`}
                              >
                                <div className="flex items-center gap-4 min-w-0">
                                  <div className="w-16 h-16 sm:w-18 sm:h-18 rounded-lg bg-[#FAF8F4] border border-[#DBD6BE]/70 flex items-center justify-center shrink-0 overflow-hidden p-1.5">
                                    {previewUrl ? (
                                      <img
                                        src={previewUrl}
                                        alt={`Ecobag do pedido ${ord.code}`}
                                        referrerPolicy="no-referrer"
                                        className="w-full h-full object-contain"
                                      />
                                    ) : (
                                      <ShoppingBag className="w-6 h-6 text-[#536895]" />
                                    )}
                                  </div>

                                  <div className="min-w-0 space-y-1">
                                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm">
                                      <span className="font-semibold font-mono text-[#181A1F]">
                                        Pedido {ord.code}
                                      </span>
                                      <span
                                        className="text-[#DBD6BE]"
                                        aria-hidden="true"
                                      >
                                        ·
                                      </span>
                                      <span className="text-xs text-[#5A606B]">
                                        {formatDateBR(ord.createdAt)}
                                      </span>
                                      <span
                                        className="text-[#DBD6BE]"
                                        aria-hidden="true"
                                      >
                                        ·
                                      </span>
                                      <span className="text-xs font-semibold text-[#536895]">
                                        {ordStatus}
                                      </span>
                                    </div>

                                    <p className="text-xs text-[#5A606B] truncate">
                                      Tamanho: {sizeSummary}
                                      <span className="mx-1.5" aria-hidden="true">
                                        ·
                                      </span>
                                      Quantidade:{' '}
                                      <span className="tabular-nums">
                                        {totalQty}{' '}
                                        {totalQty === 1 ? 'unidade' : 'unidades'}
                                      </span>
                                      {ord.review && (
                                        <>
                                          <span
                                            className="mx-1.5"
                                            aria-hidden="true"
                                          >
                                            ·
                                          </span>
                                          <span className="text-[#536895] font-medium">
                                            Avaliado ({ord.review.rating}/5)
                                          </span>
                                        </>
                                      )}
                                    </p>

                                    <p className="text-sm font-semibold font-mono tabular-nums text-[#181A1F]">
                                      {formatBRL(ord.pricing.total)}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleSelectAndFocusOrder(
                                        ord.id,
                                        'tracking'
                                      )
                                    }
                                    className="px-3.5 py-2 rounded-lg bg-[#536895] text-white text-xs font-semibold hover:bg-[#41547D] transition-colors whitespace-nowrap"
                                  >
                                    Acompanhar pedido
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleSelectAndFocusOrder(
                                        ord.id,
                                        'details'
                                      )
                                    }
                                    className="px-3.5 py-2 rounded-lg border border-[#DBD6BE] bg-white text-xs font-medium text-[#181A1F] hover:border-[#536895] hover:text-[#536895] transition-colors whitespace-nowrap"
                                  >
                                    Visualizar detalhes
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* 2. Painel do pedido selecionado */}
                      {selectedOrder && (() => {
                        const currentStatus =
                          getOrderCurrentStatus(selectedOrder);
                        const isDeliveryConfirmed = Boolean(
                          selectedOrder.deliveryConfirmation?.confirmed
                        );
                        const canConfirmReceipt =
                          canCustomerConfirmDelivery(selectedOrder);
                        const totalSteps = Math.max(
                          1,
                          selectedOrder.timeline.length
                        );
                        const completedCount = selectedOrder.timeline.filter(
                          (s) => s.completed
                        ).length;
                        const currentStepNumber = Math.min(
                          totalSteps,
                          Math.max(1, selectedOrder.currentStepIndex + 1)
                        );
                        const progressPercent = Math.round(
                          (completedCount / totalSteps) * 100
                        );
                        const inspectedStep =
                          selectedOrder.timeline.find(
                            (s) => s.step === inspectedStepNumber
                          ) ??
                          selectedOrder.timeline[
                            Math.max(0, currentStepNumber - 1)
                          ];

                        const desktopRow = selectedOrder.timeline;

                        return (
                          <div className="rounded-xl bg-white border border-[#DBD6BE]/80 p-5 sm:p-6 space-y-8">
                            {/* Cabeçalho do pedido selecionado */}
                            <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-[#DBD6BE]/60">
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#5A606B]">
                                  <span className="text-base sm:text-lg font-semibold font-mono text-[#181A1F]">
                                    Pedido {selectedOrder.code}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    Compra em{' '}
                                    {formatDateBR(selectedOrder.createdAt)}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-semibold text-[#536895]">
                                    {currentStatus}
                                  </span>
                                </div>
                                {isDeliveryConfirmed &&
                                  selectedOrder.deliveryConfirmation
                                    ?.confirmedAt && (
                                    <p className="text-xs text-[#5A606B]">
                                      Recebimento confirmado em{' '}
                                      <span className="font-mono text-[#181A1F]">
                                        {formatDateTimeBR(
                                          selectedOrder.deliveryConfirmation
                                            .confirmedAt
                                        )}
                                      </span>
                                    </p>
                                  )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2.5">
                                {canConfirmReceipt && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeliveryError(null);
                                      setConfirmDeliveryOrder(selectedOrder);
                                    }}
                                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#536895] text-white text-xs sm:text-sm font-semibold hover:bg-[#41547D] transition-colors whitespace-nowrap"
                                  >
                                    <PackageCheck className="w-4 h-4" />
                                    <span>Confirmar recebimento</span>
                                  </button>
                                )}

                                {isDeliveryConfirmed && !selectedOrder.review && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openOrderReview(selectedOrder)
                                    }
                                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#536895] text-white text-xs sm:text-sm font-semibold hover:bg-[#41547D] transition-colors whitespace-nowrap"
                                  >
                                    <Star className="w-4 h-4" />
                                    <span>Avaliar pedido</span>
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Acompanhamento das 2 etapas em linha do tempo conectada */}
                            <div
                              ref={trackingSectionRef}
                              id="acompanhamento-pedido"
                              className="space-y-5 scroll-mt-6"
                            >
                              <div className="flex flex-wrap items-baseline justify-between gap-2">
                                <h2 className="text-base font-semibold text-[#181A1F]">
                                  Acompanhamento do pedido
                                </h2>
                                <span className="text-xs text-[#5A606B] tabular-nums">
                                  Etapa {completedCount} de {totalSteps} ·{' '}
                                  {currentStatus}
                                </span>
                              </div>

                              {/* Barra geral de progresso */}
                              <div
                                className="w-full h-1.5 rounded-full bg-[#FAF8F4] overflow-hidden border border-[#DBD6BE]/40"
                                role="progressbar"
                                aria-valuenow={progressPercent}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-label="Progresso do pedido"
                              >
                                <div
                                  className="h-full bg-[#536895] transition-all duration-300 rounded-full"
                                  style={{ width: `${progressPercent}%` }}
                                />
                              </div>

                              {/* Desktop / Tablet: Linha do tempo horizontal conectada */}
                              <div className="hidden md:block space-y-6 pt-1">
                                {[desktopRow].map((rowSteps, rowIdx) => (
                                  <div key={rowIdx} className="relative">
                                    <div
                                      className="grid gap-2"
                                      style={{
                                        gridTemplateColumns: `repeat(${rowSteps.length}, minmax(0, 1fr))`,
                                      }}
                                    >
                                      {rowSteps.map((step, idx) => {
                                        const isCurrent =
                                          !isDeliveryConfirmed &&
                                          step.step === currentStepNumber;
                                        const isInspected =
                                          inspectedStep?.step === step.step;
                                        const hasNext =
                                          idx < rowSteps.length - 1;
                                        const nextStepCompleted =
                                          hasNext &&
                                          rowSteps[idx + 1]?.completed;

                                          return (
                                            <div
                                              key={step.step}
                                              className="relative flex flex-col items-center text-center"
                                            >
                                              {/* Linha conectora horizontal */}
                                              {hasNext && (
                                                <div
                                                  aria-hidden="true"
                                                  className={`absolute top-4 left-1/2 w-full h-0.5 ${
                                                    step.completed &&
                                                    nextStepCompleted
                                                      ? 'bg-[#536895]'
                                                      : 'bg-[#DBD6BE]'
                                                  }`}
                                                />
                                              )}

                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setInspectedStepNumber(
                                                    step.step
                                                  )
                                                }
                                                className="relative z-10 flex flex-col items-center gap-2 group focus:outline-none"
                                              >
                                                <span
                                                  className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-mono font-semibold transition-all ${
                                                    isCurrent
                                                      ? 'bg-[#536895] text-white ring-4 ring-[#536895]/20'
                                                      : step.completed
                                                        ? 'bg-[#536895] text-white'
                                                        : 'bg-white border border-[#DBD6BE] text-[#5A606B] group-hover:border-[#536895]'
                                                  } ${
                                                    isInspected
                                                      ? 'outline outline-2 outline-offset-2 outline-[#536895]/40'
                                                      : ''
                                                  }`}
                                                >
                                                  {step.completed && !isCurrent ? (
                                                    <Check className="w-4 h-4" />
                                                  ) : (
                                                    String(step.step).padStart(
                                                      2,
                                                      '0'
                                                    )
                                                  )}
                                                </span>

                                                <span
                                                  className={`text-[11px] leading-tight max-w-[110px] ${
                                                    isCurrent || step.completed
                                                      ? 'font-semibold text-[#181A1F]'
                                                      : 'font-normal text-[#5A606B]'
                                                  }`}
                                                >
                                                  {step.status}
                                                </span>

                                                {step.completed &&
                                                  step.timestamp && (
                                                    <span className="text-[10px] font-mono text-[#5A606B]">
                                                      {formatDateBR(
                                                        step.timestamp
                                                      )}
                                                    </span>
                                                  )}
                                              </button>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  )
                                )}

                                {/* Detalhe da etapa selecionada */}
                                {inspectedStep &&
                                  renderTimelineStepDetails(
                                    inspectedStep,
                                    currentStepNumber,
                                    isDeliveryConfirmed
                                  )}
                              </div>

                              {/* Celular: Linha do tempo vertical conectada */}
                              <div className="md:hidden space-y-0">
                                {selectedOrder.timeline.map((step, idx) => {
                                  const isLast =
                                    idx === selectedOrder.timeline.length - 1;
                                  const isCurrent =
                                    !isDeliveryConfirmed &&
                                    step.step === currentStepNumber;
                                  const isOpen =
                                    mobileExpandedStep === step.step;

                                  return (
                                    <div
                                      key={step.step}
                                      className="relative flex gap-3.5 pb-4 last:pb-0"
                                    >
                                      {!isLast && (
                                        <span
                                          aria-hidden="true"
                                          className={`absolute left-3.5 top-7 bottom-0 w-0.5 -translate-x-1/2 ${
                                            step.completed &&
                                            selectedOrder.timeline[idx + 1]
                                              ?.completed
                                              ? 'bg-[#536895]'
                                              : 'bg-[#DBD6BE]'
                                          }`}
                                        />
                                      )}

                                      <span
                                        className={`relative z-10 w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-mono font-semibold shrink-0 ${
                                          isCurrent
                                            ? 'bg-[#536895] text-white ring-4 ring-[#536895]/20'
                                            : step.completed
                                              ? 'bg-[#536895] text-white'
                                              : 'bg-white border border-[#DBD6BE] text-[#5A606B]'
                                        }`}
                                      >
                                        {step.completed && !isCurrent ? (
                                          <Check className="w-3.5 h-3.5" />
                                        ) : (
                                          String(step.step).padStart(2, '0')
                                        )}
                                      </span>

                                      <div className="flex-1 min-w-0 pt-0.5">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setMobileExpandedStep(
                                              isOpen ? null : step.step
                                            )
                                          }
                                          className="w-full flex items-center justify-between gap-2 text-left"
                                        >
                                          <div className="min-w-0">
                                            <p
                                              className={`text-xs sm:text-sm ${
                                                isCurrent
                                                  ? 'font-semibold text-[#536895]'
                                                  : step.completed
                                                    ? 'font-semibold text-[#181A1F]'
                                                    : 'font-normal text-[#5A606B]'
                                              }`}
                                            >
                                              {step.status}
                                            </p>
                                            {step.completed && step.timestamp && (
                                              <p className="text-[11px] font-mono text-[#5A606B]">
                                                {formatDateTimeBR(
                                                  step.timestamp
                                                )}
                                              </p>
                                            )}
                                          </div>
                                          {isOpen ? (
                                            <ChevronUp className="w-4 h-4 text-[#5A606B] shrink-0" />
                                          ) : (
                                            <ChevronDown className="w-4 h-4 text-[#5A606B] shrink-0" />
                                          )}
                                        </button>

                                        {isOpen && (
                                          <div className="mt-2 rounded-lg bg-[#FAF8F4] border border-[#DBD6BE]/60 px-3 py-2 text-xs text-[#5A606B]">
                                            <p>
                                              Status:{' '}
                                              <strong className="text-[#181A1F]">
                                                {isCurrent
                                                  ? 'Etapa atual'
                                                  : step.completed
                                                    ? 'Concluída'
                                                    : 'Aguardando'}
                                              </strong>
                                            </p>
                                            {step.note && (
                                              <p className="mt-0.5">
                                                {step.note}
                                              </p>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>

                            {/* Avaliação do pedido (exclusiva após confirmação de entrega) */}
                            {isDeliveryConfirmed && (
                              <div className="rounded-xl bg-[#FAF8F4] border border-[#DBD6BE]/80 p-5 space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <h3 className="text-sm font-semibold text-[#181A1F] flex items-center gap-2">
                                    <Star className="w-4 h-4 text-[#536895] fill-[#536895]" />
                                    Avaliação do pedido {selectedOrder.code}
                                  </h3>
                                  {selectedOrder.review && (
                                    <span className="text-[11px] font-mono text-[#5A606B]">
                                      Enviada em{' '}
                                      {formatDateTimeBR(
                                        selectedOrder.review.submittedAt
                                      )}
                                    </span>
                                  )}
                                </div>

                                {selectedOrder.review ? (
                                  <div className="space-y-2.5">
                                    <div
                                      className="flex items-center gap-1"
                                      aria-label={`Nota ${selectedOrder.review.rating} de 5 estrelas`}
                                    >
                                      {[1, 2, 3, 4, 5].map((starValue) => (
                                        <Star
                                          key={starValue}
                                          className={`w-5 h-5 ${
                                            starValue <=
                                            selectedOrder.review!.rating
                                              ? 'text-[#536895] fill-[#536895]'
                                              : 'text-[#DBD6BE]'
                                          }`}
                                        />
                                      ))}
                                      <span className="ml-2 text-xs font-semibold text-[#181A1F]">
                                        {selectedOrder.review.rating} de 5
                                        estrelas
                                      </span>
                                    </div>

                                    {selectedOrder.review.comment && (
                                      <p className="text-xs text-[#2D3139] bg-white rounded-lg border border-[#DBD6BE]/70 p-3">
                                        &ldquo;{selectedOrder.review.comment}
                                        &rdquo;
                                      </p>
                                    )}

                                    <p className="text-xs font-medium text-[#536895]">
                                      Obrigada por avaliar sua experiência com a
                                      Inside Ecobag!
                                    </p>
                                  </div>
                                ) : (
                                  <form
                                    onSubmit={(e) =>
                                      handleSubmitOrderReview(selectedOrder, e)
                                    }
                                    className="space-y-3"
                                  >
                                    <p className="text-xs text-[#5A606B]">
                                      Como foi receber sua ecobag? Selecione de
                                      1 a 5 estrelas para avaliar sua
                                      experiência.
                                    </p>

                                    <div className="flex items-center gap-1.5">
                                      {[1, 2, 3, 4, 5].map((starValue) => {
                                        const active =
                                          starValue <=
                                          (reviewHoverStars || reviewStars);
                                        return (
                                          <button
                                            key={starValue}
                                            type="button"
                                            onMouseEnter={() =>
                                              setReviewHoverStars(starValue)
                                            }
                                            onMouseLeave={() =>
                                              setReviewHoverStars(0)
                                            }
                                            onClick={() =>
                                              setReviewStars(starValue)
                                            }
                                            aria-label={`${starValue} ${
                                              starValue === 1
                                                ? 'estrela'
                                                : 'estrelas'
                                            }`}
                                            className="p-1 rounded-lg transition-transform hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#536895]"
                                          >
                                            <Star
                                              className={`w-7 h-7 transition-colors ${
                                                active
                                                  ? 'text-[#536895] fill-[#536895]'
                                                  : 'text-[#DBD6BE] hover:text-[#536895]'
                                              }`}
                                            />
                                          </button>
                                        );
                                      })}
                                      {reviewStars > 0 && (
                                        <span className="ml-2 text-xs font-semibold text-[#181A1F]">
                                          {reviewStars} de 5 estrelas
                                        </span>
                                      )}
                                    </div>

                                    <div>
                                      <label className="block text-xs font-medium text-[#5A606B] mb-1">
                                        Comentário (opcional)
                                      </label>
                                      <textarea
                                        rows={2}
                                        value={reviewComment}
                                        onChange={(e) =>
                                          setReviewComment(e.target.value)
                                        }
                                        placeholder="Conte como foi sua experiência com a Inside Ecobag..."
                                        className="w-full rounded-lg border border-[#DBD6BE] bg-white px-3 py-2 text-xs focus:outline-none focus:border-[#536895]"
                                      />
                                    </div>

                                    {reviewError && (
                                      <p className="text-xs text-red-700">
                                        {reviewError}
                                      </p>
                                    )}

                                    <button
                                      type="submit"
                                      disabled={
                                        reviewSubmitting || reviewStars < 1
                                      }
                                      className="px-4 py-2 rounded-lg bg-[#536895] text-white text-xs font-semibold hover:bg-[#41547D] transition-colors disabled:opacity-50"
                                    >
                                      {reviewSubmitting
                                        ? 'Enviando avaliação...'
                                        : 'Enviar avaliação'}
                                    </button>
                                  </form>
                                )}
                              </div>
                            )}

                            {/* Detalhes do pedido: Produtos personalizados e Resumo financeiro */}
                            <div
                              ref={detailsSectionRef}
                              id="detalhes-pedido"
                              className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-6 border-t border-[#DBD6BE]/60 scroll-mt-6"
                            >
                              {/* Produtos personalizados */}
                              <div className="lg:col-span-7 space-y-3">
                                <h2 className="text-base font-semibold text-[#181A1F]">
                                  Produtos personalizados
                                </h2>

                                <div className="rounded-xl bg-[#FAF8F4] border border-[#DBD6BE]/70 divide-y divide-[#DBD6BE]/50">
                                  {selectedOrder.items.map((item, idx) => {
                                    const sizeSpec =
                                      BAG_SIZES[item.configuration?.size] ??
                                      BAG_SIZES.M;
                                    const itemPreview = getItemPreviewUrl(
                                      selectedOrder,
                                      idx
                                    );
                                    const itemTotal =
                                      item.unitPrice * item.quantity;

                                    return (
                                      <div
                                        key={item.id}
                                        className="p-4 flex items-center gap-4"
                                      >
                                        <div className="w-16 h-16 rounded-lg bg-white border border-[#DBD6BE]/70 flex items-center justify-center shrink-0 overflow-hidden p-1.5">
                                          {itemPreview ? (
                                            <img
                                              src={itemPreview}
                                              alt={`Ecobag personalizada ${sizeSpec.name}`}
                                              referrerPolicy="no-referrer"
                                              className="w-full h-full object-contain"
                                            />
                                          ) : (
                                            <ShoppingBag className="w-6 h-6 text-[#536895]" />
                                          )}
                                        </div>

                                        <div className="min-w-0 flex-1 space-y-1">
                                          <p className="text-sm font-semibold text-[#181A1F]">
                                            Ecobag Personalizada
                                          </p>
                                          <p className="text-xs text-[#5A606B]">
                                            Tamanho: {sizeSpec.name} (
                                            {sizeSpec.widthCm} ×{' '}
                                            {sizeSpec.heightCm} ×{' '}
                                            {sizeSpec.depthCm} cm)
                                          </p>
                                          <p className="text-xs text-[#5A606B] tabular-nums">
                                            Quantidade: {item.quantity} · Valor
                                            unitário:{' '}
                                            <span className="font-mono text-[#181A1F]">
                                              {formatBRL(item.unitPrice)}
                                            </span>
                                          </p>
                                        </div>

                                        <div className="text-right shrink-0">
                                          <p className="text-[11px] text-[#5A606B]">
                                            Total
                                          </p>
                                          <p className="text-sm font-semibold font-mono tabular-nums text-[#181A1F]">
                                            {formatBRL(itemTotal)}
                                          </p>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>

                              {/* Resumo financeiro */}
                              <div className="lg:col-span-5 space-y-3">
                                <h2 className="text-base font-semibold text-[#181A1F]">
                                  Resumo financeiro
                                </h2>

                                <div className="rounded-xl bg-[#FAF8F4] border border-[#DBD6BE]/70 p-4 sm:p-5 space-y-4 text-xs">
                                  <div className="space-y-1 pb-3 border-b border-[#DBD6BE]/60">
                                    <p className="font-semibold text-[#181A1F]">
                                      Endereço de entrega
                                    </p>
                                    <p className="text-[#5A606B] leading-relaxed">
                                      {selectedOrder.shippingAddress.street},{' '}
                                      {selectedOrder.shippingAddress.number}
                                      {selectedOrder.shippingAddress.complement
                                        ? ` · ${selectedOrder.shippingAddress.complement}`
                                        : ''}
                                      <br />
                                      {selectedOrder.shippingAddress.neighborhood}{' '}
                                      · {selectedOrder.shippingAddress.city}/
                                      {selectedOrder.shippingAddress.state} · CEP{' '}
                                      <span className="font-mono">
                                        {selectedOrder.shippingAddress.cep}
                                      </span>
                                      {selectedOrder.shippingAddress.reference && (
                                        <>
                                          <br />
                                          Ref.: {selectedOrder.shippingAddress.reference}
                                        </>
                                      )}
                                    </p>
                                  </div>

                                  <div className="space-y-1 pb-3 border-b border-[#DBD6BE]/60">
                                    <p className="font-semibold text-[#181A1F]">
                                      Pagamento
                                    </p>
                                    <p className="text-[#5A606B]">
                                      {cleanPaymentText(
                                        selectedOrder.payment.label
                                      )}{' '}
                                      ·{' '}
                                      <span className="text-[#536895] font-medium">
                                        {cleanPaymentText(
                                          selectedOrder.payment.status
                                        )}
                                      </span>
                                    </p>
                                  </div>

                                  <div className="space-y-2">
                                    <div className="flex justify-between">
                                      <span className="text-[#5A606B]">
                                        Subtotal dos produtos
                                      </span>
                                      <span className="font-mono tabular-nums text-[#181A1F]">
                                        {formatBRL(
                                          selectedOrder.pricing.subtotal
                                        )}
                                      </span>
                                    </div>

                                    {selectedOrder.pricing
                                      .christmasPromoApplied ? (
                                      <>
                                        {(selectedOrder.pricing
                                          .christmasDiscountAmount ?? 0) > 0 && (
                                          <div className="flex justify-between">
                                            <span className="text-[#5A606B]">
                                              15% OFF – Promoção de Natal
                                            </span>
                                            <span className="font-mono tabular-nums text-[#536895]">
                                              -
                                              {formatBRL(
                                                selectedOrder.pricing
                                                  .christmasDiscountAmount ?? 0
                                              )}
                                            </span>
                                          </div>
                                        )}
                                        {(() => {
                                          const extraDiscount = Math.max(
                                            0,
                                            Math.round(
                                              (selectedOrder.pricing
                                                .discountAmount -
                                                (selectedOrder.pricing
                                                  .christmasDiscountAmount ??
                                                  0)) *
                                                100
                                            ) / 100
                                          );
                                          if (extraDiscount <= 0) return null;
                                          return (
                                            <div className="flex justify-between">
                                              <span className="text-[#5A606B]">
                                                {selectedOrder.pricing
                                                  .loyaltyCouponApplied
                                                  ? `Cupom fidelidade (-20%${
                                                      selectedOrder.pricing
                                                        .loyaltyCouponCode
                                                        ? ` · ${selectedOrder.pricing.loyaltyCouponCode}`
                                                        : ''
                                                    })`
                                                  : 'Desconto 1ª compra (-5%)'}
                                              </span>
                                              <span className="font-mono tabular-nums text-[#536895]">
                                                -{formatBRL(extraDiscount)}
                                              </span>
                                            </div>
                                          );
                                        })()}
                                      </>
                                    ) : (
                                      <div className="flex justify-between">
                                        <span className="text-[#5A606B]">
                                          {selectedOrder.pricing
                                            .loyaltyCouponApplied
                                            ? `Cupom fidelidade (-20%${
                                                selectedOrder.pricing
                                                  .loyaltyCouponCode
                                                  ? ` · ${selectedOrder.pricing.loyaltyCouponCode}`
                                                  : ''
                                              })`
                                            : 'Desconto aplicado'}
                                        </span>
                                        <span className="font-mono tabular-nums text-[#536895]">
                                          {selectedOrder.pricing
                                            .discountAmount > 0
                                            ? `-${formatBRL(selectedOrder.pricing.discountAmount)}`
                                            : formatBRL(0)}
                                        </span>
                                      </div>
                                    )}

                                    {(() => {
                                      const fee =
                                        selectedOrder.pricing.shippingFee ?? 0;
                                      const isFreeMonteAlto =
                                        selectedOrder.pricing
                                          .freeShippingApplied ??
                                        (fee === 0 &&
                                          isMonteAltoFreeShippingAddress(
                                            selectedOrder.shippingAddress
                                          ));

                                      if (!isFreeMonteAlto && fee <= 0) {
                                        return null;
                                      }

                                      return (
                                        <div className="flex justify-between items-center gap-2">
                                          <span className="text-[#5A606B]">
                                            Frete
                                          </span>
                                          {isFreeMonteAlto ? (
                                            <span className="font-semibold text-[#536895] text-right">
                                              {selectedOrder.pricing
                                                .shippingLabel ||
                                                MONTE_ALTO_FREE_SHIPPING_LABEL}
                                            </span>
                                          ) : (
                                            <span className="font-mono tabular-nums text-[#181A1F]">
                                              {formatBRL(fee)}
                                            </span>
                                          )}
                                        </div>
                                      );
                                    })()}

                                    <div className="flex justify-between items-baseline pt-2.5 border-t border-[#DBD6BE]/70">
                                      <span className="text-sm font-semibold text-[#181A1F]">
                                        Total pago
                                      </span>
                                      <span className="text-base font-semibold font-mono tabular-nums text-[#536895]">
                                        {formatBRL(selectedOrder.pricing.total)}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </>
                  )}
                </section>
              )}

              {tab === 'support' && (
                <section className="space-y-6">
                  <form
                    onSubmit={handleSubmitComplaint}
                    className="rounded-xl bg-white border border-[#DBD6BE]/80 p-5 sm:p-6 space-y-4"
                  >
                    <div>
                      <h1
                        className="text-xl font-semibold text-[#181A1F]"
                        style={{ fontFamily: 'var(--font-display)' }}
                      >
                        Atendimento e reclamações
                      </h1>
                      <p className="text-xs text-[#5A606B] mt-0.5">
                        Registre solicitações sobre seu pedido e anexe fotos
                        para agilizar a análise.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-[#5A606B] mb-1">
                          Pedido relacionado
                        </label>
                        <select
                          value={ticketOrderCode}
                          onChange={(e) => setTicketOrderCode(e.target.value)}
                          className="w-full rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3 py-2.5 text-xs focus:outline-none focus:border-[#536895]"
                        >
                          {orders.length === 0 ? (
                            <option value="Atendimento geral">
                              Atendimento geral
                            </option>
                          ) : (
                            orders.map((o) => (
                              <option key={o.id} value={o.code}>
                                Pedido {o.code} ({formatBRL(o.pricing.total)})
                              </option>
                            ))
                          )}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-[#5A606B] mb-1">
                          Motivo da solicitação
                        </label>
                        <select
                          value={ticketReason}
                          onChange={(e) =>
                            setTicketReason(e.target.value as ComplaintReason)
                          }
                          className="w-full rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3 py-2.5 text-xs focus:outline-none focus:border-[#536895]"
                        >
                          {COMPLAINT_REASONS.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[#5A606B] mb-1">
                        Descrição do problema *
                      </label>
                      <textarea
                        rows={4}
                        required
                        value={ticketDesc}
                        onChange={(e) => setTicketDesc(e.target.value)}
                        placeholder="Descreva o ocorrido com detalhes..."
                        className="w-full rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                      />
                    </div>

                    <div className="space-y-2">
                      <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-dashed border-[#536895] bg-[#536895]/6 text-xs font-semibold text-[#536895] cursor-pointer hover:bg-[#536895]/10 transition-colors">
                        <Paperclip className="w-3.5 h-3.5" />
                        Anexar imagens (até 4 fotos)
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            handleAttachImages(e.target.files);
                            e.target.value = '';
                          }}
                        />
                      </label>

                      {ticketFiles.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {ticketFiles.map((f, idx) => (
                            <div
                              key={idx}
                              className="relative w-16 h-16 rounded-lg border border-[#DBD6BE] overflow-hidden bg-[#FAF8F4]"
                            >
                              <img
                                src={f.dataUrl}
                                alt={f.name}
                                className="w-full h-full object-cover"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setTicketFiles((prev) =>
                                    prev.filter((_, i) => i !== idx)
                                  )
                                }
                                className="absolute top-0.5 right-0.5 bg-white/90 rounded-full p-0.5 text-red-700"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        type="submit"
                        className="px-5 py-2.5 rounded-lg bg-[#536895] text-white text-xs sm:text-sm font-semibold hover:bg-[#41547D] transition-colors"
                      >
                        Enviar solicitação
                      </button>
                      {ticketSuccess && (
                        <span className="text-xs font-medium text-[#536895]">
                          Solicitação registrada! Acompanhe o andamento abaixo.
                        </span>
                      )}
                    </div>
                  </form>

                  <div className="rounded-xl bg-white border border-[#DBD6BE]/80 p-5 sm:p-6 space-y-4">
                    <h2 className="text-base font-semibold text-[#181A1F]">
                      Andamento das solicitações ({complaints.length})
                    </h2>
                    {complaints.length === 0 ? (
                      <p className="text-xs text-[#5A606B]">
                        Nenhuma solicitação registrada até o momento.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {complaints.map((t) => (
                          <div
                            key={t.id}
                            className="rounded-lg border border-[#DBD6BE]/70 bg-[#FAF8F4] p-4 space-y-2"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-semibold font-mono text-[#181A1F]">
                                {t.protocol} · {t.orderCode}
                              </span>
                              <span className="text-xs font-semibold text-[#536895]">
                                {t.status}
                              </span>
                            </div>
                            <p className="text-xs font-medium text-[#2D3139]">
                              Motivo: {t.reason}
                            </p>
                            <p className="text-xs text-[#5A606B]">
                              {t.description}
                            </p>
                            {t.attachments.length > 0 && (
                              <div className="flex gap-2 pt-1">
                                {t.attachments.map((att, i) => (
                                  <img
                                    key={i}
                                    src={att.dataUrl}
                                    alt={att.name}
                                    className="w-12 h-12 rounded-lg object-cover border border-[#DBD6BE]"
                                  />
                                ))}
                              </div>
                            )}
                            <div className="pt-2 border-t border-[#DBD6BE]/60 text-[11px] text-[#5A606B]">
                              {t.updates[0]?.message}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Modal de confirmação de recebimento do pedido */}
      {confirmDeliveryOrder && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-delivery-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div className="w-full max-w-md rounded-xl bg-white border border-[#DBD6BE] p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-[#536895]/10 text-[#536895] flex items-center justify-center shrink-0">
                  <PackageCheck className="w-5 h-5" />
                </div>
                <h3
                  id="confirm-delivery-title"
                  className="text-base font-semibold text-[#181A1F]"
                >
                  Confirmar recebimento
                </h3>
              </div>
              <button
                type="button"
                disabled={confirmingDeliveryBusy}
                onClick={() => {
                  setConfirmDeliveryError(null);
                  setConfirmDeliveryOrder(null);
                }}
                aria-label="Fechar confirmação"
                className="p-1 rounded-lg text-[#5A606B] hover:bg-[#FAF8F4] disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 text-sm text-[#2D3139]">
              <p>
                Você já recebeu o pedido{' '}
                <strong className="font-mono text-[#181A1F]">
                  {confirmDeliveryOrder.code}
                </strong>
                ?
              </p>
              <p className="text-xs text-[#5A606B]">
                Ao confirmar, o status será atualizado para{' '}
                <strong>Pedido entregue</strong> e ficará registrado com data e
                horário no sistema.
              </p>
            </div>

            {confirmDeliveryError && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {confirmDeliveryError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={confirmingDeliveryBusy}
                onClick={() => {
                  setConfirmDeliveryError(null);
                  setConfirmDeliveryOrder(null);
                }}
                className="px-4 py-2 rounded-lg border border-[#DBD6BE] bg-white text-xs font-medium text-[#5A606B] hover:text-[#181A1F] disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={confirmingDeliveryBusy}
                onClick={() => handleConfirmDelivery(confirmDeliveryOrder)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#536895] text-white text-xs font-semibold hover:bg-[#41547D] transition-colors disabled:opacity-60"
              >
                {confirmingDeliveryBusy && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                )}
                <span>
                  {confirmingDeliveryBusy
                    ? 'Confirmando...'
                    : 'Confirmar recebimento'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tela de avaliação do pedido (exibida após confirmar entrega) */}
      {reviewModalOrder && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="order-review-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div className="w-full max-w-md rounded-xl bg-white border border-[#DBD6BE] p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-[#536895]/10 text-[#536895] flex items-center justify-center shrink-0">
                  <Star className="w-5 h-5 fill-[#536895]" />
                </div>
                <div>
                  <h3
                    id="order-review-title"
                    className="text-base font-semibold text-[#181A1F]"
                  >
                    Avalie seu pedido
                  </h3>
                  <p className="text-xs text-[#5A606B] font-mono">
                    Pedido {reviewModalOrder.code}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReviewModalOrder(null)}
                aria-label="Fechar avaliação"
                className="p-1 rounded-lg text-[#5A606B] hover:bg-[#FAF8F4]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {reviewThankYou?.orderId === reviewModalOrder.id ? (
              <div className="space-y-4 py-2 text-center">
                <div className="w-12 h-12 rounded-xl bg-[#536895]/10 text-[#536895] flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div className="space-y-1.5">
                  <h4 className="text-base font-semibold text-[#181A1F]">
                    Obrigada por avaliar sua experiência com a Inside Ecobag!
                  </h4>
                  <p className="text-xs text-[#5A606B]">
                    Sua nota de{' '}
                    <strong>{reviewThankYou.rating} de 5 estrelas</strong> foi
                    vinculada ao pedido{' '}
                    <span className="font-mono font-semibold text-[#181A1F]">
                      {reviewThankYou.orderCode}
                    </span>
                    .
                  </p>
                </div>
                <div className="flex justify-center gap-1">
                  {[1, 2, 3, 4, 5].map((starValue) => (
                    <Star
                      key={starValue}
                      className={`w-6 h-6 ${
                        starValue <= reviewThankYou.rating
                          ? 'text-[#536895] fill-[#536895]'
                          : 'text-[#DBD6BE]'
                      }`}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setReviewModalOrder(null)}
                  className="w-full py-2.5 rounded-lg bg-[#536895] text-white text-xs font-semibold hover:bg-[#41547D] transition-colors"
                >
                  Concluir
                </button>
              </div>
            ) : (
              <form
                onSubmit={(e) => handleSubmitOrderReview(reviewModalOrder, e)}
                className="space-y-4"
              >
                <div className="space-y-2">
                  <p className="text-sm text-[#2D3139]">
                    Como foi sua experiência com a Inside Ecobag?
                  </p>
                  <div className="flex items-center justify-center gap-2 py-2">
                    {[1, 2, 3, 4, 5].map((starValue) => {
                      const active =
                        starValue <= (reviewHoverStars || reviewStars);
                      return (
                        <button
                          key={starValue}
                          type="button"
                          onMouseEnter={() => setReviewHoverStars(starValue)}
                          onMouseLeave={() => setReviewHoverStars(0)}
                          onClick={() => setReviewStars(starValue)}
                          aria-label={`${starValue} ${
                            starValue === 1 ? 'estrela' : 'estrelas'
                          }`}
                          className="p-1.5 rounded-lg transition-transform hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#536895]"
                        >
                          <Star
                            className={`w-8 h-8 transition-colors ${
                              active
                                ? 'text-[#536895] fill-[#536895]'
                                : 'text-[#DBD6BE] hover:text-[#536895]'
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-center text-xs font-medium text-[#5A606B]">
                    {reviewStars > 0
                      ? `${reviewStars} de 5 ${
                          reviewStars === 1 ? 'estrela' : 'estrelas'
                        }`
                      : 'Toque nas estrelas para escolher sua nota'}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#5A606B] mb-1">
                    Comentário (opcional)
                  </label>
                  <textarea
                    rows={3}
                    value={reviewComment}
                    onChange={(e) => setReviewComment(e.target.value)}
                    placeholder="Escreva um comentário sobre a sua ecobag ou atendimento..."
                    className="w-full rounded-lg border border-[#DBD6BE] bg-[#FAF8F4] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#536895]"
                  />
                </div>

                {reviewError && (
                  <p className="text-xs text-red-700">{reviewError}</p>
                )}

                <div className="flex items-center justify-end gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setReviewModalOrder(null)}
                    className="px-4 py-2 rounded-lg border border-[#DBD6BE] bg-white text-xs font-medium text-[#5A606B] hover:text-[#181A1F]"
                  >
                    Agora não
                  </button>
                  <button
                    type="submit"
                    disabled={reviewSubmitting || reviewStars < 1}
                    className="px-5 py-2.5 rounded-lg bg-[#536895] text-white text-xs font-semibold hover:bg-[#41547D] transition-colors disabled:opacity-50"
                  >
                    {reviewSubmitting ? 'Enviando...' : 'Enviar avaliação'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
