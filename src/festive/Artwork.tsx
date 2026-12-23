// Inline SVG from mock/festive.html. Prefix IDs to avoid collisions with app artwork.
export function Definitions() {
  return (
    <svg width="0" height="0" aria-hidden="true" className="festive-defs">
    <defs>
      <linearGradient id="winter-haze"><stop stopColor="var(--panel)"/><stop offset=".72" stopColor="var(--sky)"/></linearGradient>
      <linearGradient id="winter-veil"><stop stopColor="var(--panel)"/><stop offset=".45" stopColor="var(--panel)" stopOpacity="0"/></linearGradient>
      <linearGradient id="winter-snow" x2="0" y2="1">
        <stop stopColor="#fff"/><stop offset=".55" stopColor="#f1faff"/><stop offset="1" stopColor="#bbd9e4"/>
      </linearGradient>
      <radialGradient id="winter-halo">
        <stop stopColor="#fff5b6"/><stop offset=".28" stopColor="#ffc24d" stopOpacity=".74"/>
        <stop offset="1" stopColor="#ffa526" stopOpacity="0"/>
      </radialGradient>
      <g id="winter-lamp">
        <path d="M0 0V4" stroke="#324e42" strokeWidth="1.5"/>
        <rect x="-2.3" y="2.5" width="4.6" height="4" rx="1" fill="#4b5b46"/>
        <ellipse cy="8.5" rx="3.1" ry="4.2" fill="#ffc154" stroke="#bc802b" strokeWidth=".65"/>
        <ellipse cy="9" rx="1.6" ry="2.6" fill="#fffae2"/>
      </g>
      <g id="winter-star"><path d="M0-7Q1-1 5 0Q1 1 0 7Q-1 1 -5 0Q-1-1 0-7" fill="currentColor"/></g>
      <g id="winter-pine">
        <path fill="currentColor" d="M0 0L-9 19L-5 18L-14 33L-8 31L-18 47Q0 52 18 47L9 31L14 33L6 18L9 19Z"/>
        <path fill="#e5f5ef" d="M0 0L-9 19L-4 17L0 13L3 16L9 19ZM-5 19L-14 33L-6 30L0 25L7 30L14 33L6 20L9 28L0 22L-10 29ZM-8 32L-18 47L-6 41L0 36L8 43L18 47L10 33L13 41L0 33L-12 42Z"/>
        <path d="M0 12V50" stroke="#162e27" opacity=".25"/>
      </g>
      <g id="winter-spark">
        <path d="M0 -14V-31M-4 -12L-7 -21M-8 -11L-16 -23M-12 -8L-23 -16M-12 -4L-24 -8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
        <g fill="currentColor"><circle cy="-36" r="1.5"/><circle cx="-9" cy="-27" r="1.2"/><circle cx="-20" cy="-29" r="1.6"/><circle cx="-28" cy="-19" r="1"/><circle cx="-32" cy="-10" r="1.5"/></g>
      </g>
      <g id="winter-firework"><use href="#winter-spark"/><use href="#winter-spark" transform="rotate(90)"/><use href="#winter-spark" transform="rotate(180)"/><use href="#winter-spark" transform="rotate(270)"/></g>
    </defs>
    </svg>
  );
}

export function Tree() {
  return (
    <svg className="festive-only-xmas" width="30" height="34" viewBox="0 0 32 38" aria-hidden="true">
          <path stroke="#c58854" strokeWidth="3" d="M16 27V36"/>
          <path d="M16 5L7 18L11 17L4 26L9 24L1 33Q16 36 31 33L23 24L28 26L21 17L25 18Z" fill="#74b696"/>
          <path d="M7 18Q17 18 22 14M4 26Q18 27 24 21M3 32Q19 35 26 28" stroke="#ffe8a6" strokeWidth="1.25" fill="none"/>
          <use href="#winter-star" x="16" y="6" color="#ffda78"/>
          <g fill="#da5349"><circle cx="16" cy="13" r="1.7"/><circle cx="20" cy="26" r="2"/><circle cx="10" cy="24" r="2"/></g>
        </svg>
  );
}

