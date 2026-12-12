/**
 * Curated Steen–Seebach Metric Spaces Zoo & Rudin Ch 1–2 Counterexample Arena challenges.
 */

export interface MetricSpaceSpec {
  id: string;
  symbol: string;
  labelFa: string;
  labelEn: string;
  compact: boolean;
  connected: boolean;
  complete: boolean;
  bounded: boolean;
  closedInAmbient: boolean;
  perfect: boolean;
  separable: boolean;
}

export interface ArenaChallenge {
  id: string;
  claimFa: string;
  claimEn: string;
  promptFa: string;
  promptEn: string;
  hintFa: string;
  hintEn: string;
  explanationFa: string;
  explanationEn: string;
  pitfallSlug?: string;
  matches: (space: MetricSpaceSpec) => boolean;
}

export const METRIC_ZOO_SPACES: MetricSpaceSpec[] = [
  {
    id: 'R',
    symbol: 'ℝ',
    labelFa: 'خط حقیقی ℝ با متریک اقلیدسی',
    labelEn: 'Euclidean real line ℝ',
    compact: false,
    connected: true,
    complete: true,
    bounded: false,
    closedInAmbient: true,
    perfect: true,
    separable: true,
  },
  {
    id: 'Q',
    symbol: 'ℚ',
    labelFa: 'اعداد گویا ℚ به عنوان زیرفضای ℝ',
    labelEn: 'Rationals ℚ ⊂ ℝ',
    compact: false,
    connected: false,
    complete: false,
    bounded: false,
    closedInAmbient: false,
    perfect: true,
    separable: true,
  },
  {
    id: 'unit-closed',
    symbol: '[0, 1]',
    labelFa: 'بازهٔ بستهٔ [0, 1] ⊂ ℝ',
    labelEn: 'Closed interval [0, 1] ⊂ ℝ',
    compact: true,
    connected: true,
    complete: true,
    bounded: true,
    closedInAmbient: true,
    perfect: true,
    separable: true,
  },
  {
    id: 'unit-open',
    symbol: '(0, 1)',
    labelFa: 'بازهٔ باز (0, 1) ⊂ ℝ',
    labelEn: 'Open interval (0, 1) ⊂ ℝ',
    compact: false,
    connected: true,
    complete: false,
    bounded: true,
    closedInAmbient: false,
    perfect: true,
    separable: true,
  },
  {
    id: 'cantor',
    symbol: 'P (Cantor)',
    labelFa: 'مجموعهٔ کانتور P ⊂ [0, 1]',
    labelEn: 'Cantor ternary set P ⊂ [0, 1]',
    compact: true,
    connected: false,
    complete: true,
    bounded: true,
    closedInAmbient: true,
    perfect: true,
    separable: true,
  },
  {
    id: 'discrete-n',
    symbol: 'ℕ (discrete)',
    labelFa: 'اعداد طبیعی ℕ با متریک گسستهٔ {0, 1}',
    labelEn: 'Discrete ℕ with 0–1 metric',
    compact: false,
    connected: false,
    complete: true,
    bounded: true,
    closedInAmbient: true,
    perfect: false,
    separable: true,
  },
  {
    id: 'finite-pair',
    symbol: '{0, 1}',
    labelFa: 'مجموعهٔ دو نقطه‌ای {0, 1} ⊂ ℝ',
    labelEn: 'Two-point set {0, 1} ⊂ ℝ',
    compact: true,
    connected: false,
    complete: true,
    bounded: true,
    closedInAmbient: true,
    perfect: false,
    separable: true,
  },
  {
    id: 'l2-basis',
    symbol: '{eₙ} ⊂ ℓ²',
    labelFa: 'پایهٔ متعارف {eₙ} در فضای هیلبرت ℓ²',
    labelEn: 'Orthonormal basis {eₙ} in ℓ²',
    compact: false,
    connected: false,
    complete: true,
    bounded: true,
    closedInAmbient: true,
    perfect: false,
    separable: true,
  },
  {
    id: 'two-intervals',
    symbol: '[0, 1] ∪ [2, 3]',
    labelFa: 'اجتماع دو بازهٔ جدا [0, 1] ∪ [2, 3]',
    labelEn: 'Disjoint intervals [0, 1] ∪ [2, 3]',
    compact: true,
    connected: false,
    complete: true,
    bounded: true,
    closedInAmbient: true,
    perfect: true,
    separable: true,
  },
  {
    id: 'punctured-r2',
    symbol: 'ℝ² \\ {(0,0)}',
    labelFa: 'صفحهٔ سوراخ‌دار ℝ² \\ {(0,0)}',
    labelEn: 'Punctured plane ℝ² \\ {(0,0)}',
    compact: false,
    connected: true,
    complete: false,
    bounded: false,
    closedInAmbient: false,
    perfect: true,
    separable: true,
  },
];

