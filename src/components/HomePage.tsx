import React, { useState } from 'react';
import { ArrowRight, Gift, ShoppingBag, User } from 'lucide-react';
import {
  CHRISTMAS_2027_BADGE_LABEL,
  hasChristmas2027PromoEnded,
} from '../services/promotionService';
import { BrandLogo } from './BrandLogo';

interface HomePageProps {
  cartCount: number;
  hasCustomer: boolean;
  onStartPersonalize: () => void;
  onOpenCart: () => void;
  onOpenAccount: () => void;
}

export const HomePage: React.FC<HomePageProps> = ({
  cartCount,
  onStartPersonalize,
  onOpenCart,
  onOpenAccount,
}) => {
  const [bagImageError, setBagImageError] = useState(false);
  const showChristmasBanner = !hasChristmas2027PromoEnded();

  return (
    <div className="min-h-screen flex flex-col bg-white text-[#536895] overflow-x-hidden">
      {/* Cabeçalho horizontal minimalista em branco e azul */}
      <header className="relative z-20 w-full bg-white border-b border-[#536895]/15">
        <div className="w-full max-w-[1320px] mx-auto px-4 sm:px-8 lg:px-12 h-16 sm:h-20 flex items-center justify-between gap-4 sm:gap-8">
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            aria-label="Inside Ecobag — Página inicial"
            className="inline-flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#536895] rounded-lg shrink-0"
          >
            <img
              src="/assets/inside-ecobag-logo.png"
              alt="Inside Ecobag"
              draggable={false}
              className="h-9 sm:h-11 w-auto object-contain select-none pointer-events-none"
            />
          </button>

          <nav
            aria-label="Acesso rápido"
            className="flex items-center gap-3 sm:gap-6 shrink-0"
          >
            <button
              type="button"
              onClick={onOpenAccount}
              className="inline-flex items-center gap-2 py-2 px-1.5 text-xs sm:text-sm font-medium text-[#536895] hover:text-[#3A4B70] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#536895] rounded-md"
            >
              <User className="w-4 h-4 text-[#536895] shrink-0" strokeWidth={1.75} />
              <span>Área do cliente</span>
            </button>

            <span
              aria-hidden="true"
              className="h-4 w-px bg-[#536895]/20 shrink-0"
            />

            <button
              type="button"
              onClick={onOpenCart}
              className="inline-flex items-center gap-2 py-2 px-1.5 text-xs sm:text-sm font-medium text-[#536895] hover:text-[#3A4B70] transition-colors whitespace-nowrap shrink-0 tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#536895] rounded-md"
            >
              <ShoppingBag
                className="w-4 h-4 text-[#536895] shrink-0"
                strokeWidth={1.75}
              />
              <span>Carrinho{cartCount > 0 ? ` (${cartCount})` : ''}</span>
            </button>
          </nav>
        </div>
      </header>

      {/* Banner Promoção Especial de Natal 2027 (removido automaticamente após 24/12/2027) */}
      {showChristmasBanner && (
        <section
          aria-label="Promoção Especial de Natal 2027"
          className="relative z-10 w-full bg-[#FAF8F4] border-b border-[#DBD6BE]/80"
        >
          <div className="w-full max-w-[1320px] mx-auto px-4 sm:px-8 lg:px-12 py-4 sm:py-5">
            <div className="rounded-2xl bg-white border border-[#DBD6BE] px-5 py-4 sm:px-7 sm:py-5 shadow-[0_8px_24px_-14px_rgba(83,104,149,0.28)] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
              <div className="flex items-start gap-3.5 sm:gap-4">
                <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-[#536895]/10 border border-[#536895]/20 text-[#536895] flex items-center justify-center shrink-0 mt-0.5">
                  <Gift className="w-5 h-5" strokeWidth={1.85} />
                </div>
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[#536895] text-white text-[11px] font-semibold tracking-wide">
                      {CHRISTMAS_2027_BADGE_LABEL}
                    </span>
                    <h2 className="font-display text-lg sm:text-xl font-bold text-[#181A1F] leading-snug">
                      Natal com mais significado!
                    </h2>
                  </div>
                  <p className="text-sm text-[#2D3139] leading-relaxed">
                    Surpreenda quem você ama com uma ecobag personalizada e aproveite 15% de desconto.
                  </p>
                  <p className="text-xs sm:text-[13px] font-semibold text-[#536895]">
                    Promoção válida de 01 a 24 de dezembro de 2027.
                  </p>
                </div>
              </div>

              <div className="shrink-0">
                <button
                  type="button"
                  onClick={onStartPersonalize}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[#536895] hover:bg-[#41547D] active:bg-[#37486B] text-white text-xs sm:text-sm font-semibold tracking-wide transition-colors whitespace-nowrap shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#536895]"
                >
                  <span>Aproveitar promoção</span>
                  <ArrowRight className="w-4 h-4" strokeWidth={2} />
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Seção Principal — Hero em duas colunas com formas orgânicas em azul (#536895) e branco (#FFFFFF) */}
      <main className="relative flex-1 flex items-center bg-white overflow-hidden">
        {/* Forma orgânica azul no canto superior esquerdo */}
        <svg
          aria-hidden="true"
          viewBox="0 0 420 340"
          fill="none"
          className="pointer-events-none select-none absolute -top-4 -left-8 w-44 sm:w-64 lg:w-80 xl:w-[340px] h-auto z-0"
        >
          <path
            d="M0 0H330C295 48 250 76 196 108C124 150 68 205 24 290C14 310 6 326 0 338V0Z"
            fill="#536895"
          />
          <path
            d="M0 0H210C186 40 152 68 108 98C62 128 28 164 0 212V0Z"
            fill="#FFFFFF"
            fillOpacity="0.1"
          />
        </svg>

        {/* Curva decorativa discreta azul e contraste branco no canto inferior esquerdo */}
        <svg
          aria-hidden="true"
          viewBox="0 0 520 220"
          fill="none"
          className="pointer-events-none select-none absolute bottom-0 left-0 w-56 sm:w-80 lg:w-[440px] h-auto z-0"
        >
          <path
            d="M0 78C78 74 148 112 224 146C296 178 378 202 478 220H0V78Z"
            fill="#536895"
            fillOpacity="0.08"
          />
          <path
            d="M0 112C88 112 162 152 246 184C302 205 362 216 420 220"
            stroke="#536895"
            strokeOpacity="0.22"
            strokeWidth="1.5"
          />
        </svg>

        <div className="relative z-10 w-full max-w-[1320px] mx-auto px-6 sm:px-8 lg:px-12 py-12 sm:py-16 lg:py-14">
          <div className="grid grid-cols-1 lg:grid-cols-12 items-center gap-12 lg:gap-8">
            {/* Coluna esquerda — Logo maior, título editorial, texto e botão PERSONALIZE */}
            <div className="lg:col-span-6 flex flex-col items-center text-center">
              <div className="mb-6 sm:mb-7">
                <BrandLogo size="lg" className="justify-center" />
              </div>

              <h1 className="font-display text-[#536895] text-[2rem] sm:text-[2.6rem] lg:text-[2.85rem] xl:text-[3.15rem] leading-[1.14] tracking-[-0.015em] font-medium max-w-[540px] text-balance">
                Crie uma ecobag
                <br className="hidden sm:inline" /> que tenha a{' '}
                <strong className="font-bold">sua identidade.</strong>
              </h1>

              <p className="mt-5 sm:mt-6 max-w-[490px] text-[15px] sm:text-[16.5px] leading-[1.68] text-[#536895] font-normal">
                Ecobags em algodão de alta gramatura, desenvolvidas para unir
                personalidade, qualidade e durabilidade. Escolha os detalhes e
                transforme sua ideia em uma peça única em nosso estúdio de
                personalização 3D.
              </p>

              <div className="mt-8 sm:mt-9">
                <button
                  type="button"
                  onClick={onStartPersonalize}
                  className="group inline-flex items-center justify-center gap-3 px-9 py-4 rounded-full bg-[#536895] hover:bg-[#41547D] active:bg-[#37486B] text-white text-sm sm:text-[15px] font-semibold tracking-[0.06em] shadow-[0_12px_26px_-10px_rgba(83,104,149,0.65)] hover:shadow-[0_16px_30px_-10px_rgba(83,104,149,0.75)] hover:-translate-y-0.5 transition-all duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#536895]"
                >
                  <span>PERSONALIZE</span>
                  <ArrowRight
                    className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-1"
                    strokeWidth={2}
                  />
                </button>
              </div>
            </div>

            {/* Coluna direita — Ecobag realista em destaque com forma orgânica azul e curvas */}
            <div className="lg:col-span-6 relative flex items-center justify-center pt-2 lg:pt-0">
              <div className="relative w-full max-w-[360px] sm:max-w-[440px] lg:max-w-[540px] aspect-[4/4.3] flex items-center justify-center">
                {/* Formas orgânicas, curvas e linhas decorativas em azul e branco ao fundo */}
                <svg
                  aria-hidden="true"
                  viewBox="0 0 600 620"
                  fill="none"
                  className="pointer-events-none select-none absolute inset-0 w-full h-full z-0"
                >
                  {/* Arco decorativo amplo em azul suave */}
                  <path
                    d="M120 600C38 510 18 378 76 266C140 142 292 64 470 54C520 51 564 56 596 66"
                    stroke="#536895"
                    strokeOpacity="0.24"
                    strokeWidth="2"
                  />

                  {/* Forma orgânica branca interna para profundidade */}
                  <ellipse
                    cx="326"
                    cy="345"
                    rx="230"
                    ry="198"
                    transform="rotate(-14 326 345)"
                    fill="#FFFFFF"
                  />

                  {/* Grande forma orgânica azul (#536895) atrás da ecobag */}
                  <path
                    d="M116 392C92 310 132 222 214 176C296 130 412 128 486 184C554 236 574 334 532 414C488 498 378 552 276 538C188 526 136 460 116 392Z"
                    fill="#536895"
                  />

                  {/* Forma branca sutil em contraste na borda inferior direita */}
                  <path
                    d="M412 522C478 490 528 432 546 364C558 434 522 512 444 550C406 568 370 562 412 522Z"
                    fill="#FFFFFF"
                    fillOpacity="0.16"
                  />

                  {/* Três traços decorativos delicados no topo esquerdo da ecobag */}
                  <line
                    x1="154"
                    y1="118"
                    x2="178"
                    y2="146"
                    stroke="#536895"
                    strokeWidth="5.5"
                    strokeLinecap="round"
                  />
                  <line
                    x1="196"
                    y1="100"
                    x2="202"
                    y2="136"
                    stroke="#536895"
                    strokeWidth="5.5"
                    strokeLinecap="round"
                  />
                  <line
                    x1="126"
                    y1="158"
                    x2="160"
                    y2="170"
                    stroke="#536895"
                    strokeWidth="5.5"
                    strokeLinecap="round"
                  />
                </svg>

                {/* Ecobag realista de algodão cru com logo original aplicada */}
                {!bagImageError ? (
                  <img
                    src="/assets/hero-ecobag.png"
                    alt="Ecobag de algodão cru da Inside Ecobag com logotipo estampado na parte frontal"
                    draggable={false}
                    referrerPolicy="no-referrer"
                    onError={() => setBagImageError(true)}
                    className="relative z-10 w-[76%] sm:w-[78%] h-auto max-h-[500px] object-contain select-none drop-shadow-[0_24px_34px_rgba(24,26,31,0.18)]"
                  />
                ) : (
                  <div className="relative z-10 w-[74%] aspect-[3/4] rounded-2xl bg-white border border-[#536895]/20 shadow-lg flex flex-col items-center justify-center p-8 text-center">
                    <BrandLogo size="md" />
                    <p className="mt-4 text-sm text-[#536895]">
                      Ecobag em algodão natural de alta gramatura
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