export function Snowman() {
  return (
    <svg width="78" height="86" viewBox="0 0 78 86" aria-hidden="true">
            <g className="festive-ghost"><path d="M3 85q8-9 18-6 8-6 18-2 10-5 18 2 10-3 18 6z" fill="#dcecf5"/>
            <circle cx="39" cy="64" r="17" fill="#fff"/>
            <circle cx="39" cy="40" r="12.5" fill="#f4fafd"/>
            <circle cx="39" cy="21" r="9.5" fill="#fff"/>
            <g><circle cx="36" cy="19" r="1.3" fill="#25323a"/><circle cx="42" cy="19" r="1.3" fill="#25323a"/><path d="M39 22l8 1.6-8 1.2z" fill="#e8873a"/><circle cx="39" cy="38" r="1.4" fill="#25323a"/><circle cx="39" cy="44" r="1.4" fill="#25323a"/><path d="M28 40 15 32m2-3-2 3-4 0M50 40l13-9m-2-2 2 2 4 0" fill="none" stroke="#8a6248" strokeWidth="2" strokeLinecap="round"/></g>
            <g><path d="M30 28q9 5 18 0v4q-9 5-18 0z" fill="#c33d35"/><path d="M45 31l5 11-5 1-3-10z" fill="#a83029"/><path d="M28 13h22M32 13V3h14v10" fill="#25323a" stroke="#25323a" strokeWidth="3" strokeLinejoin="round"/><path d="M32 10h14" stroke="#f0b64a" strokeWidth="2.5"/></g></g>
            <path data-part="-1,0" d="M3 85q8-9 18-6 8-6 18-2 10-5 18 2 10-3 18 6z" fill="#dcecf5"/>
            <circle data-part="0,40" cx="39" cy="64" r="17" fill="#fff"/>
            <circle data-part="40,65" cx="39" cy="40" r="12.5" fill="#f4fafd"/>
            <circle data-part="65,85" cx="39" cy="21" r="9.5" fill="#fff"/>
            <g data-part="85,92"><circle cx="36" cy="19" r="1.3" fill="#25323a"/><circle cx="42" cy="19" r="1.3" fill="#25323a"/><path d="M39 22l8 1.6-8 1.2z" fill="#e8873a"/><circle cx="39" cy="38" r="1.4" fill="#25323a"/><circle cx="39" cy="44" r="1.4" fill="#25323a"/><path d="M28 40 15 32m2-3-2 3-4 0M50 40l13-9m-2-2 2 2 4 0" fill="none" stroke="#8a6248" strokeWidth="2" strokeLinecap="round"/></g>
            <g data-part="92,100"><path d="M30 28q9 5 18 0v4q-9 5-18 0z" fill="#c33d35"/><path d="M45 31l5 11-5 1-3-10z" fill="#a83029"/><path d="M28 13h22M32 13V3h14v10" fill="#25323a" stroke="#25323a" strokeWidth="3" strokeLinejoin="round"/><path d="M32 10h14" stroke="#f0b64a" strokeWidth="2.5"/></g>
          </svg>
  );
}

export function Trim() {
  return (
    <svg className="festive-trim" width="100%" aria-hidden="true">
          <defs><pattern id="winter-lip" width="365" height="10" patternUnits="userSpaceOnUse">
            <path fill="url(#winter-snow)" stroke="#b4cfd9" strokeWidth=".5" d="M0-1H365V4Q330 1 300 5T253 5Q228 4 222 7T177 5Q151 2 128 5T90 6Q57 2 47 6T0 4Z"/>
          </pattern></defs><rect width="100%" height="10" fill="url(#winter-lip)"/>
        </svg>
  );
}

export function Garland() {
  return (
    <svg width="100%" aria-hidden="true" height="31">
              <defs><pattern id="winter-string" width="640" height="31" patternUnits="userSpaceOnUse">
                <path d="M0 1Q160 31 320 1Q480 31 640 1" fill="none" stroke="#466053" strokeWidth="1.2"/>
                <g transform="translate(20 4.52) rotate(-9)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-3.80s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(60 10.14) rotate(-6)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-3.56s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(100 13.89) rotate(-4)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-3.32s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(140 15.77) rotate(-1)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-3.09s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(180 15.77) rotate(1)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-2.85s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(220 13.89) rotate(4)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-2.61s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(260 10.14) rotate(6)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-2.38s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(300 4.52) rotate(9)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-2.14s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(340 4.52) rotate(-9)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-1.90s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(380 10.14) rotate(-6)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-1.66s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(420 13.89) rotate(-4)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-1.42s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(460 15.77) rotate(-1)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-1.19s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(500 15.77) rotate(1)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-0.95s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(540 13.89) rotate(4)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-0.71s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(580 10.14) rotate(6)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-0.48s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
                <g transform="translate(620 4.52) rotate(9)"><use href="#winter-lamp"/><circle className="festive-bulb" style={{animationDelay:"-0.24s"}} cy="8" r="12" fill="url(#winter-halo)"/></g>
              </pattern></defs>
              <rect width="100%" height="100%" fill="url(#winter-string)"/>
            </svg>
  );
}

