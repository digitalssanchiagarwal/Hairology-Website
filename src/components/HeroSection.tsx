import React, { useState, useEffect, useRef } from 'react';
import { ArrowRight } from 'lucide-react';
import { useCart } from '../context/CartContext';
import TRIO_DESKTOP_POSTER from '../assets/images/hero_trio_editorial_1796903687047.jpg';
import HOT_WATER_DESKTOP_POSTER from '../assets/images/hero_hotwater_editorial_1796903685919.jpg';
import TRIO_MOBILE_POSTER from '../assets/images/hero_trio_mobile_1796904057598.jpg';
import HOT_WATER_MOBILE_POSTER from '../assets/images/hero_hotwater_mobile_1796904056937.jpg';

export const HeroSection: React.FC = () => {
  const { addItem } = useCart();
  const [currentSlideIndex, setCurrentSlideIndex] = useState(0);
  const touchStartX = useRef<number | null>(null);

  const scrollToProducts = () => {
    const el = document.getElementById('products-showcase');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  const openProductDetail = (productId: string) => {
    const event = new CustomEvent('open-product-detail', { detail: { productId } });
    window.dispatchEvent(event);
  };

  const slides = [
    {
      id: 'the-trio-slide',
      kicker: 'HARD-WATER HAIRCARE · INDIA',
      trustStamp: '4.9 ★ · 1,200+ REVIEWS',
      headlineLead: 'Your Newest',
      headlineAccent: 'Obsession for Hair',
      highlights: ['No Sulphates', 'Hard-Water Defense', '72h Silkiness'],
      desktopImage: TRIO_DESKTOP_POSTER,
      mobileImage: TRIO_MOBILE_POSTER,
      posterAlt: 'The Hairology Trio — Hot Water Shampoo, Protein Shampoo and Rosemary Conditioner',
      primaryCtaText: 'CLAIM THE TRIO — ₹1299',
      primaryAction: () => addItem('the-trio', 'trio-full', 1),
      secondaryCtaText: 'EXPLORE COLLECTION',
      secondaryAction: scrollToProducts,
      onPosterClick: () => openProductDetail('the-trio'),
    },
    {
      id: 'hot-water-slide',
      kicker: 'ENRICHED WITH ECTOIN · 250 ML',
      trustStamp: '4.9 ★ · COLOUR SAFE',
      headlineLead: "India's First Ever",
      headlineAccent: 'Hot Water Shampoo',
      highlights: ['Warm-Shower Shield', 'Paraben & Gluten Free', '250 ml Pump'],
      desktopImage: HOT_WATER_DESKTOP_POSTER,
      mobileImage: HOT_WATER_MOBILE_POSTER,
      posterAlt: "India's First Ever Hot Water Shampoo — Enriched with Ectoin",
      primaryCtaText: 'GET HOT WATER — ₹449',
      primaryAction: () => addItem('hot-water-shampoo', 'hot-full', 1),
      secondaryCtaText: 'VIEW FORMULA',
      secondaryAction: () => openProductDetail('hot-water-shampoo'),
      onPosterClick: () => openProductDetail('hot-water-shampoo'),
    },
  ];

  const currentSlide = slides[currentSlideIndex];

  // Continuous automatic smooth crossfade slideshow (every 5.5s)
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentSlideIndex((prev) => (prev + 1) % slides.length);
    }, 5500);
    return () => clearInterval(interval);
  }, [slides.length]);

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
    const delta = endX - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(delta) > 45) {
      setCurrentSlideIndex((prev) =>
        delta < 0 ? (prev + 1) % slides.length : (prev - 1 + slides.length) % slides.length
      );
    }
  };

  return (
    <section className="relative w-full overflow-x-clip bg-[#121110] text-[#FDFBF7] border-b border-[#C5A880]/25">
      {/* Subtle Obsidian & Champagne Atmospheric Glow */}
      <div className="absolute inset-0 w-full h-full z-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-24 left-1/4 w-[560px] h-[420px] bg-[#C5A880]/10 rounded-full blur-3xl" />
        <div className="absolute -bottom-24 right-1/4 w-[520px] h-[380px] bg-[#9E3C1B]/12 rounded-full blur-3xl" />
      </div>

      {/* Seamless Crossfading Automatic Hero Visuals (Preloaded 16:9 Desktop + 3:4 Portrait Mobile) */}
      <div
        className="relative z-10 w-full bg-[#121110]"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        {slides.map((slide, idx) => {
          const isActive = idx === currentSlideIndex;
          return (
            <div
              key={slide.id}
              onClick={isActive ? slide.onPosterClick : undefined}
              aria-hidden={!isActive}
              className={`w-full transition-opacity duration-[1100ms] ease-in-out ${
                isActive
                  ? 'relative z-20 opacity-100 pointer-events-auto cursor-pointer'
                  : 'absolute inset-0 z-10 opacity-0 pointer-events-none'
              }`}
            >
              {/* Desktop 16:9 Uncropped Edge-to-Edge Image */}
              <img
                src={slide.desktopImage}
                alt={slide.posterAlt}
                referrerPolicy="no-referrer"
                className="hidden md:block w-full h-auto select-none"
              />

              {/* Mobile 3:4 Portrait Uncropped Edge-to-Edge Image */}
              <img
                src={slide.mobileImage}
                alt={slide.posterAlt}
                referrerPolicy="no-referrer"
                className="md:hidden w-full h-auto block select-none"
              />

              {/* Desktop Directional Scrim over Left Typography Column */}
              <div
                className="hidden md:block absolute inset-y-0 left-0 w-[62%] bg-gradient-to-r from-[#121110]/85 via-[#121110]/40 to-transparent pointer-events-none"
                aria-hidden="true"
              />

              {/* Mobile Top Scrim for Crisp Upper Typography Above Bottles */}
              <div
                className="md:hidden absolute inset-x-0 top-0 h-[44%] bg-gradient-to-b from-[#121110]/85 via-[#121110]/45 to-transparent pointer-events-none"
                aria-hidden="true"
              />

              {/* Mobile Upper Split Editorial Hook */}
              <div className="md:hidden absolute inset-x-0 top-0 z-20 px-4 pt-4 pointer-events-none">
                <div className="flex items-center justify-between gap-2 text-[9px] font-semibold tracking-[0.2em] uppercase">
                  <span className="text-[#C5A880] truncate">{slide.kicker}</span>
                  <span className="text-[#E8DFD1]/90 shrink-0">{slide.trustStamp}</span>
                </div>

                <h1 className="font-serif font-semibold text-[#FDFBF7] text-center leading-[1.03] tracking-tight text-[2.05rem] sm:text-4xl mt-3.5 drop-shadow-[0_2px_14px_rgba(0,0,0,0.6)]">
                  {slide.headlineLead}
                  <span className="block italic font-normal text-[#C5A880] mt-0.5">
                    {slide.headlineAccent}
                  </span>
                </h1>
              </div>

              {/* Desktop Split Editorial Zones: Top Split · Center Hook · Bottom Highlights & CTAs */}
              <div className="hidden md:flex absolute inset-0 z-20 items-stretch pointer-events-none">
                <div className="w-full max-w-7xl mx-auto px-14 lg:px-16 py-8 lg:py-11 xl:py-14 flex flex-col justify-between">
                  {/* Top Row: Left Kicker + Right Quiet Trust Note */}
                  <div className="flex items-center justify-between gap-4">
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="pointer-events-auto flex items-center gap-3"
                    >
                      <span className="w-7 h-[1px] bg-[#C5A880]/75 shrink-0" />
                      <p className="text-[10px] lg:text-[11px] font-semibold tracking-[0.28em] text-[#C5A880] uppercase">
                        {slide.kicker}
                      </p>
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="pointer-events-auto px-3 py-1.5 rounded-md bg-[#121110]/65 backdrop-blur-sm border border-[#C5A880]/25 text-[10px] font-semibold tracking-[0.22em] text-[#E8DFD1] uppercase"
                    >
                      {slide.trustStamp}
                    </div>
                  </div>

                  {/* Center Left: Dramatic Display Hook */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="max-w-[46%] lg:max-w-[48%] xl:max-w-[540px] pointer-events-auto my-auto"
                  >
                    <h1 className="font-serif font-semibold text-[#FDFBF7] leading-[1.03] tracking-tight text-4xl lg:text-5xl xl:text-[3.75rem]">
                      {slide.headlineLead}
                      <span className="block italic font-normal text-[#C5A880] mt-1">
                        {slide.headlineAccent}
                      </span>
                    </h1>
                  </div>

                  {/* Bottom Left: Split Key Benefits + Crisp CTAs */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="max-w-[52%] lg:max-w-[50%] xl:max-w-[560px] pointer-events-auto space-y-4"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] lg:text-xs font-medium tracking-[0.12em] uppercase text-[#E8DFD1]/85">
                      {slide.highlights.map((item, highlightIdx) => (
                        <React.Fragment key={item}>
                          {highlightIdx > 0 && <span className="text-[#C5A880]/50">|</span>}
                          <span>{item}</span>
                        </React.Fragment>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={slide.primaryAction}
                        className="px-5 lg:px-7 py-3 lg:py-3.5 bg-[#C5A880] hover:bg-[#D4BA94] text-[#121110] text-[11px] lg:text-xs font-bold tracking-[0.16em] uppercase rounded-xl shadow-xl transition-all duration-300 flex items-center gap-2.5 group cursor-pointer"
                      >
                        <span>{slide.primaryCtaText}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-[#121110] group-hover:translate-x-1 transition-transform" />
                      </button>

                      <button
                        type="button"
                        onClick={slide.secondaryAction}
                        className="px-5 py-3 lg:py-3.5 bg-[#121110]/70 hover:bg-[#1E1B18] text-[#FDFBF7] hover:text-[#C5A880] border border-[#C5A880]/40 hover:border-[#C5A880] text-[11px] lg:text-xs font-semibold tracking-[0.16em] uppercase rounded-xl backdrop-blur-sm transition-all duration-300 cursor-pointer"
                      >
                        {slide.secondaryCtaText}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Mobile Bottom Split Action Bar Below Portrait Photo (Thumb-Friendly CTAs & Micro-Highlights) */}
      <div className="md:hidden relative z-10 px-4 pt-4 pb-6 bg-[#121110] border-t border-[#C5A880]/20 space-y-3.5">
        <div className="flex items-center justify-center gap-2 text-[10px] font-medium tracking-[0.14em] uppercase text-[#E8DFD1]/85 text-center transition-opacity duration-500">
          {currentSlide.highlights.map((item, idx) => (
            <React.Fragment key={item}>
              {idx > 0 && <span className="text-[#C5A880]/55">·</span>}
              <span>{item}</span>
            </React.Fragment>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-2.5">
          <button
            type="button"
            onClick={currentSlide.primaryAction}
            className="w-full min-h-[48px] px-5 py-3 bg-[#C5A880] hover:bg-[#D4BA94] active:scale-[0.99] text-[#121110] text-xs font-bold tracking-[0.16em] uppercase rounded-xl shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <span>{currentSlide.primaryCtaText}</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={currentSlide.secondaryAction}
            className="w-full min-h-[44px] px-5 py-2.5 bg-[#1A1816] hover:bg-[#24211E] text-[#FDFBF7] border border-[#C5A880]/35 text-[11px] font-semibold tracking-[0.16em] uppercase rounded-xl transition-all cursor-pointer"
          >
            {currentSlide.secondaryCtaText}
          </button>
        </div>
      </div>
    </section>
  );
};