export const ARENA_CHALLENGES: ArenaChallenge[] = [
  {
    id: 'closed-bounded-not-compact',
    claimFa: 'ادعای نادرست: «در هر فضای متری، هر زیرمجموعهٔ بسته و کران‌دار فشرده است.»',
    claimEn: 'False claim: "In every metric space, every closed and bounded set is compact."',
    promptFa: 'فضایی پیدا کنید که بسته و کران‌دار باشد اما فشرده نباشد:',
    promptEn: 'Pick a space that is closed and bounded yet NOT compact:',
    hintFa: 'بیرون از فضای اقلیدسی متناهی‌بعدی (مثلاً در متریک گسستهٔ نامتناهی یا ℓ²) بگردید.',
    hintEn: 'Look outside finite-dimensional Euclidean space (infinite discrete or ℓ²).',
    explanationFa: 'در متریک گسستهٔ نامتناهی یا پایهٔ {eₙ} در ℓ²، مجموعه بسته و کران‌دار است اما پوشش گوی‌های به شعاع ½ زیرپوشش متناهی ندارد.',
    explanationEn: 'In infinite discrete ℕ or {eₙ} ⊂ ℓ², sets are closed and bounded but an open cover by balls of radius 1/2 has no finite subcover.',
    pitfallSlug: 'pitfall-closed-bounded-not-compact',
    matches: (s) => s.closedInAmbient && s.bounded && !s.compact,
  },
  {
    id: 'compact-totally-disconnected-perfect',
    claimFa: 'ادعای نادرست: «مجموعهٔ کامل (perfect) فشرده دست‌کم یک بازه را شامل می‌شود و پیوستار همبندی می‌سازد.»',
    claimEn: 'False claim: "A compact perfect set must be connected or contain an interval."',
    promptFa: 'مجموعه‌ای بیابید که فشرده و کامل (بی‌نقطهٔ منزوی) باشد اما همبند نباشد:',
    promptEn: 'Pick a space that is compact and perfect (no isolated points) yet disconnected:',
    hintFa: 'حتی اجتماع دو بازه یا مجموعهٔ کانتور همبندی را می‌شکند.',
    hintEn: 'Look for Cantor set P or two separated closed intervals.',
    explanationFa: 'مجموعهٔ کانتور P (و نیز [0, 1] ∪ [2, 3]) هم فشرده است و هم هیچ نقطهٔ منزوی ندارد (کامل است)، اما ناهمبند است.',
    explanationEn: 'Cantor set P (and [0, 1] ∪ [2, 3]) is compact and perfect with no isolated points, yet disconnected.',
    pitfallSlug: 'cantor-set-construction',
    matches: (s) => s.compact && s.perfect && !s.connected,
  },
  {
    id: 'bounded-connected-not-compact',
    claimFa: 'ادعای نادرست: «هر مجموعهٔ کران‌دار و همبند در ℝ فشرده است.»',
    claimEn: 'False claim: "Every bounded and connected subset of ℝ is compact."',
    promptFa: 'فضایی بیابید که کران‌دار و همبند باشد اما فشرده نباشد:',
    promptEn: 'Pick a space that is bounded and connected yet NOT compact:',
    hintFa: 'یک شرط قضیهٔ هاینه–بورل در ℝ بسته بودن است؛ نقطه‌های مرزی را حذف کنید.',
    hintEn: 'Drop the endpoints so closure fails while connectedness remains.',
    explanationFa: 'بازهٔ باز (0, 1) در ℝ کران‌دار و همبند است اما نقاط حدی ۰ و ۱ را کم دارد؛ پس بسته و فشرده نیست.',
    explanationEn: '(0, 1) is bounded and connected in ℝ, but misses its limit points 0 and 1, failing closedness and compactness.',
    pitfallSlug: 'open-covers-and-compact-sets',
    matches: (s) => s.bounded && s.connected && !s.compact,
  },
  {
    id: 'compact-not-perfect',
    claimFa: 'ادعای نادرست: «هر مجموعهٔ فشرده در ℝ بدون نقطهٔ منزوی (کامل) است.»',
    claimEn: 'False claim: "Every compact set in ℝ is perfect (has no isolated points)."',
    promptFa: 'فضایی بیابید که فشرده باشد اما کامل (perfect) نباشد:',
    promptEn: 'Pick a space that is compact yet NOT perfect:',
    hintFa: 'قضیهٔ ۲.۴۳ رودین میانهٔ پر و ناشمارا می‌سازد برای مجموعه‌های «کامل و ناتهی»، نه هر مجموعهٔ فشرده!',
    hintEn: 'Think of the simplest finite set with isolated points.',
    explanationFa: 'مجموعهٔ متناهی {0, 1} در ℝ فشرده است ولی هر دو نقطه‌اش منزوی‌اند، پس کامل (perfect) نیست.',
    explanationEn: 'Finite {0, 1} is compact in ℝ, yet every point is isolated so it is not perfect.',
    pitfallSlug: 'perfect-sets-and-uncountability',
    matches: (s) => s.compact && !s.perfect,
  },
  {
    id: 'perfect-not-closed-in-r',
    claimFa: 'ادعای نادرست: «اگر همهٔ نقطه‌های مجموعه‌ای نقطه‌های حدی آن باشند، آن مجموعه بسته است.»',
    claimEn: 'False claim: "If every point of E is a limit point of E, then E is closed."',
    promptFa: 'زیرمجموعه‌ای از ℝ یا ℝ² بیابید که نقطهٔ منزوی نداشته باشد اما در فضای پیرامون بسته نباشد:',
    promptEn: 'Pick a space with no isolated points that is NOT closed in its ambient space:',
    hintFa: '«همهٔ نقطه‌های E حدیِ E هستند» نیمهٔ اول تعریفِ perfect است و بسته بودن را ایجاب نمی‌کند!',
    hintEn: 'Every point of (0, 1) or ℚ is a limit point, yet boundary points are missing.',
    explanationFa: 'در (0, 1)، ℚ و ℝ²\\{(0,0)} هیچ نقطهٔ منزوی‌ای وجود ندارد، با این حال نقاط مرزی در مجموعه نیستند.',
    explanationEn: 'In (0, 1), ℚ, or ℝ²\\{(0,0)}, every point is a limit point, yet boundary/gap points are absent so closedness fails.',
    matches: (s) => s.perfect && !s.closedInAmbient,
  },
  {
    id: 'connected-not-complete',
    claimFa: 'ادعای نادرست: «فضای همبندِ خط‌دار یا صفحه بدون برش همواره کامل (complete) است.»',
    claimEn: 'False claim: "A connected subset of ℝⁿ must be complete."',
    promptFa: 'فضایی پیدا کنید که همبند باشد اما کامل نباشد:',
    promptEn: 'Pick a space that is connected yet NOT complete:',
    hintFa: 'حذف تنها یک نقطه از ℝ² یا مرز بازهٔ (0, 1) دنبالهٔ کوشیِ بدون حد می‌سازد.',
    hintEn: 'Removing one point from ℝ² or endpoints of (0, 1) breaks completeness.',
    explanationFa: 'در (0, 1) و ℝ²\\{(0,0)} می‌توان دنبالهٔ کوشی ساخت که به سوراخ یا مرز غایب میل کند، با اینکه فضا همبند است.',
    explanationEn: 'Both (0, 1) and ℝ²\\{(0,0)} remain connected, yet Cauchy sequences converge toward the missing boundary/origin.',
    matches: (s) => s.connected && !s.complete,
  },
];

export function evaluateArenaChoice(
  challenge: ArenaChallenge,
  spaceId: string,
  lang: 'fa' | 'en' = 'fa',
): { correct: boolean; space: MetricSpaceSpec | undefined; explanation: string } {
  const space = METRIC_ZOO_SPACES.find((s) => s.id === spaceId);
  if (!space) {
    return {
      correct: false,
      space: undefined,
      explanation: lang === 'en' ? 'Unknown metric space.' : 'فضای متری ناشناخته است.',
    };
  }
  const correct = challenge.matches(space);
  return {
    correct,
    space,
    explanation: lang === 'en' ? challenge.explanationEn : challenge.explanationFa,
  };
}