export function Cabin() {
  return (
    <svg className="festive-scene" viewBox="0 0 480 108" aria-hidden="true">
      <path fill="url(#winter-haze)" d="M0 0h480v108H0z"/>
      <circle cx="306" cy="37" r="33" fill="url(#winter-halo)" opacity=".6"/>
      <circle cx="306" cy="37" r="19" fill="#fff4cf"/>
      <path fill="var(--mist)" d="M30 95L119 56L140 62L213 25L249 48L266 41L301 59L388 16L431 49L480 28V108H0Z"/>
      <path fill="#edf8f7" d="M170 47L213 25L249 48L221 38L218 42L207 35L197 43L193 41ZM337 41L388 16L431 49L400 33L391 37L380 26L363 39L359 35Z"/>
      <path fill="var(--ridge)" d="M0 106Q162 44 277 67T480 42V108H0Z"/>
      <g color="var(--fir)" opacity=".8">
        <use href="#winter-pine" transform="translate(95 60) scale(0.36)"/>
        <use href="#winter-pine" transform="translate(106 63) scale(0.47)"/>
        <use href="#winter-pine" transform="translate(117 65) scale(0.59)"/>
        <use href="#winter-pine" transform="translate(128 64) scale(0.70)"/>
        <use href="#winter-pine" transform="translate(139 61) scale(0.36)"/>
        <use href="#winter-pine" transform="translate(150 65) scale(0.47)"/>
        <use href="#winter-pine" transform="translate(161 58) scale(0.59)"/>
        <use href="#winter-pine" transform="translate(172 51) scale(0.70)"/>
        <use href="#winter-pine" transform="translate(183 45) scale(0.36)"/>
        <use href="#winter-pine" transform="translate(194 42) scale(0.47)"/>
        <use href="#winter-pine" transform="translate(205 52) scale(0.59)"/>
        <use href="#winter-pine" transform="translate(216 54) scale(0.70)"/>
        <use href="#winter-pine" transform="translate(227 57) scale(0.36)"/>
        <use href="#winter-pine" transform="translate(238 60) scale(0.47)"/>
        <use href="#winter-pine" transform="translate(249 61) scale(0.59)"/>
        <use href="#winter-pine" transform="translate(260 70) scale(0.70)"/>
        <use href="#winter-pine" transform="translate(271 66) scale(0.36)"/>
        <use href="#winter-pine" transform="translate(282 60) scale(0.47)"/>
        <use href="#winter-pine" transform="translate(293 53) scale(0.59)"/>
        <use href="#winter-pine" transform="translate(304 46) scale(0.70)"/>
        <use href="#winter-pine" transform="translate(315 51) scale(0.36)"/>
        <use href="#winter-pine" transform="translate(326 48) scale(0.47)"/>
        <use href="#winter-pine" transform="translate(337 48) scale(0.59)"/>
        <use href="#winter-pine" transform="translate(348 50) scale(0.70)"/>
        <use href="#winter-pine" transform="translate(359 54) scale(0.36)"/>
        <use href="#winter-pine" transform="translate(370 66) scale(0.47)"/>
        <use href="#winter-pine" transform="translate(381 67) scale(0.59)"/>
        <use href="#winter-pine" transform="translate(392 66) scale(0.70)"/>
        <use href="#winter-pine" transform="translate(403 62) scale(0.36)"/>
        <use href="#winter-pine" transform="translate(414 55) scale(0.47)"/>
        <use href="#winter-pine" transform="translate(425 58) scale(0.59)"/>
        <use href="#winter-pine" transform="translate(436 51) scale(0.70)"/>
        <use href="#winter-pine" transform="translate(447 47) scale(0.36)"/>
        <use href="#winter-pine" transform="translate(458 44) scale(0.47)"/>
        <use href="#winter-pine" transform="translate(469 45) scale(0.59)"/>
        <use href="#winter-pine" transform="translate(480 57) scale(0.70)"/>
      </g>
      <path fill="#ebf5f7" d="M0 98Q100 55 222 76T480 62V108H0Z"/>
      <g transform="translate(282 51)">
        <path d="M54 8Q45 4 52 -2T44 -12" stroke="#fff" strokeWidth="3" opacity=".68" fill="none" strokeLinecap="round"/>
        <path fill="#76462f" d="M4 20L24 2H63L77 22V39H4Z"/>
        <path fill="#a46340" d="M4 21L24 2L44 21V40H4Z"/>
        <path fill="#483d36" d="M24 2H64L81 23H43ZM51 10V0H58V11Z"/>
        <path d="M-1 22L23 0H65L81 21H44L23 4Z" fill="white" stroke="#fff" strokeWidth="3" strokeLinejoin="round"/>
        <path d="M20 40V27H28V40" fill="#392f28"/>
        <g fill="#ffe39b" stroke="#76462f"><rect x="8" y="25" width="8" height="9"/><rect x="32" y="25" width="8" height="9"/><rect x="51" y="26" width="7" height="8"/><rect x="64" y="26" width="7" height="8"/><circle cx="24" cy="17" r="4"/></g>
        <path d="M12 25V34M36 25V34M8 29H16M32 29H40M54 26V34M67 26V34" stroke="#916342"/>
        <circle cx="24" cy="17" r="12" fill="url(#winter-halo)" opacity=".65"/>
      </g>
      <path fill="#c5dfe5" d="M0 105Q166 76 309 90Q426 68 480 85V108H0Z"/>
      <path fill="white" d="M0 108Q180 63 367 101Q428 81 480 87V108Z"/>
      <g color="var(--fir)">
        <use href="#winter-pine" transform="translate(158 48) scale(1.2)"/><use href="#winter-pine" transform="translate(192 65) scale(.8)"/>
        <use href="#winter-pine" transform="translate(245 32) scale(1.25)"/><use href="#winter-pine" transform="translate(265 55) scale(.86)"/>
        <use href="#winter-pine" transform="translate(382 42) scale(1.16)"/><use href="#winter-pine" transform="translate(436 9) scale(1.95)"/>
        <use href="#winter-pine" transform="translate(402 63) scale(1)"/><use href="#winter-pine" transform="translate(476 34) scale(1.65)"/>
      </g>
      <g color="#fffcdf"><use href="#winter-star" x="268" y="19"/><use href="#winter-star" x="347" y="28"/><use href="#winter-star" x="169" y="18"/></g>
      <path fill="url(#winter-veil)" d="M0 0h480v108H0z"/>
    </svg>
  );
}

