// Coin: a made-up money app. Every person, shop and number in it is invented. It exists so Avec's demo canvas has an
// app of its own to show: capture.ts opens each screen here and takes its still.
//
// The address says what to show:
//   ?screen=home|send|request|activity|card|pots|profile   which screen (home by default)
//   &state=…                                                which state of it (see SCREENS below)
//   &device=phone|tablet                                    the layout (phone by default)
//   &appearance=dark|light                                  dark by default
//   &lane=main|send-redesign|activity-list&v=3              which branch, at which of its versions
// Without lane and v it shows the newest of main.

const params = new URLSearchParams(location.search);
const screen = params.get('screen') ?? 'home';
const state = params.get('state') ?? 'default';
const device = params.get('device') ?? 'phone';
const appearance = params.get('appearance') === 'light' ? 'light' : 'dark';
const lane = params.get('lane') ?? 'main';
const v = Number(params.get('v') ?? 99);

/** What changed when, per branch: the demo canvas's versions. The other two branches start from main's newest. */
const has = {
  freezeButton: lane === 'main' ? v >= 2 : true,
  bigBalance: lane === 'main' ? v >= 3 : true,
  sendPeople: lane === 'send-redesign' && v >= 2,
  dayCards: lane === 'activity-list' && v >= 2,
};

// People: each has a gradient of their own for an avatar, drawn from two hues.
const ME = { name: 'Rosa Lind', first: 'Rosa', tag: '@rosa', initials: 'RL', hues: [18, 340] };
const PEOPLE = {
  lena: { name: 'Lena Hart', first: 'Lena', tag: '@lenahart', initials: 'LH', hues: [265, 205] },
  omar: { name: 'Omar Diaz', first: 'Omar', tag: '@omar', initials: 'OD', hues: [150, 190] },
  ines: { name: 'Ines Kaya', first: 'Ines', tag: '@ineskaya', initials: 'IK', hues: [330, 25] },
  sam: { name: 'Sam Ortiz', first: 'Sam', tag: '@samo', initials: 'SO', hues: [45, 15] },
  noor: { name: 'Noor Vale', first: 'Noor', tag: '@noor', initials: 'NV', hues: [200, 250] },
  jun: { name: 'Jun Park', first: 'Jun', tag: '@junp', initials: 'JP', hues: [95, 160] },
};

// Shops: a glyph and a category colour each.
const CATS = {
  food: { name: 'Eating out', hue: 18 },
  groceries: { name: 'Groceries', hue: 145 },
  transport: { name: 'Transport', hue: 210 },
  fun: { name: 'Going out', hue: 285 },
  income: { name: 'Income', hue: 160 },
  people: { name: 'People', hue: 40 },
};
const SHOPS = {
  rye: { name: 'Rye & Co.', glyph: 'cup', cat: 'food' },
  greenline: { name: 'Greenline Market', glyph: 'basket', cat: 'groceries' },
  metro: { name: 'City Metro', glyph: 'train', cat: 'transport' },
  fieldwork: { name: 'Fieldwork Studio', glyph: 'briefcase', cat: 'income' },
  halo: { name: 'Halo Cinema', glyph: 'ticket', cat: 'fun' },
};

/** Activity, newest first. Positive is money in. */
const ACTIVITY = [
  { id: 'a1', day: 'Today', time: '12:41', who: 'lena', note: 'Dinner at Nori', amount: -32.5, cat: 'people' },
  { id: 'a2', day: 'Today', time: '10:08', shop: 'rye', note: 'Flat white', amount: -6.4, pending: true },
  { id: 'a3', day: 'Today', time: '08:52', shop: 'metro', note: 'Day pass', amount: -4.2 },
  { id: 'a4', day: 'Yesterday', time: '21:15', who: 'omar', note: 'Concert tickets', amount: 18, cat: 'people' },
  { id: 'a5', day: 'Yesterday', time: '18:30', shop: 'greenline', note: 'Groceries', amount: -27.85 },
  { id: 'a6', day: 'Yesterday', time: '13:02', who: 'ines', note: 'Rent split', amount: 45, cat: 'people' },
  { id: 'a7', day: 'Monday', time: '20:40', shop: 'halo', note: 'Two tickets', amount: -24 },
  { id: 'a8', day: 'Monday', time: '09:00', shop: 'fieldwork', note: 'Salary', amount: 2150 },
];

const POTS = [
  { id: 'lisbon', name: 'Lisbon in May', saved: 640, goal: 900, hue: 18, glyph: 'plane' },
  { id: 'bike', name: 'New bike', saved: 310, goal: 1200, hue: 265, glyph: 'bike' },
  { id: 'rainy', name: 'Rainy day', saved: 1480, goal: 2000, hue: 160, glyph: 'umbrella' },
];

const BALANCE = 2486.2;
/** The balance over the last 30 days, for the sparkline. */
const HISTORY = [2215, 2226, 2231, 2238, 2236, 2249, 2262, 2266, 2272, 2270, 2281, 2290, 2297, 2295, 2310, 2318, 2322, 2333, 2340, 2352, 2360, 2371, 2384, 2392, 2405, 2421, 2440, 2455, 2471, 2486];
/** Spending per day this week, Monday first; today is Wednesday. */
const WEEK = [{ d: 'M', n: 24 }, { d: 'T', n: 27.85 }, { d: 'W', n: 43.1 }, { d: 'T', n: 0 }, { d: 'F', n: 0 }, { d: 'S', n: 0 }, { d: 'S', n: 0 }];

// ——— Small pieces ———————————————————————————————————————————————————————————————————————————————————

