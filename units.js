// Display-only unit conversion for ingredient lines and method steps.
// convertText(text, 'metric' | 'us') returns the text with quantities and oven
// temperatures rewritten; anything it does not recognise is left untouched.

const FRAC = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };
const NUM = String.raw`(?:\d+\s+\d+\/\d+|\d+\s*[½¼¾⅓⅔⅛]|\d+\/\d+|\d*\.\d+|\d+|[½¼¾⅓⅔⅛])`;

// unit -> [kind, factor to base]  (mass base g, volume base ml)
const UNITS = [
  [/^(?:kg|kgs|kilos?|kilograms?)$/, 'mass', 1000],
  [/^(?:g|gr|grams?|grammes?)$/, 'mass', 1],
  [/^(?:oz|ounces?)$/, 'mass', 28.35],
  [/^(?:lbs?|pounds?)$/, 'mass', 453.6],
  [/^(?:ml|mls|millilit(?:er|re)s?)$/, 'vol', 1],
  [/^(?:l|lit(?:er|re)s?)$/, 'vol', 1000],
  [/^(?:fl\.?\s?oz|fluid\s+ounces?)$/, 'vol', 29.57],
  [/^cups?$/, 'cup', 240],
  [/^(?:pints?|pt)$/, 'vol', 568],
];
const UNIT_WORDS = String.raw`fl\.?\s?oz|fluid\s+ounces?|kg|kgs|kilos?|kilograms?|grams?|grammes?|gr|g|ounces?|oz|lbs?|pounds?|millilit(?:er|re)s?|mls?|lit(?:er|re)s?|l|cups?|pints?|pt`;

// grams per US cup for common dry goods (checked in order, first match wins)
const DENSITY = [
  [/icing|powdered|confectioner/, 120], [/brown sugar|muscovado|demerara/, 220], [/sugar/, 200],
  [/self.?rais|self.?ris|plain flour|all.?purpose|bread flour|\bflour\b/, 125], [/cornflour|cornstarch/, 128],
  [/butter|margarine/, 227], [/oats/, 90], [/rice/, 185], [/quinoa|couscous/, 175], [/lentils?/, 190],
  [/cocoa/, 85], [/chocolate chips?|choc chips?/, 170], [/breadcrumbs?|panko/, 60], [/grated cheese|parmesan|cheddar/, 100],
  [/almonds?|cashews?|walnuts?|pecans?|peanuts?|nuts/, 140], [/ground almonds/, 100], [/desiccated|shredded coconut/, 85],
  [/raisins|sultanas|cranberries/, 150], [/honey|syrup|treacle|molasses/, 340], [/peas|sweetcorn|corn/, 150], [/spinach|rocket|kale/, 30],
];

const unitOf = (word) => UNITS.find(([re]) => re.test(word.toLowerCase().replace(/\s+/g, ' ')));

function parseNum(s) {
  s = s.trim();
  let m;
  if ((m = /^(\d+)\s+(\d+)\/(\d+)$/.exec(s))) return +m[1] + m[2] / m[3];
  if ((m = /^(\d+)\s*([½¼¾⅓⅔⅛])$/.exec(s))) return +m[1] + FRAC[m[2]];
  if ((m = /^(\d+)\/(\d+)$/.exec(s))) return m[2] > 0 ? m[1] / m[2] : NaN;
  if (FRAC[s]) return FRAC[s];
  return parseFloat(s);
}