export function City() {
  return (
    <svg className="festive-scene" viewBox="0 0 284 88" aria-hidden="true">
      <path fill="url(#winter-haze)" d="M0 0H284V88H0Z"/>
      <g color="var(--gold)">
        <use href="#winter-firework" transform="translate(101 35) scale(.78)"/>
        <use href="#winter-firework" transform="translate(213 31) scale(.56)"/>
        <use href="#winter-star" x="56" y="47"/><use href="#winter-star" x="178" y="30"/><use href="#winter-star" x="129" y="18"/>
      </g>
      <path fill="var(--mist)" d="M4 88V80H38V73H52V56H64V75H90V67H115V59H124V53H139V71H171V55H182V50H189V66H216V54H238V36H260V59H284V88Z"/>
      <path fill="var(--ridge)" d="M15 88V84H62V72H76V60H83V72H94V78H109V68H128V76H142V63H145V47H149V37H151V27H154L156 4L158 30H160V41H163V55H167V73H177V64H190V76H197V67H212V74H225V62H235V67H247V49H253V45H263V71H271V56H284V88Z"/>
      <path stroke="#f4cc72" strokeDasharray="2 3" strokeWidth="4" d="M79 64V75M118 72V83M154 41V78M160 60V72M184 68V76M252 55V80M259 51V66"/>
      <path fill="url(#winter-veil)" d="M0 0H284V88H0Z"/>
    </svg>
  );
}