const id = (name) => `data-id="${name}"`;
/** A boolean attribute, there only when true. */
const flag = (name, on) => (on ? `data-${name}` : '');
const fmt = (n) => Math.abs(n).toLocaleString('en-IE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A sum set in the display face: the currency sign smaller and raised, the cents smaller and raised. */
function money(n, { sign = false, cents = true, cls = '' } = {}) {
  const [int, dec] = fmt(n).split('.');
  const s = sign ? (n < 0 ? '−' : '+') : '';
  return `<span class="money ${cls}">${s ? `<span class="money-sign">${s}</span>` : ''}<span class="money-cur">€</span><span class="money-int">${int}</span>${cents ? `<span class="money-dec">.${dec}</span>` : ''}</span>`;
}
/** A sum in running text: tabular, no raised parts. */
const plain = (n, sign = true) => `${sign ? (n < 0 ? '−' : '+') : ''}€${fmt(n)}`;

// Icons: drawn for Coin on a 24 grid, one stroke weight (1.75), round ends.
const P = {
  home: 'M4 10.2 12 4l8 6.2V19a1.5 1.5 0 0 1-1.5 1.5H15v-5.2a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5.2H5.5A1.5 1.5 0 0 1 4 19z',
  activity: 'M3.5 12h3.2l2.6-6.5 5.2 13 2.6-6.5h3.4',
  card: 'M3 7.5A2.5 2.5 0 0 1 5.5 5h13A2.5 2.5 0 0 1 21 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5zM3 10h18M7 15h3',
  pot: 'M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 3v2M9 9.5c0-1 1.2-1.8 3-1.8s3 .8 3 1.8-1.2 1.5-3 1.8-3 .8-3 1.8 1.2 1.8 3 1.8 3-.8 3-1.8M12 6.5v1.2M12 15.3v1.2',
  you: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c1.3-3.7 4.2-5.6 7.5-5.6s6.2 1.9 7.5 5.6',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  back: 'M15 5l-7 7 7 7',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  chevron: 'M9.5 5.5 16 12l-6.5 6.5',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4 4',
  snow: 'M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.6 12 7l2.5-2.4M9.5 19.4 12 17l2.5 2.4',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  gauge: 'M4.5 17a8 8 0 1 1 15 0M12 13.5l3.5-4',
  lock: 'M6.5 11h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z',
  wave: 'M8.5 8.5a5 5 0 0 1 0 7M12 6a8.5 8.5 0 0 1 0 12M15.5 3.5a12 12 0 0 1 0 17',
  bell: 'M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4',
  shield: 'M12 3.5 5 6v5.5c0 4.2 3 7.6 7 9 4-1.4 7-4.8 7-9V6z',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.6 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .9-1 1.5v.5M12 16.8v.2',
  scan: 'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16',
  share: 'M12 15V4M8 7.5 12 4l4 3.5M7 11H5.5v8.5h13V11H17',
  split: 'M6.5 4v3.5a5.5 5.5 0 0 0 5.5 5.5 5.5 5.5 0 0 0 5.5-5.5V4M12 13v7M4 6.5 6.5 4 9 6.5M15 6.5 17.5 4 20 6.5',
  backspace: 'M9 6h10a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 18H9l-5.5-6zM12 9.5l5 5M17 9.5l-5 5',
  note: 'M5 19.5V5.5A1.5 1.5 0 0 1 6.5 4h11A1.5 1.5 0 0 1 19 5.5v9l-5 5H6.5A1.5 1.5 0 0 1 5 19.5zM14 19.5V15a1 1 0 0 1 1-1h4M8.5 8.5h7M8.5 12h4',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5V12l3 2',
  filter: 'M4 7h16M7 12h10M10 17h4',
  // Shop and pot glyphs.
  cup: 'M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10.5h1.5a2.5 2.5 0 0 1 0 5H16M8.5 3.5c-.6.8-.6 1.7 0 2.5M12 3.5c-.6.8-.6 1.7 0 2.5',
  basket: 'M4 10h16l-1.6 8.3a1.5 1.5 0 0 1-1.5 1.2H7.1a1.5 1.5 0 0 1-1.5-1.2zM8 10l3-6M16 10l-3-6M9.5 13.5v3M14.5 13.5v3',
  train: 'M7 4h10a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V6a2 2 0 0 1 2-2zM5 11h14M9 14.5h.01M15 14.5h.01M8 18l-2 3M16 18l2 3',
  briefcase: 'M4 8.5A1.5 1.5 0 0 1 5.5 7h13A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5zM9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M4 12.5h16',
  ticket: 'M4 7.5A1.5 1.5 0 0 1 5.5 6h13A1.5 1.5 0 0 1 20 7.5V10a2 2 0 0 0 0 4v2.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5V14a2 2 0 0 0 0-4zM14 6v12',
  plane: 'M10.5 13.5 4 11l1.5-1.5 7 1 4-4c.8-.8 2.2-1 2.9-.4.6.7.4 2.1-.4 2.9l-4 4 1 7L15.5 21l-2.5-6.5-3 3v2.5L8.5 21l-1-3.5L4 16.5 5 15h2.5z',
  bike: 'M6 18a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM18 18a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM6 14.5 9.5 8h5L18 14.5M12 14.5 9.5 8M8.5 5.5h2.5M14.5 8l-1-2.5h2',
  umbrella: 'M3.5 12a8.5 8.5 0 0 1 17 0zM12 12v6a2 2 0 0 1-4 0M12 3.5V2.5',
};
const icon = (name, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[name]}"/></svg>`;

/** The Coin mark: a coin's rim opened into a C, and the coin's dot. */
const mark = (size = 28) => `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true">
  <path d="M25.4 9.2A11.5 11.5 0 1 0 25.4 22.8" fill="none" stroke="currentColor" stroke-width="5.2" stroke-linecap="round"/>
  <circle cx="16" cy="16" r="3.4" fill="currentColor"/></svg>`;

/** An avatar: the person's own gradient, a soft highlight, and their initials. */
function avatar(p, size = 44, cls = '') {
  const [a, b] = p.hues;
  return `<span class="avatar ${cls}" style="--s:${size}px;--a:${a};--b:${b}"><span>${p.initials}</span></span>`;
}
/** A shop's tile: its category's tint and its glyph. */
function shopTile(shop, size = 44) {
  const hue = CATS[shop.cat].hue;
  return `<span class="tile" style="--s:${size}px;--h:${hue}">${icon(shop.glyph)}</span>`;
}
/** A progress ring with a glyph in it. */
function ring(fraction, hue, glyph, size = 52) {
  const r = 22, c = 2 * Math.PI * r;
  return `<span class="ring" style="--s:${size}px;--h:${hue}"><svg viewBox="0 0 52 52" aria-hidden="true">
    <circle cx="26" cy="26" r="${r}" class="ring-track"/>
    <circle cx="26" cy="26" r="${r}" class="ring-fill" stroke-dasharray="${(c * fraction).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 26 26)"/>
  </svg>${icon(glyph)}</span>`;
}

function statusBar() {
  return `<div class="status" aria-hidden="true"><span class="status-time">9:41</span><span class="status-right">
    <svg width="18" height="12" viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>
    <svg width="16" height="12" viewBox="0 0 16 12"><path d="M8 11.5 5.6 8.9a3.4 3.4 0 0 1 4.8 0zM3.4 6.7a6.6 6.6 0 0 1 9.2 0l-1.4 1.5a4.6 4.6 0 0 0-6.4 0zM1.2 4.5a9.8 9.8 0 0 1 13.6 0l-1.4 1.4a7.8 7.8 0 0 0-10.8 0z"/></svg>
    <svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.8" fill="none" stroke="currentColor" opacity=".4"/><rect x="2.5" y="2.5" width="17" height="8" rx="2.2"/><path d="M25 4.5v4a2 2 0 0 0 0-4z" opacity=".45"/></svg>
  </span></div>`;
}
const homeIndicator = () => `<div class="home-indicator" aria-hidden="true"></div>`;

function tabBar(active) {
  const tabs = [['home', 'Home', 'home'], ['pots', 'Pots', 'pot'], ['activity', 'Activity', 'activity'], ['card', 'Card', 'card'], ['profile', 'You', 'you']];
  return `<nav class="tabbar" aria-label="Coin">${tabs.map(([s, label, ic]) => `<a class="tab" href="?screen=${s}" ${s === active ? 'aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></a>`).join('')}</nav>`;
}

/** A small chart of the balance over a month: a line and a soft fill under it. */
function sparkline(width = 140, height = 44) {
  const min = Math.min(...HISTORY), max = Math.max(...HISTORY);
  const pts = HISTORY.map((n, i) => [(i / (HISTORY.length - 1)) * width, height - 4 - ((n - min) / (max - min)) * (height - 10)]);
  // A smooth curve through the points (Catmull–Rom, as cubic Béziers).
  const d = pts.map(([x, y], i) => {
    if (!i) return `M${x.toFixed(1)} ${y.toFixed(1)}`;
    const [x0, y0] = pts[i - 2] ?? pts[i - 1], [x1, y1] = pts[i - 1], [x3, y3] = pts[i + 1] ?? [x, y];
    const c1 = [x1 + (x - x0) / 6, y1 + (y - y0) / 6], c2 = [x - (x3 - x1) / 6, y - (y3 - y1) / 6];
    return `C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join('');
  const [lx, ly] = pts.at(-1);
  return `<svg class="spark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">
    <defs><linearGradient id="sparkfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".28"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>
    <path d="${d}L${width} ${height}L0 ${height}z" fill="url(#sparkfill)"/>
    <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${lx}" cy="${ly}" r="3.5" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/></svg>`;
}

/** Spending per day this week, today lit. */
function weekBars() {
  const max = Math.max(...WEEK.map((w) => w.n));
  return `<div class="week" aria-label="Spending this week">${WEEK.map((w, i) => `<span class="week-day" ${flag('today', i === 2)} ${flag('future', i > 2)}><span class="week-bar" style="--f:${i > 2 ? 0.06 : Math.max(0.06, w.n / max)}"></span><span class="week-label">${w.d}</span></span>`).join('')}</div>`;
}

/** One row of activity: who or where, what for, and the sum. */
function row(a, { detail = false } = {}) {
  const p = a.who ? PEOPLE[a.who] : null;
  const shop = a.shop ? SHOPS[a.shop] : null;
  const title = p ? p.name : shop.name;
  const lead = p ? avatar(p, 44) : shopTile(shop, 44);
  const sub = a.pending ? `<span class="pending-dot"></span>Pending · ${a.note}` : a.note;
  return `<a class="row" href="?screen=activity&state=detail" ${detail ? 'data-selected' : ''} ${id(`Activity.row.${a.id}`)}>
    ${lead}<span class="row-text"><span class="row-title">${title}</span><span class="row-sub">${sub}</span></span>
    <span class="row-amount" ${flag('in', a.amount > 0)} ${flag('pending', a.pending)}>${plain(a.amount)}</span></a>`;
}

const dayTotal = (day) => ACTIVITY.filter((a) => a.day === day).reduce((s, a) => s + a.amount, 0);

// ——— Screens ————————————————————————————————————————————————————————————————————————————————————————

function homeHeader() {
  return `<header class="top">
    <a class="top-me" href="?screen=profile" aria-label="You">${avatar(ME, 36)}</a>
    <span class="top-brand">${mark(22)}<span>coin</span></span>
    <a class="icon-button" href="#" aria-label="Notifications">${icon('bell')}<span class="badge-dot"></span></a>
  </header>`;
}

function balanceBlock() {
  if (has.bigBalance) {
    return `<section class="hero" ${id('Home.balance')}>
      <p class="eyebrow">Balance</p>
      ${money(BALANCE, { cls: 'money-hero' })}
      <div class="hero-foot"><p class="hero-delta"><span class="delta-up">${icon('up')}+€271.30</span> this month</p>${sparkline(92, 30)}</div>
      <div class="hero-actions">
        <a class="pill pill-accent pill-big" href="?screen=send&state=amount" ${id('Home.send')}>${icon('up')}Send</a>
        <a class="pill pill-soft pill-big" href="?screen=request" ${id('Home.request')}>${icon('down')}Request</a>
      </div>
    </section>`;
  }
  return `<section class="hero hero-small" ${id('Home.balance')}>
    <div class="hero-row">
      <div><p class="eyebrow">Balance</p>${money(BALANCE, { cls: 'money-mid' })}</div>
      ${sparkline(112, 40)}
    </div>
  </section>
  <section class="quick">
    <a class="quick-item" href="?screen=send&state=amount" ${id('Home.send')}><span class="quick-icon">${icon('up')}</span>Send</a>
    <a class="quick-item" href="?screen=request" ${id('Home.request')}><span class="quick-icon">${icon('down')}</span>Request</a>
    <a class="quick-item" href="#"><span class="quick-icon">${icon('plus')}</span>Add</a>
    <a class="quick-item" href="#"><span class="quick-icon">${icon('split')}</span>Split</a>
  </section>`;
}

function potsStrip() {
  return `<section class="block">
    <div class="block-head"><h2>Pots</h2><a class="link" href="?screen=pots">€${POTS.reduce((s, p) => s + p.saved, 0).toLocaleString('en-IE')} saved</a></div>
    <div class="pots-strip">${POTS.map((p) => `<a class="pot-chip" href="?screen=pots" style="--h:${p.hue}">${ring(p.saved / p.goal, p.hue, p.glyph, 44)}<span class="pot-chip-text"><span class="pot-chip-name">${p.name}</span><span class="pot-chip-sum">€${p.saved.toLocaleString('en-IE')}</span></span></a>`).join('')}</div>
  </section>`;
}

function splitRow() {
  return `<a class="split" href="#">
    <span class="stack">${avatar(PEOPLE.lena, 32)}${avatar(PEOPLE.omar, 32)}${avatar(PEOPLE.jun, 32)}</span>
    <span class="split-text"><span class="split-title">Dinner at Nori</span><span class="split-sub">Split 4 ways · Lena paid</span></span>
    <span class="split-owed">€16.25<span>you owe</span></span>
  </a>`;
}

function recent(count = 4) {
  return `<section class="block">
    <div class="block-head"><h2>Recent</h2><a class="link" href="?screen=activity" ${id('Home.seeAll')}>See all</a></div>
    <div class="list">${ACTIVITY.slice(0, count).map((a) => row(a)).join('')}</div>
  </section>`;
}

function home() {
  if (state === 'new') return homeNew();
  if (device === 'tablet') return homeTablet();
  return `${statusBar()}<main class="scroll">${homeHeader()}${balanceBlock()}${splitRow()}${potsStrip()}${recent(has.bigBalance ? 3 : 4)}</main>${tabBar('home')}${homeIndicator()}`;
}

function homeNew() {
  const steps = [['Get your card', 'Ready in Wallet in a minute', true], ['Add money', 'From any bank, free', false], ['Invite a friend', 'You both get €10', false]];
  return `${statusBar()}<main class="scroll">${homeHeader()}
    <section class="hero hero-new" ${id('Home.balance')}>
      <p class="eyebrow">Balance</p>${money(0, { cls: 'money-hero money-empty' })}
      <a class="pill pill-accent pill-big pill-wide" href="#">${icon('plus')}Add money</a>
    </section>
    <section class="empty">
      <svg class="empty-art" width="72" height="64" viewBox="0 0 72 64" aria-hidden="true">
        <ellipse cx="36" cy="54" rx="24" ry="7" class="ea-a"/><ellipse cx="36" cy="47" rx="24" ry="7" class="ea-b"/>
        <circle cx="36" cy="22" r="17" class="ea-coin"/><path d="M42.5 16.5a8.5 8.5 0 1 0 0 11" class="ea-c"/>
      </svg>
      <span class="row-text"><span class="empty-title">No payments yet</span><span class="empty-sub">Your first one shows up here.</span></span>
    </section>
    <section class="setup">
      <div class="setup-head"><h2>Set up Coin</h2><span class="setup-count">1 of 3</span></div>
      <div class="setup-bar"><span style="--f:.333"></span></div>
      ${steps.map(([t, s, done]) => `<div class="setup-step" ${flag('done', done)}><span class="setup-check">${done ? icon('check') : ''}</span><span class="row-text"><span class="row-title">${t}</span><span class="row-sub">${s}</span></span>${icon('chevron', 'i-dim')}</div>`).join('')}
    </section>

  </main>${tabBar('home')}${homeIndicator()}`;
}

function homeTablet() {
  return `${statusBar()}<div class="tablet">
    ${sidebar('home')}
    <main class="tablet-main">
      <header class="tablet-head"><div><p class="eyebrow">Wednesday 2 December</p><h1 class="title">Good morning, ${ME.first}</h1></div><a class="icon-button" href="#" aria-label="Notifications">${icon('bell')}<span class="badge-dot"></span></a></header>
      <section class="panel panel-hero" ${id('Home.balance')}>
        <div class="panel-hero-text">
          <p class="eyebrow">Balance</p>${money(BALANCE, { cls: has.bigBalance ? 'money-hero' : 'money-mid' })}
          <p class="hero-delta"><span class="delta-up">${icon('up')}+€271.30</span> this month</p>
          <div class="hero-actions"><a class="pill pill-accent pill-big" href="?screen=send&state=amount" ${id('Home.send')}>${icon('up')}Send</a><a class="pill pill-soft pill-big" href="?screen=request" ${id('Home.request')}>${icon('down')}Request</a></div>
        </div>
        <div class="panel-spark">${sparkline(300, 150)}</div>
      </section>
      <div class="tablet-grid">
        <section class="panel panel-tall">
          <div class="block-head"><h2>Recent</h2><a class="link" href="?screen=activity" ${id('Home.seeAll')}>See all</a></div>
          <div class="list">${ACTIVITY.slice(0, 6).map((a) => row(a)).join('')}</div>
        </section>
        <section class="panel">
          <div class="block-head"><h2>Pots</h2><a class="link" href="?screen=pots">€2,430</a></div>
          <div class="pot-rows">${POTS.map((p) => `<a class="pot-row" href="?screen=pots">${ring(p.saved / p.goal, p.hue, p.glyph, 48)}<span class="row-text"><span class="row-title">${p.name}</span><span class="row-sub">€${(p.goal - p.saved).toLocaleString('en-IE')} to go</span></span><span class="pot-row-sum">€${p.saved.toLocaleString('en-IE')}</span></a>`).join('')}</div>
        </section>
        <section class="panel panel-week"><div class="spend-head"><div><p class="eyebrow">Spent this week</p>${money(94.95, { cls: 'money-mid' })}</div><span class="spend-vs">${icon('down')}12%</span></div>${weekBars()}</section>
      </div>
    </main>
  </div>${homeIndicator()}`;
}

function sidebar(active) {
  const items = [['home', 'Home', 'home'], ['pots', 'Pots', 'pot'], ['activity', 'Activity', 'activity'], ['card', 'Card', 'card'], ['profile', 'You', 'you']];
  return `<nav class="sidebar" aria-label="Coin"><span class="sidebar-brand">${mark(30)}</span>
    ${items.map(([s, label, ic]) => `<a class="side-item" href="?screen=${s}" ${s === active ? 'aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></a>`).join('')}
    <span class="sidebar-me">${avatar(ME, 40)}</span>
  </nav>`;
}

// Send: who, how much, a look before it goes, and the moment it went.
const keypad = () => `<div class="keypad">${['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del'].map((k) => `<button class="key" type="button" ${k === 'del' ? 'aria-label="Delete"' : ''}>${k === 'del' ? icon('backspace') : k}</button>`).join('')}</div>`;

function navBar(title, { back = '?screen=home', close = false, right = '' } = {}) {
  return `<header class="nav"><a class="icon-button" href="${back}" aria-label="${close ? 'Close' : 'Back'}">${icon(close ? 'close' : 'back')}</a><span class="nav-title">${title}</span>${right || '<span class="nav-spacer"></span>'}</header>`;
}

function sendPeople() {
  const recent = ['lena', 'omar', 'ines', 'sam', 'noor'];
  return `${statusBar()}<main class="scroll">${navBar('Send', { close: true })}
    <label class="search">${icon('search')}<input type="search" name="to" placeholder="Name, @tag or phone…" aria-label="Who to pay" autocomplete="off" spellcheck="false" /></label>
    <section class="block"><div class="block-head"><h2>Recent</h2></div>
      <div class="people-row">${recent.map((k) => `<a class="person" href="?screen=send&state=amount">${avatar(PEOPLE[k], 60)}<span>${PEOPLE[k].first}</span></a>`).join('')}</div></section>
    <section class="block"><div class="block-head"><h2>Everyone</h2></div>
      <div class="list">${Object.values(PEOPLE).map((p) => `<a class="row" href="?screen=send&state=amount">${avatar(p, 44)}<span class="row-text"><span class="row-title">${p.name}</span><span class="row-sub">${p.tag}</span></span>${icon('chevron', 'i-dim')}</a>`).join('')}</div></section>
  </main>${homeIndicator()}`;
}

function sendAmount({ request = false } = {}) {
  const amount = 24;
  const to = PEOPLE.lena;
  const people = has.sendPeople && !request
    ? `<div class="pick" ${id('Send.to')}>${['lena', 'omar', 'ines', 'sam', 'noor'].map((k) => `<span class="pick-person" ${k === 'lena' ? 'data-on' : ''}>${avatar(PEOPLE[k], 52)}${k === 'lena' ? `<span class="pick-tick">${icon('check')}</span>` : ''}<span>${PEOPLE[k].first}</span></span>`).join('')}</div>`
    : request
      ? `<a class="to" href="?screen=send&state=people"><span class="to-label">From</span><span class="to-add">${icon('plus')}Choose people</span></a>`
      : `<a class="to" href="?screen=send&state=people" ${id('Send.to')}><span class="to-label">To</span>${avatar(to, 28)}<span class="to-name">${to.name}</span>${icon('chevron', 'i-dim')}</a>`;
  const quick = has.sendPeople && !request ? `<div class="quick-amounts">${[5, 10, 20, 50].map((n) => `<span class="chip" ${n === 20 ? '' : ''}>€${n}</span>`).join('')}</div>` : '';
  const button = request
    ? `<a class="pill pill-accent pill-big pill-wide" href="#" ${id('Request.button')}>Request €${amount}</a>`
    : `<a class="pill pill-accent pill-big pill-wide" href="?screen=send&state=confirm" ${id('Send.button')}>${has.sendPeople ? `Send €${amount} to ${to.first}` : 'Review payment'}</a>`;
  return `${statusBar()}<main class="amount-screen" ${flag('request', request)} ${flag('people', (has.sendPeople && !request))}>
    ${navBar(request ? 'Request' : 'Send', { close: true, right: request ? `<a class="icon-button" href="#" aria-label="Share your tag">${icon('share')}</a>` : `<a class="icon-button" href="#" aria-label="Scan a tag">${icon('scan')}</a>` })}
    ${people}
    <div class="amount" ${id(request ? 'Request.amount' : 'Send.amount')}><span class="amount-figure">${money(amount, { cents: false, cls: 'money-key' })}<span class="amount-caret"></span></span>
    <p class="amount-sub">${request ? `Your tag <b>${ME.tag}</b> · anyone can pay it` : `${plain(BALANCE, false)} available`}</p></div>
    ${quick}
    <span class="note-field">${icon('note')}${request ? 'What’s it for?' : 'Dinner at Nori'}</span>
    ${keypad()}
    <div class="amount-actions">${button}</div>
  </main>${homeIndicator()}`;
}

function sendConfirm() {
  const to = PEOPLE.lena;
  return `${sendAmount()}<div class="scrim"></div>
  <section class="sheet" aria-label="Check and send"><span class="grabber"></span>
    <div class="confirm-who">${avatar(to, 72)}<span class="confirm-badge">${icon('up')}</span></div>
    <p class="confirm-line">You’re sending</p>
    ${money(24, { cls: 'money-confirm' })}
    <p class="confirm-to">to <b>${to.name}</b> <span class="dim">${to.tag}</span></p>
    <div class="facts">
      <div class="fact"><span>From</span><span class="fact-value">${mark(16)}Coin balance</span></div>
      <div class="fact"><span>Note</span><span class="fact-value">Dinner at Nori</span></div>
      <div class="fact"><span>Arrives</span><span class="fact-value"><span class="live-dot"></span>Instantly</span></div>
    </div>
    <a class="pill pill-accent pill-big pill-wide" href="?screen=send&state=sent" ${id('Send.confirm')}>Send €24.00</a>
  </section>${homeIndicator()}`;
}

function sendSent() {
  const bits = [[-118, -86, 16, 30], [112, -100, 12, -20], [-150, 6, 10, 60], [148, -14, 20, 15], [-104, 92, 12, -35], [120, 86, 14, 40], [-40, -132, 9, 0], [46, -138, 13, 70], [-170, -56, 7, 0], [176, 50, 8, 0]];
  return `${statusBar()}<main class="sent">
    <div class="sent-burst" aria-hidden="true">${bits.map(([x, y, s, r]) => `<span class="bit" style="--x:${x}px;--y:${y}px;--s:${s}px;--r:${r}deg"></span>`).join('')}
      <span class="sent-disc">${icon('check')}</span></div>
    ${money(24, { cls: 'money-sent' })}
    <p class="sent-line">sent to Lena</p>
    <p class="sent-sub">She’ll see it now, with your note “Dinner at Nori”.</p>
    <div class="sent-actions"><a class="pill pill-soft pill-big" href="#">${icon('split')}Split another</a><a class="pill pill-ink pill-big" href="?screen=home" ${id('Send.done')}>Done</a></div>
  </main>${homeIndicator()}`;
}

function send() {
  if (state === 'people') return sendPeople();
  if (state === 'confirm') return sendConfirm();
  if (state === 'sent') return sendSent();
  return sendAmount();
}

// Activity.
const FILTERS = ['All', 'In', 'Out', 'Card', 'Pending'];
function activity() {
  if (device === 'tablet') return activityTablet();
  const list = activityList();
  const body = `${statusBar()}<main class="scroll">
    <header class="page-head"><h1 class="title">Activity</h1><a class="icon-button" href="#" aria-label="Search">${icon('search')}</a></header>
    ${has.dayCards ? `<section class="spend" ${id('Activity.week')}><div class="spend-head"><div><p class="eyebrow">Spent this week</p>${money(94.95, { cls: 'money-mid' })}</div><span class="spend-vs">${icon('down')}12% on last week</span></div>${weekBars()}</section>` : ''}
    <div class="chips" ${id('Activity.filters')}>${FILTERS.map((f, i) => `<span class="chip" ${i === 0 ? 'data-on' : ''}>${f}</span>`).join('')}</div>
    ${list}
  </main>${tabBar('activity')}${homeIndicator()}`;
  if (state === 'detail') return `${body}<div class="scrim"></div>${detailSheet()}${homeIndicator()}`;
  return body;
}

function activityList() {
  const days = [...new Set(ACTIVITY.map((a) => a.day))];
  if (has.dayCards) {
    return days.map((day) => {
      const t = dayTotal(day);
      return `<section class="day-card" ${id(`Activity.day.${day.toLowerCase()}`)}><div class="day-head"><span>${day}</span><span class="day-total" ${flag('in', t > 0)}>${plain(t)}</span></div>
        <div class="list">${ACTIVITY.filter((a) => a.day === day).map((a) => row(a)).join('')}</div></section>`;
    }).join('');
  }
  return days.map((day) => `<section class="day" ${id(`Activity.day.${day.toLowerCase()}`)}><h3 class="day-label">${day}</h3><div class="list">${ACTIVITY.filter((a) => a.day === day).map((a) => row(a)).join('')}</div></section>`).join('');
}

function detailSheet(inline = false) {
  const a = ACTIVITY[1];
  const shop = SHOPS[a.shop];
  return `<section class="${inline ? 'detail-panel' : 'sheet'}" aria-label="Payment" ${id('Activity.detail')}>${inline ? '' : '<span class="grabber"></span>'}
    <div class="detail-top">${shopTile(shop, 64)}<p class="detail-name">${shop.name}</p><p class="detail-when">Today, ${a.time}</p></div>
    ${money(a.amount, { cls: 'money-detail' })}
    <span class="status-pill"><span class="pending-dot"></span>Pending · clears tonight</span>
    <div class="facts">
      <div class="fact"><span>Card</span><span class="fact-value">Coin card ·· 4821</span></div>
      <div class="fact"><span>Category</span><span class="fact-value"><span class="cat-dot" style="--h:${CATS.food.hue}"></span>${CATS.food.name}</span></div>
      <div class="fact"><span>Note</span><span class="fact-value">${a.note}</span></div>
    </div>
    <div class="detail-actions"><a class="pill pill-soft pill-big" href="#">${icon('split')}Split</a><a class="pill pill-soft pill-big" href="#">${icon('help')}Help</a></div>
  </section>`;
}

function activityTablet() {
  return `${statusBar()}<div class="tablet">${sidebar('activity')}
    <main class="tablet-main tablet-split">
      <div class="tablet-col">
        <header class="page-head"><h1 class="title">Activity</h1></header>
        ${has.dayCards ? `<section class="spend" ${id('Activity.week')}><div class="spend-head"><div><p class="eyebrow">Spent this week</p>${money(94.95, { cls: 'money-mid' })}</div><span class="spend-vs">${icon('down')}12% on last week</span></div>${weekBars()}</section>` : ''}
        <div class="chips" ${id('Activity.filters')}>${FILTERS.map((f, i) => `<span class="chip" ${i === 0 ? 'data-on' : ''}>${f}</span>`).join('')}</div>
        ${activityList()}
      </div>
      <div class="tablet-col tablet-detail">${detailSheet(true)}</div>
    </main></div>${homeIndicator()}`;
}

// Card.
function cardFace(frozen) {
  return `<div class="cardface" ${flag('frozen', frozen)} ${id('Card.face')}>
    <svg class="cardface-art" viewBox="0 0 340 214" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      ${[0, 1, 2, 3, 4, 5, 6].map((i) => `<circle cx="300" cy="-10" r="${60 + i * 34}" fill="none" stroke="currentColor" stroke-width="${10 - i}" opacity="${0.22 - i * 0.025}"/>`).join('')}
    </svg>
    <span class="cardface-brand">${mark(26)}<span>coin</span></span>
    <svg class="cardface-wave" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="${P.wave}"/></svg>
    <span class="chip-art" aria-hidden="true"><svg viewBox="0 0 44 34"><rect x=".5" y=".5" width="43" height="33" rx="7"/><path d="M15 .5v33M29 .5v33M.5 12h14M29 12h14.5M.5 22h14M29 22h14.5M15 17h14"/></svg></span>
    <span class="cardface-number">•••• 4821</span>
    <span class="cardface-name">Rosa Lind</span>
    ${frozen ? `<span class="frost">${icon('snow')}Frozen</span>` : ''}
  </div>`;
}

function card() {
  const frozen = state === 'frozen';
  const spent = 412.6, limit = 1500;
  const freeze = has.freezeButton
    ? `<div class="card-actions">
        <a class="action-tile" href="?screen=card&state=${frozen ? 'default' : 'frozen'}" ${flag('on', frozen)} ${id('Card.freeze')}>${icon('snow')}<span>${frozen ? 'Unfreeze' : 'Freeze'}</span></a>
        <a class="action-tile" href="#" ${id('Card.details')}>${icon('eye')}<span>Details</span></a>
        <a class="action-tile" href="#">${icon('lock')}<span>PIN</span></a>
      </div>`
    : `<div class="card-actions card-actions-two"><a class="action-tile" href="#" ${id('Card.details')}>${icon('eye')}<span>Show details</span></a><a class="action-tile" href="#">${icon('lock')}<span>PIN</span></a></div>`;
  const toggles = [
    ...(has.freezeButton ? [] : [['snow', 'Freeze card', frozen, 'Card.freeze']]),
    ['globe', 'Online payments', !frozen, ''], ['wave', 'Contactless', !frozen, ''], ['clock', 'Cash withdrawals', false, ''],
  ];
  return `${statusBar()}<main class="scroll">
    <header class="page-head"><h1 class="title">Card</h1><span class="tag-pill">Virtual</span></header>
    ${cardFace(frozen)}
    ${freeze}
    <section class="limit" ${id('Card.limit')}><div class="limit-head"><span class="row-title">Spent this month</span><span class="limit-of">${plain(spent, false)} <span class="dim">of ${plain(limit, false)}</span></span></div>
      <div class="limit-bar"><span style="--f:${spent / limit}"></span></div><p class="row-sub">Your own limit. Change it any time.</p></section>
    <section class="group">${toggles.map(([ic, label, on, did]) => `<div class="setting" ${did ? id(did) : ''}><span class="setting-icon">${icon(ic)}</span><span class="row-title">${label}</span><span class="switch" ${flag('on', on)}></span></div>`).join('')}</section>
  </main>${tabBar('card')}${homeIndicator()}`;
}

// Pots.
function potCard(p) {
  const left = p.goal - p.saved;
  return `<a class="pot-card" href="#" style="--h:${p.hue}">${ring(p.saved / p.goal, p.hue, p.glyph, 56)}
    <span class="pot-name">${p.name}</span>${money(p.saved, { cents: false, cls: 'money-pot' })}
    <span class="pot-goal">€${left.toLocaleString('en-IE')} to go · ${Math.round((p.saved / p.goal) * 100)}%</span></a>`;
}
function pots() {
  const total = POTS.reduce((s, p) => s + p.saved, 0);
  return `${statusBar()}<main class="scroll">
    <header class="page-head"><h1 class="title">Pots</h1><a class="icon-button" href="#" aria-label="New pot">${icon('plus')}</a></header>
    <section class="pots-total" ${id('Pots.total')}><p class="eyebrow">Saved in pots</p>${money(total, { cents: false, cls: 'money-mid' })}<p class="row-sub">+€86 this month, €40 of it from round-ups</p></section>
    <div class="pots-grid">${POTS.map(potCard).join('')}<a class="pot-card pot-new" href="#"><span class="pot-new-plus">${icon('plus')}</span><span class="pot-name">New pot</span><span class="pot-goal">Save for something</span></a></div>
    <section class="group"><div class="setting"><span class="setting-icon">${icon('pot')}</span><span class="row-text"><span class="row-title">Round-ups</span><span class="row-sub">Spends round up into Rainy day</span></span><span class="switch" data-on></span></div></section>
  </main>${tabBar('pots')}${homeIndicator()}`;
}

// You: a tag of Coin's own (dots on rings round the mark), and settings.
function coinTag() {
  // Dots on four rings, on or off by a fixed pattern, and three arcs on the outer ring that say which way is up.
  const dots = [];
  let seed = 11;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  for (let r = 0; r < 4; r++) {
    const radius = 40 + r * 13;
    const n = Math.round((2 * Math.PI * radius) / 12.5);
    for (let k = 0; k < n; k++) {
      if (rnd() < 0.34) continue;
      const t = (k / n) * 2 * Math.PI;
      dots.push(`<circle cx="${(110 + radius * Math.cos(t)).toFixed(1)}" cy="${(110 + radius * Math.sin(t)).toFixed(1)}" r="3.6"/>`);
    }
  }
  const arc = (from, to) => {
    const R = 96, a = (from * Math.PI) / 180, b = (to * Math.PI) / 180;
    return `<path d="M${(110 + R * Math.cos(a)).toFixed(1)} ${(110 + R * Math.sin(a)).toFixed(1)}A${R} ${R} 0 0 1 ${(110 + R * Math.cos(b)).toFixed(1)} ${(110 + R * Math.sin(b)).toFixed(1)}"/>`;
  };
  return `<svg class="coin-tag" viewBox="0 0 220 220" aria-hidden="true"><g class="coin-tag-dots">${dots.join('')}</g>
    <g class="coin-tag-arcs">${arc(-120, -60)}${arc(0, 60)}${arc(120, 180)}</g>
    <circle cx="110" cy="110" r="27" class="coin-tag-center"/><g transform="translate(94 94)" class="coin-tag-mark"><path d="M25.4 9.2A11.5 11.5 0 1 0 25.4 22.8" fill="none" stroke-width="5.2" stroke-linecap="round"/><circle cx="16" cy="16" r="3.4"/></g></svg>`;
}
function profile() {
  const rows = [['bell', 'Notifications', 'All on'], ['shield', 'Privacy and security', 'Face ID'], ['card', 'Linked bank', 'Bank ·· 0193'], ['help', 'Help', '']];
  return `${statusBar()}<main class="scroll">
    <header class="nav"><span class="nav-spacer"></span><span class="nav-title"></span><a class="icon-button" href="#" aria-label="Scan">${icon('scan')}</a></header>
    <section class="me">${avatar(ME, 84, 'avatar-ringed')}<h1 class="title">${ME.name}</h1><p class="me-tag">${ME.tag}</p></section>
    <section class="tag-card" ${id('Profile.tag')}>${coinTag()}<p class="row-sub">Show this to get paid. coin.me/rosa</p>
      <div class="tag-actions"><a class="pill pill-soft" href="#">${icon('share')}Share</a><a class="pill pill-soft" href="#">${icon('scan')}Scan</a></div></section>
    <section class="group">${rows.map(([ic, label, value]) => `<a class="setting" href="#"><span class="setting-icon">${icon(ic)}</span><span class="row-title">${label}</span><span class="setting-value">${value}</span>${icon('chevron', 'i-dim')}</a>`).join('')}</section>
  </main>${tabBar('profile')}${homeIndicator()}`;
}

function request() { return sendAmount({ request: true }); }

const SCREENS = { home, send, request, activity, card, pots, profile };
document.documentElement.dataset.theme = appearance;
document.documentElement.dataset.device = device;
document.querySelector('meta[name="theme-color"]').setAttribute('content', appearance === 'dark' ? '#0b0b0d' : '#f2f0ec');
document.getElementById('app').innerHTML = (SCREENS[screen] ?? home)();
document.fonts.ready.then(() => document.documentElement.setAttribute('data-ready', ''));
