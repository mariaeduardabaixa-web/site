import React, { useState } from 'react';
import { ArrowRight, Gift, ShoppingBag, User } from 'lucide-react';
import natalEcobagIllustration from '../assets/images/natal_ecobag_presente_1796644804010.jpg';
import { hasChristmas2027PromoEnded } from '../services/promotionService';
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
  const [christmasImageError, setChristmasImageError] = useState(false);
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
          className="relative z-10 w-full bg-gradient-to-b from-[#FAF8F4] via-[#FBF9F3] to-white border-b border-[#E3DCC9]"
        >
          <div className="w-full max-w-[1320px] mx-auto px-4 sm:px-8 lg:px-12 py-5 sm:py-6">
            <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#FFFFFF] via-[#FCFBF7] to-[#F6F1E4] border border-[#DDD4BC] shadow-[0_18px_42px_-26px_rgba(83,104,149,0.32)]">
              {/* Cordão delicado de luzes natalinas e estrelas em dourado no topo */}
              <svg
                aria-hidden="true"
                viewBox="0 0 1200 72"
                fill="none"
                preserveAspectRatio="none"
                className="pointer-events-none select-none absolute top-0 inset-x-0 w-full h-14 sm:h-16 z-0 opacity-90"
              >
                <path
                  d="M-10 8 C150 42, 310 42, 460 14 C610 -6, 760 44, 920 18 C1040 0, 1130 28, 1210 10"
                  stroke="#C8A24A"
                  strokeOpacity="0.34"
                  strokeWidth="1.25"
                />
                <circle cx="96" cy="27" r="3" fill="#E8C76B" fillOpacity="0.85" />
                <circle cx="96" cy="27" r="7" fill="#E8C76B" fillOpacity="0.18" />
                <circle cx="235" cy="36" r="2.6" fill="#D4AF5A" fillOpacity="0.75" />
                <circle cx="382" cy="24" r="3.2" fill="#E8C76B" fillOpacity="0.9" />
                <circle cx="382" cy="24" r="7.5" fill="#E8C76B" fillOpacity="0.2" />
                <circle cx="564" cy="11" r="2.5" fill="#C8A24A" fillOpacity="0.7" />
                <circle cx="718" cy="27" r="3" fill="#E8C76B" fillOpacity="0.85" />
                <circle cx="718" cy="27" r="7" fill="#E8C76B" fillOpacity="0.18" />
                <circle cx="884" cy="21" r="2.6" fill="#D4AF5A" fillOpacity="0.75" />
                <circle cx="1055" cy="14" r="3" fill="#E8C76B" fillOpacity="0.85" />
              </svg>

              {/* Ramo botânico de pinheiro, estrelas douradas e pequenas frutas vermelhas no canto inferior esquerdo */}
              <svg
                aria-hidden="true"
                viewBox="0 0 220 120"
                fill="none"
                className="pointer-events-none select-none hidden sm:block absolute -bottom-2 -left-2 w-40 lg:w-48 h-auto z-0 opacity-85"
              >
                <path
                  d="M8 112 C48 92, 92 84, 146 86"
                  stroke="#2E5A44"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                <path
                  d="M28 102 L18 76 M44 96 L38 70 M64 90 L60 66 M84 87 L84 65 M106 86 L112 67 M126 86 L136 72"
                  stroke="#2E5A44"
                  strokeOpacity="0.82"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
                <path
                  d="M34 100 L52 114 M58 92 L78 108 M82 88 L104 103 M108 87 L128 99"
                  stroke="#3E6E54"
                  strokeOpacity="0.75"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <circle cx="62" cy="91" r="3.4" fill="#A9383B" />
                <circle cx="69" cy="87" r="2.8" fill="#B9474A" />
                <circle cx="66" cy="96" r="2.6" fill="#982E31" />
                <path
                  d="M174 78 L176.8 84.2 L183 87 L176.8 89.8 L174 96 L171.2 89.8 L165 87 L171.2 84.2 Z"
                  fill="#C8A24A"
                  fillOpacity="0.75"
                />
              </svg>

              {/* Estrelas delicadas douradas no canto superior direito */}
              <svg
                aria-hidden="true"
                viewBox="0 0 140 90"
                fill="none"
                className="pointer-events-none select-none absolute top-2 right-3 w-24 sm:w-28 h-auto z-0 opacity-80"
              >
                <path
                  d="M104 16 L106.8 23.2 L114 26 L106.8 28.8 L104 36 L101.2 28.8 L94 26 L101.2 23.2 Z"
                  fill="#C8A24A"
                />
                <path
                  d="M72 28 L73.7 32.3 L78 34 L73.7 35.7 L72 40 L70.3 35.7 L66 34 L70.3 32.3 Z"
                  fill="#D6B46A"
                />
                <path
                  d="M122 48 L123.4 51.6 L127 53 L123.4 54.4 L122 58 L120.6 54.4 L117 53 L120.6 51.6 Z"
                  fill="#C8A24A"
                  fillOpacity="0.75"
                />
              </svg>

              {/* Borda interna dourada sutil */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-2 sm:inset-2.5 rounded-xl border border-[#C8A24A]/25 z-0"
              />

              <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 items-center gap-6 lg:gap-8 p-6 sm:px-9 sm:py-7 lg:px-11 lg:py-8">
                {/* Coluna esquerda — Editorial natalino + selo visual 15% OFF + CTA */}
                <div className="lg:col-span-7 flex flex-col items-start space-y-4">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-semibold tracking-[0.14em] uppercase text-[#9A782D]">
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 16 16"
                      fill="none"
                      className="w-3.5 h-3.5 text-[#C8A24A] shrink-0"
                    >
                      <path
                        d="M8 1 L9.6 6.4 L15 8 L9.6 9.6 L8 15 L6.4 9.6 L1 8 L6.4 6.4 Z"
                        fill="currentColor"
                      />
                    </svg>
                    <span>Campanha Especial de Natal</span>
                    <span aria-hidden="true" className="text-[#C8A24A]">
                      ·
                    </span>
                    <span className="text-[#536895]">Inside Ecobag</span>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-5 w-full">
                    {/* Destaque 15% OFF */}
                    <div className="inline-flex items-center gap-3 self-start px-4 py-3 rounded-xl bg-[#536895] border border-[#D6B46A]/65 shadow-[0_10px_24px_-12px_rgba(83,104,149,0.65)] shrink-0">
                      <div className="flex flex-col items-center leading-none">
                        <span className="font-display text-2xl sm:text-[1.9rem] font-bold text-white tabular-nums tracking-tight">
                          15%
                        </span>
                        <span className="mt-1 text-[10px] font-bold tracking-[0.22em] text-[#F1DC9E] uppercase">
                          OFF
                        </span>
                      </div>
                      <span
                        aria-hidden="true"
                        className="h-9 w-px bg-[#F1DC9E]/35"
                      />
                      <div className="text-left leading-tight">
                        <span className="block text-[11px] font-medium text-[#F5EFE0]">
                          Em todas
                        </span>
                        <span className="block text-xs font-semibold text-white">
                          as ecobags
                        </span>
                      </div>
                    </div>

                    <h2 className="font-display text-[1.65rem] sm:text-[2rem] lg:text-[2.2rem] font-semibold text-[#536895] leading-[1.14] tracking-[-0.015em] text-balance">
                      Um Natal cheio de significado!
                    </h2>
                  </div>

                  <p className="text-sm sm:text-[15.5px] text-[#2D3139] leading-relaxed max-w-xl">
                    Surpreenda quem você ama com uma ecobag personalizada.
                  </p>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-3.5 sm:gap-5 pt-1 w-full">
                    <button
                      type="button"
                      onClick={onStartPersonalize}
                      className="group w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-7 py-3.5 rounded-xl bg-[#536895] hover:bg-[#41547D] active:bg-[#37486B] text-white text-sm font-semibold tracking-wide transition-all duration-200 whitespace-nowrap shrink-0 shadow-[0_10px_24px_-10px_rgba(83,104,149,0.6)] hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#536895]"
                    >
                      <Gift className="w-4 h-4 text-[#F1DC9E] shrink-0" strokeWidth={1.9} />
                      <span>Aproveitar promoção</span>
                      <ArrowRight
                        className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5"
                        strokeWidth={2}
                      />
                    </button>

                    <div className="flex items-center gap-2 text-xs sm:text-[13px] font-medium text-[#5A606B]">
                      <span
                        aria-hidden="true"
                        className="hidden sm:inline-block h-4 w-px bg-[#D6CEB8]"
                      />
                      <span>Promoção válida de 01 a 24 de dezembro de 2027.</span>
                    </div>
                  </div>
                </div>

                {/* Coluna direita — Ilustração da ecobag personalizada como presente de Natal */}
                <div className="lg:col-span-5 flex items-center justify-center">
                  <div className="relative w-full max-w-[380px] lg:max-w-[420px] aspect-[4/3] rounded-xl overflow-hidden bg-[#FAF8F4] border border-[#E2D9C2] shadow-[0_12px_30px_-18px_rgba(24,26,31,0.22)]">
                    {!christmasImageError ? (
                      <img
                        src={natalEcobagIllustration}
                        alt="Ilustração de ecobag personalizada com laço azul e dourado como presente de Natal cercada por ramos de pinheiro e estrelas douradas"
                        draggable={false}
                        referrerPolicy="no-referrer"
                        onError={() => setChristmasImageError(true)}
                        className="w-full h-full object-cover select-none"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-gradient-to-br from-[#FAF8F4] to-[#EFE8D6]">
                        <Gift
                          className="w-10 h-10 text-[#536895] mb-2"
                          strokeWidth={1.6}
                        />
                        <span className="font-display text-base font-semibold text-[#536895]">
                          Presente Personalizado Inside Ecobag
                        </span>
                        <span className="text-xs text-[#5A606B] mt-1">
                          15% OFF · 01 a 24 de dezembro de 2027
                        </span>
                      </div>
                    )}
                  </div>
                </div>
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