const round = (n, step) => Math.max(step, Math.round(n / step) * step);
function nice(n) {
  if (n >= 100) return String(round(n, 5));
  if (n >= 10) return String(Math.round(n));
  return String(Math.round(n * 10) / 10);
}
function fraction(n) {
  const whole = Math.floor(n + 0.0001);
  const rest = n - whole;
  const opts = [[0, ''], [0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [0.75, '¾'], [1, '']];
  let best = opts[0];
  for (const o of opts) if (Math.abs(rest - o[0]) < Math.abs(rest - best[0])) best = o;
  const w = whole + (best[0] === 1 ? 1 : 0);
  return (w ? String(w) : '') + best[1] || '0';
}

function toMetric(kind, base, context) {
  if (kind === 'cup') {
    const d = DENSITY.find(([re]) => re.test(context));
    if (d) return massMetric((base / 240) * d[1]);
    return volMetric(base);
  }
  return kind === 'mass' ? massMetric(base) : volMetric(base);
}
const massMetric = (g) => (g >= 1000 ? `${nice(g / 1000)} kg` : `${g < 10 ? nice(g) : round(g, g >= 50 ? 5 : 1)}g`);
const volMetric = (ml) => (ml >= 1000 ? `${nice(ml / 1000)} litres` : `${ml < 10 ? nice(ml) : round(ml, ml >= 50 ? 5 : 1)}ml`);

function toUS(kind, base, context) {
  if (kind === 'mass') {
    // A '400g tin' is a pack size, not something to measure in cups
    const d = /\b(?:tins?|cans?|jars?|packs?|packets?|bags?|blocks?|tubs?)\b/.test(context) ? null : DENSITY.find(([re]) => re.test(context));
    if (d && base < 1500) return cups(base / d[1]);
    const oz = base / 28.35;
    return oz >= 16 ? `${nice(oz / 16)} lb` : `${oz < 2 ? nice(oz) : round(oz, 0.5)} oz`;
  }
  const ml = kind === 'cup' ? base : base;
  if (ml < 15) return `${nice(ml / 5)} tsp`;
  if (ml < 60) return `${nice(ml / 15)} tbsp`;
  return cups(ml / 240);
}
const cups = (c) => (c < 0.2 ? `${nice(c * 16)} tbsp` : `${fraction(c)} ${c > 1.1 ? 'cups' : 'cup'}`);

const QTY_RE = new RegExp(String.raw`(${NUM})(?:\s*(?:-|–|to)\s*(${NUM}))?\s*(${UNIT_WORDS})(?![a-z])`, 'gi');
const TEMP_RE = /(\d{2,3})\s*(?:°|º|˚|degrees?\s*)\s*([CF])\b(\s*fan)?|(\d{3})\s?([CF])\b(\s*fan)?/g;

// '100g/3½oz' or '100g (3½oz)': the recipe already gives both, so keep the right half
const DUAL_RE = new RegExp(String.raw`(${NUM})\s*(${UNIT_WORDS})\s*(?:\/\s*(${NUM})\s*(${UNIT_WORDS})|\(\s*(${NUM})\s*(${UNIT_WORDS})\s*\))(?![a-z])`, 'gi');
const isMetric = (u) => u && (u[2] === 1 || u[2] === 1000) && u[1] !== 'cup';
const joinQty = (n, u) => (u.length > 2 ? `${n} ${u}` : `${n}${u}`);

export function convertText(text, system) {
  if (!text || (system !== 'metric' && system !== 'us')) return text;
  const context = text.toLowerCase();
  let out = text.replace(DUAL_RE, (m, n1, u1, sn, su, pn, pu) => {
    const n2 = sn || pn, u2 = su || pu;
    const a = unitOf(u1), b = unitOf(u2);
    if (!a || !b || isMetric(a) === isMetric(b)) return m;
    const metricFirst = isMetric(a);
    const wantFirst = system === 'metric' ? metricFirst : !metricFirst;
    return wantFirst ? joinQty(n1, u1) : joinQty(n2, u2);
  });
  out = out.replace(QTY_RE, (m, a, b, unitWord) => {
    const u = unitOf(unitWord);
    if (!u) return m;
    const [, kind, factor] = u;
    // Already in the target system: leave it alone
    if (system === 'metric' && (kind === 'mass' ? factor === 1 || factor === 1000 : kind === 'vol' && factor !== 29.57 && factor !== 568)) return m;
    if (system === 'us' && (factor === 28.35 || factor === 453.6 || kind === 'cup' || factor === 29.57)) return m;
    const conv = (n) => (system === 'metric' ? toMetric(kind, n * factor, context) : toUS(kind, n * factor, context));
    const x = parseNum(a);
    if (!isFinite(x) || x <= 0) return m;
    if (b) {
      const y = parseNum(b);
      if (isFinite(y) && y > 0) {
        const lo = conv(x), hi = conv(y);
        const unit = hi.replace(/^[\d.¼½¾⅓⅔\s]+/, '');
        return `${lo.replace(unit, '').trim()}-${hi}`;
      }
    }
    return conv(x);
  });
  out = out.replace(TEMP_RE, (m, t1, s1, fan1, t2, s2, fan2) => {
    const t = +(t1 || t2), scale = (s1 || s2).toUpperCase(), fan = fan1 || fan2 || '';
    if (system === 'metric' && scale === 'F') return `${round((t - 32) * 5 / 9, 5)}°C${fan}`;
    if (system === 'us' && scale === 'C') return `${round(t * 9 / 5 + 32, 25)}°F${fan}`;
    return m;
  });
  return out;
}

// ---- Scaling an ingredient line to a different number of servings
// A line that starts with a weight or volume ('200g/7oz flour') has every
// weight and volume scaled. A line that starts with a plain count ('2 x 400g
// tins', '1 can (14 oz)') has only the count scaled: the sizes are per item.
// Anything else ('Flour, 200g') has its weights and volumes scaled
const LEAD_RE = new RegExp(String.raw`^(\s*)(${NUM})(?:(\s*(?:-|–|to)\s*)(${NUM}))?`);
const SCALE_QTY_RE = new RegExp(String.raw`(${NUM})(?:(\s*(?:-|–|to)\s*)(${NUM}))?(\s*)(${UNIT_WORDS})(?![a-z])`, 'gi');

function amount(n) {
  if (n >= 10) return String(Math.round(n));
  const whole = Math.floor(n + 0.0001);
  const opts = [[0, ''], [0.125, '⅛'], [0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [0.75, '¾'], [1, '']];
  let best = opts[0];
  for (const o of opts) if (Math.abs(n - whole - o[0]) < Math.abs(n - whole - best[0])) best = o;
  const w = whole + (best[0] === 1 ? 1 : 0);
  return (w ? String(w) : '') + best[1] || '⅛';
}
// Grams and millilitres read better as round numbers than as fractions
function metricAmount(n) {
  if (n >= 100) return String(round(n, 5));
  if (n >= 10) return String(Math.round(n));
  return String(Math.round(n * 10) / 10);
}

export function scaleText(text, factor) {
  if (!text || !(factor > 0) || Math.abs(factor - 1) < 1e-9) return text;
  const one = (s, metric) => {
    const x = parseNum(s);
    return isFinite(x) && x > 0 ? (metric ? metricAmount(x * factor) : amount(x * factor)) : s;
  };
  const lead = LEAD_RE.exec(text);
  const startsWithUnit = lead && new RegExp(String.raw`^\s*(?:${NUM})(?:\s*(?:-|–|to)\s*(?:${NUM}))?\s*(?:${UNIT_WORDS})(?![a-z])`, 'i').test(text);
  if (lead && !startsWithUnit) {
    const [m, sp, a, dash, b] = lead;
    return sp + one(a) + (b ? dash + one(b) : '') + text.slice(m.length);
  }
  return text.replace(SCALE_QTY_RE, (m, a, dash, b, gap, unit) => {
    const metric = !!(unitOf(unit) && isMetric(unitOf(unit)));
    return one(a, metric) + (b ? dash + one(b, metric) : '') + gap + unit;
  });
}

// The number of servings a recipe states ('4', 'Serves 4-6', 'Makes 12'): the
// first whole number, or 0 when there is none
export function baseServings(text) {
  const m = /(\d{1,3})/.exec(String(text || ''));
  const n = m ? +m[1] : 0;
  return n >= 1 && n <= 100 ? n : 0;
}
