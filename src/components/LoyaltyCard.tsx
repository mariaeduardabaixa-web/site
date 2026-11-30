import React, { useState } from 'react';
import {
  Award,
  Check,
  Copy,
  Gift,
  ShoppingBag,
  Sparkles,
} from 'lucide-react';
import { createInitialLoyaltyState } from '../services/loyaltyService';
import { LoyaltyCoupon, LoyaltyState } from '../types';

interface LoyaltyCardProps {
  customerId: string;
  customerName: string;
  loyalty?: LoyaltyState | null;
  onStartPersonalize?: () => void;
  compact?: boolean;
  onOpenFullCard?: () => void;
}

function formatDateBR(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('pt-BR');
}

export const LoyaltyCard: React.FC<LoyaltyCardProps> = ({
  customerId,
  customerName,
  loyalty,
  onStartPersonalize,
  compact = false,
  onOpenFullCard,
}) => {
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const state: LoyaltyState =
    loyalty && loyalty.activeCard
      ? loyalty
      : createInitialLoyaltyState(customerId);

  const activeCard = state.activeCard;
  const stampsCount = Math.min(3, activeCard.stamps.length);
  const isCardComplete =
    stampsCount >= 3 || activeCard.status === 'completo';
  const availableCoupon: LoyaltyCoupon | null =
    state.availableCoupon && state.availableCoupon.status === 'available'
      ? state.availableCoupon
      : state.coupons.find((c) => c.status === 'available') ?? null;

  const progressText =
    stampsCount === 0
      ? '0 de 3 compras'
      : stampsCount === 1
        ? '1 de 3 compras'
        : stampsCount === 2
          ? '2 de 3 compras'
          : '3 de 3 compras — cartão completo';

  const handleCopyCoupon = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(null), 2200);
    } catch {
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(null), 2200);
    }
  };

  if (compact) {
    return (
      <div className="rounded-xl border border-[#DBD6BE] bg-[#FAF8F4] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-[#536895] text-white flex items-center justify-center shrink-0">
            <Award className="w-5 h-5" />
          </div>
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold text-[#181A1F]">
                Meu Cartão Fidelidade
              </p>
              <span className="text-xs font-semibold font-mono tabular-nums text-[#536895]">
                {progressText}
              </span>
            </div>
            <p className="text-xs text-[#5A606B]">
              {availableCoupon
                ? `Cupom de 20% liberado: ${availableCoupon.code} (use na próxima compra)`
                : `Complete 3 compras confirmadas para ganhar 20% de desconto na próxima ecobag.`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="flex items-center gap-1.5" aria-label={progressText}>
            {[1, 2, 3].map((slot) => {
              const filled = slot <= stampsCount;
              return (
                <span
                  key={slot}
                  className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-mono font-semibold border transition-colors ${
                    filled
                      ? 'bg-[#536895] border-[#536895] text-white'
                      : 'bg-white border-dashed border-[#DBD6BE] text-[#5A606B]'
                  }`}
                >
                  {filled ? <Check className="w-3.5 h-3.5" /> : `0${slot}`}
                </span>
              );
            })}
          </div>
          {onOpenFullCard && (
            <button
              type="button"
              onClick={onOpenFullCard}
              className="px-3.5 py-2 rounded-lg border border-[#DBD6BE] bg-white text-xs font-semibold text-[#536895] hover:border-[#536895] transition-colors whitespace-nowrap"
            >
              Ver cartão
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <section className="space-y-6">
      {/* Cabeçalho da seção */}
      <div className="rounded-xl bg-white border border-[#DBD6BE]/80 p-5 sm:p-7 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1
              className="text-xl sm:text-2xl font-semibold text-[#181A1F]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Meu Cartão Fidelidade
            </h1>
            <p className="text-xs sm:text-sm text-[#5A606B] mt-1">
              A cada pedido confirmado de ecobag, um selo é preenchido
              automaticamente. Com 3 selos, você desbloqueia 20% de desconto.
            </p>
          </div>
          <div className="text-right font-mono text-xs text-[#5A606B]">
            <p className="font-semibold text-[#536895]">
              Cartão #{String(activeCard.cycleNumber).padStart(2, '0')}
            </p>
            <p className="tabular-nums">{activeCard.cardId}</p>
          </div>
        </div>

        {/* Cartão Digital Visual Inside Ecobag */}
        <div className="relative overflow-hidden rounded-2xl border border-[#536895]/25 bg-gradient-to-br from-[#536895] via-[#4B5F8A] to-[#3B4C71] text-white p-6 sm:p-8 shadow-sm">
          {/* Detalhe orgânico sutil em branco/pérola */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-14 -top-14 w-56 h-56 rounded-full bg-white/[0.06]"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -left-10 -bottom-16 w-44 h-44 rounded-full bg-[#DBD6BE]/[0.08]"
          />

          <div className="relative z-10 space-y-6">
            {/* Topo do cartão */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/15 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-white/12 border border-white/20 flex items-center justify-center shrink-0">
                  <img
                    src="/assets/inside-ecobag-flor.png"
                    alt="Inside Ecobag"
                    className="w-7 h-7 object-contain brightness-0 invert"
                  />
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-[0.16em] text-white/75 font-semibold">
                    Inside Ecobag · Programa Fidelidade
                  </p>
                  <p
                    className="text-lg sm:text-xl font-semibold text-white leading-tight"
                    style={{ fontFamily: 'var(--font-display)' }}
                  >
                    {customerName}
                  </p>
                </div>
              </div>

              <div className="text-left sm:text-right">
                <p className="text-[11px] uppercase tracking-[0.12em] text-white/75">
                  Progresso atual
                </p>
                <p className="text-sm sm:text-base font-semibold font-mono tabular-nums text-white">
                  {progressText}
                </p>
              </div>
            </div>

            {/* 3 Espaços de Selos */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 sm:gap-4">
              {[1, 2, 3].map((slotNumber) => {
                const stamp = activeCard.stamps[slotNumber - 1];
                const isFilled = Boolean(stamp);

                return (
                  <div
                    key={slotNumber}
                    className={`rounded-xl p-4 sm:p-5 transition-all flex flex-col justify-between min-h-[144px] ${
                      isFilled
                        ? 'bg-white text-[#181A1F] border border-white shadow-sm animate-stamp-pop'
                        : 'bg-white/[0.08] text-white border border-dashed border-white/35'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-[11px] font-mono font-semibold uppercase tracking-wider ${
                          isFilled ? 'text-[#536895]' : 'text-white/75'
                        }`}
                      >
                        Selo 0{slotNumber}
                      </span>

                      {isFilled ? (
                        <span className="w-7 h-7 rounded-full bg-[#536895] text-white flex items-center justify-center">
                          <Check className="w-4 h-4" />
                        </span>
                      ) : (
                        <span className="w-7 h-7 rounded-full border border-dashed border-white/40 flex items-center justify-center text-white/60">
                          <ShoppingBag className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </div>

                    {isFilled ? (
                      <div className="space-y-1 pt-3">
                        <p className="text-xs font-semibold text-[#181A1F]">
                          Compra validada
                        </p>
                        <p className="text-xs font-mono font-semibold text-[#536895]">
                          Pedido {stamp.orderCode}
                        </p>
                        <p className="text-[11px] font-mono text-[#5A606B] tabular-nums">
                          {formatDateBR(stamp.stampedAt)}
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-1 pt-3">
                        <p className="text-xs font-medium text-white/90">
                          {slotNumber === 3
                            ? '3ª compra libera 20%'
                            : 'Espaço disponível'}
                        </p>
                        <p className="text-[11px] text-white/70 leading-snug">
                          Preenchido automaticamente após confirmação da compra
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Rodapé do cartão / Barra de progresso */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-white/85">
                <span>
                  {isCardComplete
                    ? 'Cartão completo — recompensa de 20% desbloqueada'
                    : `Falta${3 - stampsCount === 1 ? '' : 'm'} ${
                        3 - stampsCount
                      } compra${
                        3 - stampsCount === 1 ? '' : 's'
                      } para desbloquear 20% de desconto`}
                </span>
                <span className="font-mono tabular-nums font-semibold">
                  {stampsCount}/3
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full bg-white rounded-full transition-all duration-500"
                  style={{ width: `${Math.round((stampsCount / 3) * 100)}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Destaque do Cupom de 20% liberado quando o cartão é completado */}
        {availableCoupon && (
          <div className="rounded-xl border border-[#536895]/30 bg-[#FAF8F4] p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-5">
            <div className="space-y-2 min-w-0">
              <div className="flex items-center gap-2 text-[#536895]">
                <Gift className="w-5 h-5 shrink-0" />
                <span className="text-xs font-semibold uppercase tracking-wider">
                  Benefício desbloqueado · Uso único
                </span>
              </div>
              <h2
                className="text-lg sm:text-xl font-semibold text-[#181A1F]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                Cupom exclusivo de 20% de desconto disponível
              </h2>
              <p className="text-xs sm:text-sm text-[#5A606B] max-w-2xl">
                Você completou 3 compras na Inside Ecobag. Selecione este cupom na
                finalização do seu próximo pedido para aplicar 20% de desconto.
                Após o uso, um novo cartão fidelidade começará automaticamente em
                0 de 3.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row md:flex-col items-stretch sm:items-center md:items-end gap-2.5 shrink-0">
              <div className="flex items-center gap-2 rounded-lg border border-[#536895]/30 bg-white px-3.5 py-2">
                <Sparkles className="w-4 h-4 text-[#536895] shrink-0" />
                <span className="font-mono text-sm font-semibold text-[#181A1F] tracking-wide">
                  {availableCoupon.code}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopyCoupon(availableCoupon.code)}
                  className="ml-1 inline-flex items-center gap-1 text-xs font-semibold text-[#536895] hover:text-[#41547D]"
                  aria-label="Copiar código do cupom"
                >
                  {copiedCode === availableCoupon.code ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Copiado</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copiar</span>
                    </>
                  )}
                </button>
              </div>

              {onStartPersonalize && (
                <button
                  type="button"
                  onClick={onStartPersonalize}
                  className="px-4 py-2.5 rounded-lg bg-[#536895] text-white text-xs sm:text-sm font-semibold hover:bg-[#41547D] transition-colors whitespace-nowrap"
                >
                  Usar 20% na próxima compra
                </button>
              )}
            </div>
          </div>
        )}

        {/* Regras claras do programa */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 text-xs text-[#5A606B]">
          <div className="rounded-lg bg-[#FAF8F4] border border-[#DBD6BE]/70 p-3.5 space-y-1">
            <p className="font-semibold text-[#181A1F]">1. Registro automático</p>
            <p>
              Cada compra válida e paga contabiliza 1 selo automaticamente após a
              confirmação do pedido.
            </p>
          </div>
          <div className="rounded-lg bg-[#FAF8F4] border border-[#DBD6BE]/70 p-3.5 space-y-1">
            <p className="font-semibold text-[#181A1F]">2. Pedidos cancelados</p>
            <p>
              Pedidos cancelados, não pagos ou incompletos nunca geram selos de
              fidelidade.
            </p>
          </div>
          <div className="rounded-lg bg-[#FAF8F4] border border-[#DBD6BE]/70 p-3.5 space-y-1">
            <p className="font-semibold text-[#181A1F]">3. Renovação contínua</p>
            <p>
              Ao resgatar o cupom de 20% em uma compra, um novo cartão de 3
              espaços inicia automaticamente.
            </p>
          </div>
        </div>
      </div>

      {/* Histórico de selos, cartões anteriores e cupons */}
      {(state.completedCards.length > 0 || state.coupons.length > 0) && (
        <div className="rounded-xl bg-white border border-[#DBD6BE]/80 p-5 sm:p-6 space-y-4">
          <h2 className="text-base font-semibold text-[#181A1F]">
            Histórico do programa fidelidade
          </h2>

          <div className="divide-y divide-[#DBD6BE]/50 border border-[#DBD6BE]/70 rounded-xl overflow-hidden">
            {state.coupons
              .slice()
              .reverse()
              .map((coupon) => (
                <div
                  key={coupon.code}
                  className="p-4 bg-[#FAF8F4] flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-0.5">
                    <p className="font-semibold font-mono text-[#181A1F]">
                      {coupon.code} · 20% de desconto
                    </p>
                    <p className="text-[#5A606B]">
                      Cartão #{String(coupon.cycleNumber).padStart(2, '0')} ·
                      Emitido em {formatDateBR(coupon.issuedAt)}
                      {coupon.usedAt && coupon.usedOrderCode
                        ? ` · Utilizado no pedido ${coupon.usedOrderCode} em ${formatDateBR(coupon.usedAt)}`
                        : ''}
                    </p>
                  </div>
                  <span
                    className={`font-semibold ${
                      coupon.status === 'available'
                        ? 'text-[#536895]'
                        : 'text-[#5A606B]'
                    }`}
                  >
                    {coupon.status === 'available'
                      ? 'Disponível para uso'
                      : 'Utilizado'}
                  </span>
                </div>
              ))}

            {state.completedCards
              .slice()
              .reverse()
              .map((card) => (
                <div
                  key={card.cardId}
                  className="p-4 bg-white flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-0.5">
                    <p className="font-semibold text-[#181A1F]">
                      Cartão #{String(card.cycleNumber).padStart(2, '0')} ({card.cardId})
                    </p>
                    <p className="text-[#5A606B]">
                      Pedidos:{' '}
                      {card.stamps.map((s) => s.orderCode).join(', ')}
                    </p>
                  </div>
                  <span className="font-medium text-[#5A606B]">
                    Benefício resgatado
                  </span>
                </div>
              ))}
          </div>
        </div>
      )}
    </section>
  );
};
