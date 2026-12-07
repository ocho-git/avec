// Coin: a made-up money app. Every person, shop and number in it is invented. It exists so Avec's demo canvas has an
// app of its own to show: capture.ts opens each screen here and takes its still.
//
// The address says what to show:
//   ?screen=home|send|request|activity|card|pots|profile   which screen (home by default)
//   &state=…                                                which state of it (see SCREENS below)
//   &device=phone|tablet                                    the layout (phone by default)
//   &appearance=light|dark                                  light by default
//   &lane=main|send-redesign|activity-list&v=3              which branch, at which of its versions
// Without lane and v it shows the newest of main.

const params = new URLSearchParams(location.search);
const screen = params.get('screen') ?? 'home';
const state = params.get('state') ?? 'default';
const device = params.get('device') ?? 'phone';
const appearance = params.get('appearance') === 'dark' ? 'dark' : 'light';
const lane = params.get('lane') ?? 'main';
const v = Number(params.get('v') ?? 99);

/** What changed when, per branch: the demo canvas's versions. The other two branches start from main's newest. */
const has = {
  freezeButton: lane === 'main' ? v >= 2 : true,
  bigBalance: lane === 'main' ? v >= 3 : true,
  sendPeople: lane === 'send-redesign' && v >= 2,
  dayCards: lane === 'activity-list' && v >= 2,
};

// People: each has a colour group of their own for an avatar.
const ME = { name: 'Rosa Lind', first: 'Rosa', tag: '@rosa', initials: 'RL', colour: 'gray' };
const PEOPLE = {
  lena: { name: 'Lena Hart', first: 'Lena', tag: '@lenahart', initials: 'LH', colour: 'bubblegum' },
  omar: { name: 'Omar Diaz', first: 'Omar', tag: '@omar', initials: 'OD', colour: 'turquoise' },
  ines: { name: 'Ines Kaya', first: 'Ines', tag: '@ineskaya', initials: 'IK', colour: 'coral' },
  sam: { name: 'Sam Ortiz', first: 'Sam', tag: '@samo', initials: 'SO', colour: 'yellow' },
  noor: { name: 'Noor Vale', first: 'Noor', tag: '@noor', initials: 'NV', colour: 'blue' },
  jun: { name: 'Jun Park', first: 'Jun', tag: '@junp', initials: 'JP', colour: 'mint' },
};

// Shops: a glyph on a disc of their category's colour group.
const CATS = {
  food: { name: 'Eating out', colour: 'coral' },
  groceries: { name: 'Groceries', colour: 'turquoise' },
  transport: { name: 'Transport', colour: 'blue' },
  fun: { name: 'Going out', colour: 'bubblegum' },
  income: { name: 'Income', colour: 'mint' },
  people: { name: 'People', colour: 'yellow' },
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
  { id: 'lisbon', name: 'Lisbon in May', saved: 640, goal: 900, colour: 'coral', glyph: 'plane' },
  { id: 'bike', name: 'New bike', saved: 310, goal: 1200, colour: 'bubblegum', glyph: 'bike' },
  { id: 'rainy', name: 'Rainy day', saved: 1480, goal: 2000, colour: 'turquoise', glyph: 'umbrella' },
];

const BALANCE = 2486.2;
/** The balance over the last 30 days, for the line under it. */
const HISTORY = [2215, 2241, 2226, 2263, 2250, 2291, 2274, 2266, 2302, 2324, 2309, 2296, 2337, 2352, 2330, 2346, 2374, 2363, 2392, 2377, 2403, 2432, 2414, 2408, 2440, 2457, 2445, 2472, 2461, 2486];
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

// Icons: drawn for Coin on a 24 grid, one stroke weight (2), round ends.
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

/** An avatar: the person's tint with their initials in its deepest shade. */
const avatar = (p, size = 44, cls = '') => `<span class="avatar c-${p.colour} ${cls}" style="--s:${size}px">${p.initials}</span>`;
/** A shop: its glyph on a disc of its category's colour. */
const shopDisc = (shop, size = 44) => `<span class="disc c-${CATS[shop.cat].colour}" style="--s:${size}px">${icon(shop.glyph)}</span>`;
/** A progress ring with a glyph in it. */
function ring(fraction, colour, glyph, size = 52) {
  const r = 23, c = 2 * Math.PI * r;
  return `<span class="ring c-${colour}" style="--s:${size}px"><svg viewBox="0 0 52 52" aria-hidden="true">
    <circle cx="26" cy="26" r="${r}" class="ring-track"/>
    <circle cx="26" cy="26" r="${r}" class="ring-fill" stroke-dasharray="${(c * fraction).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 26 26)"/>
  </svg>${icon(glyph)}</span>`;
}

function statusBar() {
  return `<div class="status" aria-hidden="true"><span class="status-time">9:41</span><span class="status-right">
    <svg width="18" height="12" viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>
    <svg width="16" height="12" viewBox="0 0 16 12"><path d="M8 11.5 5.6 8.9a3.4 3.4 0 0 1 4.8 0zM3.4 6.7a6.6 6.6 0 0 1 9.2 0l-1.4 1.5a4.6 4.6 0 0 0-6.4 0zM1.2 4.5a9.8 9.8 0 0 1 13.6 0l-1.4 1.4a7.8 7.8 0 0 0-10.8 0z"/></svg>
    <svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.8" fill="none" stroke="currentColor" opacity=".4"/><rect x="2.5" y="2.5" width="19" height="8" rx="2.2"/><path d="M25 4.5v4a2 2 0 0 0 0-4z" opacity=".45"/></svg>
  </span></div>`;
}
const homeIndicator = () => `<div class="home-indicator" aria-hidden="true"></div>`;

const TABS = [['home', 'Home', 'home'], ['pots', 'Pots', 'pot'], ['activity', 'Activity', 'activity'], ['card', 'Card', 'card'], ['profile', 'You', 'you']];
const tabBar = (active) => `<nav class="tabbar" aria-label="Coin">${TABS.map(([s, label, ic]) => `<a class="tab" href="?screen=${s}" ${s === active ? 'aria-current="page"' : ''}>${icon(ic)}<span class="hidden">${label}</span></a>`).join('')}</nav>`;

/** The balance over a month: one thick line, edge to edge, and a dot where today is. */
function lineChart(width = 390, height = 170) {
  const min = Math.min(...HISTORY), max = Math.max(...HISTORY);
  const pad = 14, right = width - 26;
  const pts = HISTORY.map((n, i) => [(i / (HISTORY.length - 1)) * right, height - pad - ((n - min) / (max - min)) * (height - pad * 2)]);
  // A smooth curve through the points (Catmull–Rom, as cubic Béziers).
  const d = pts.map(([x, y], i) => {
    if (!i) return `M${x.toFixed(1)} ${y.toFixed(1)}`;
    const [x0, y0] = pts[i - 2] ?? pts[i - 1], [x1, y1] = pts[i - 1], [x3, y3] = pts[i + 1] ?? [x, y];
    const c1 = [x1 + (x - x0) / 6, y1 + (y - y0) / 6], c2 = [x - (x3 - x1) / 6, y - (y3 - y1) / 6];
    return `C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join('');
  const [lx, ly] = pts.at(-1);
  return `<svg class="chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">
    <path d="${d}" class="chart-line"/><circle cx="${lx}" cy="${ly}" r="14" class="chart-halo"/><circle cx="${lx}" cy="${ly}" r="6" class="chart-dot"/></svg>`;
}
const ranges = () => `<div class="ranges">${['1W', '1M', '1Y', 'All'].map((r) => `<span class="range" ${flag('on', r === '1M')}>${r}</span>`).join('')}</div>`;

/** Spending per day this week, today in the accent. */
function weekBars() {
  const max = Math.max(...WEEK.map((w) => w.n));
  return `<div class="week" aria-label="Spending this week">${WEEK.map((w, i) => `<span class="week-day" ${flag('today', i === 2)} ${flag('future', i > 2)}><span class="week-bar" style="--f:${i > 2 ? 0.06 : Math.max(0.06, w.n / max)}"></span><span class="week-label">${w.d}</span></span>`).join('')}</div>`;
}

/** One row of activity: who or where, what for, and the sum. */
function row(a) {
  const p = a.who ? PEOPLE[a.who] : null;
  const shop = a.shop ? SHOPS[a.shop] : null;
  const sub = a.pending ? `<span class="pending-dot"></span>Pending · ${a.note}` : a.note;
  return `<a class="row" href="?screen=activity&state=detail" ${id(`Activity.row.${a.id}`)}>
    ${p ? avatar(p, 46) : shopDisc(shop, 46)}<span class="row-text"><span class="row-title">${p ? p.name : shop.name}</span><span class="row-sub">${sub}</span></span>
    <span class="row-amount" ${flag('in', a.amount > 0)} ${flag('pending', a.pending)}>${plain(a.amount)}<span class="row-when">${a.time}</span></span></a>`;
}
const dayTotal = (day) => ACTIVITY.filter((a) => a.day === day).reduce((s, a) => s + a.amount, 0);
const POTS_TOTAL = POTS.reduce((s, p) => s + p.saved, 0);

// ——— Home ———————————————————————————————————————————————————————————————————————————————————————————

function home() {
  if (state === 'new') return welcome();
  if (device === 'tablet') return homeTablet();
  return has.bigBalance ? homeHero() : homeCards();
}

/** The first way: a balance card with two buttons, four tiles, and what happened lately. */
function homeCards() {
  const max = Math.max(...WEEK.map((w) => w.n));
  return `${statusBar()}<main class="scroll ground">
    <header class="page-head"><h1 class="title">Home</h1><a href="?screen=profile" aria-label="You">${avatar(ME, 44)}</a></header>
    <section class="card balance-card" ${id('Home.balance')}>
      <div class="card-head"><span class="label">Balance</span><a class="card-link" href="#">Account details${icon('chevron', 'i-dim')}</a></div>
      ${money(BALANCE, { cls: 'money-card' })}
      <div class="two"><a class="pill pill-big" href="?screen=request" ${id('Home.request')}>Request</a><a class="pill pill-big" href="?screen=send&state=amount" ${id('Home.send')}>Send</a></div>
    </section>
    <div class="tiles">
      <a class="tile-link" href="?screen=pots"><span class="tile-head">Pots${icon('chevron', 'i-dim')}</span>${ring(POTS[0].saved / POTS[0].goal, POTS[0].colour, POTS[0].glyph, 48)}<span>${money(POTS_TOTAL, { cents: false, cls: 'money-tile' })}<p class="tile-sub">In 3 pots</p></span></a>
      <a class="tile-link" href="?screen=card"><span class="tile-head">Card${icon('chevron', 'i-dim')}</span><span class="mini-card">${mark(16)}<span>•••• 4821</span></span><p class="tile-sub">€412.60 this month</p></a>
      <a class="tile-link" href="#"><span class="tile-head">Dinner at Nori</span><span class="stack">${avatar(PEOPLE.lena, 34)}${avatar(PEOPLE.omar, 34)}${avatar(PEOPLE.jun, 34)}</span><span><span class="owe">You owe €16.25</span><p class="tile-sub">Split 4 ways</p></span></a>
      <a class="tile-link" href="?screen=activity"><span class="tile-head">This week${icon('chevron', 'i-dim')}</span><span class="mini-bars">${WEEK.map((w, i) => `<span style="--f:${i > 2 ? 0.08 : Math.max(0.08, w.n / max)}" ${flag('today', i === 2)}></span>`).join('')}</span><span>${money(94.95, { cls: 'money-tile' })}<p class="tile-sub">Spent so far</p></span></a>
    </div>
    <div class="section-head"><h2>Recent</h2><a class="link" href="?screen=activity" ${id('Home.seeAll')}>See all</a></div>
    <div class="list list-card">${ACTIVITY.slice(0, 4).map(row).join('')}</div>
  </main>${tabBar('home')}${homeIndicator()}`;
}

/** The newer way: the balance as the headline, a month's line under it, Send and Request right below. */
function homeHero() {
  return `${statusBar()}<main class="scroll">
    <header class="page-head"><a href="?screen=profile" aria-label="You">${avatar(ME, 44)}</a><a class="icon-button" href="#" aria-label="Notifications">${icon('bell')}<span class="badge-dot"></span></a></header>
    <section class="hero" ${id('Home.balance')}>
      <p class="label">Balance</p>
      ${money(BALANCE, { cls: 'money-hero' })}
      <p class="delta"><b>+€271.30</b>this month</p>
    </section>
    ${lineChart(390, 150)}
    ${ranges()}
    <div class="two"><a class="pill pill-big pill-soft" href="?screen=request" ${id('Home.request')}>Request</a><a class="pill pill-big pill-accent" href="?screen=send&state=amount" ${id('Home.send')}>Send</a></div>
    <div class="section-head"><h2>Recent</h2><a class="link" href="?screen=activity" ${id('Home.seeAll')}>See all</a></div>
    <div class="list">${ACTIVITY.slice(0, 3).map(row).join('')}</div>
  </main>${tabBar('home')}${homeIndicator()}`;
}

/** First run: a flat picture of coins and shapes, one line, two buttons. */
function welcome() {
  const shapes = [
    // [kind, x, y, size, colour, turn]
    ['dot', 40, 60, 26, '#a5daff', 0], ['star', 300, 50, 34, '#f7d267', 12], ['square', 330, 170, 44, '#a4e6bf', 16], ['dot', 70, 300, 18, '#e9b4fa', 0],
    ['star', 52, 190, 26, '#ffb78f', -10], ['dot', 318, 300, 30, '#f7d267', 0], ['square', 110, 92, 30, '#d2e58d', -14], ['dot', 250, 352, 14, '#a5daff', 0],
    ['star', 222, 34, 20, '#e9b4fa', 0], ['dot', 150, 356, 22, '#a4e6bf', 0],
  ];
  const star = (s) => { const pts = []; for (let k = 0; k < 8; k++) { const r = k % 2 ? s * 0.22 : s / 2, t = (k / 8) * 2 * Math.PI - Math.PI / 2; pts.push(`${(r * Math.cos(t)).toFixed(1)},${(r * Math.sin(t)).toFixed(1)}`); } return `<polygon points="${pts.join(' ')}" stroke-linejoin="round"/>`; };
  const draw = ([kind, x, y, s, c, r]) => `<g transform="translate(${x} ${y}) rotate(${r})" fill="${c}" stroke="${c}" stroke-width="${kind === 'star' ? 4 : 0}">${kind === 'dot' ? `<circle r="${s / 2}"/>` : kind === 'square' ? `<rect x="${-s / 2}" y="${-s / 2}" width="${s}" height="${s}" rx="${s * 0.28}"/>` : star(s)}</g>`;
  return `${statusBar()}<main class="welcome" ${id('Home.balance')}>
    <svg class="welcome-art" viewBox="0 0 370 400" aria-hidden="true">
      <circle cx="185" cy="205" r="150" fill="none" stroke="var(--hair)" stroke-width="2"/>
      <circle cx="185" cy="205" r="100" fill="none" stroke="var(--hair)" stroke-width="2"/>
      ${shapes.map(draw).join('')}
      <g transform="translate(232 262) rotate(-16)"><ellipse rx="54" ry="20" fill="#e3bb45"/><ellipse cy="-10" rx="54" ry="20" fill="#f7d267"/></g>
      <circle cx="176" cy="196" r="78" fill="var(--accent)"/>
      <path d="M210 168A38 38 0 1 0 210 224" fill="none" stroke="#0d344c" stroke-width="17" stroke-linecap="round"/><circle cx="176" cy="196" r="11" fill="#0d344c"/>
    </svg>
    <h1>Your money,<br>all in one place.</h1>
    <p>Add money from any bank and get a card in a minute. Free to start.</p>
    <div class="welcome-actions"><a class="pill pill-big pill-accent" href="#">Add money</a><a class="pill pill-big pill-line" href="?screen=card">Get your card</a></div>
  </main>${homeIndicator()}`;
}

function sidebar(active) {
  return `<nav class="sidebar" aria-label="Coin"><span class="sidebar-brand">${mark(28)}</span>
    ${TABS.map(([s, label, ic]) => `<a class="side-item" href="?screen=${s}" aria-label="${label}" ${s === active ? 'aria-current="page"' : ''}>${icon(ic)}</a>`).join('')}
    <span class="sidebar-me">${avatar(ME, 40)}</span>
  </nav>`;
}

function homeTablet() {
  return `${statusBar()}<div class="tablet">
    ${sidebar('home')}
    <main class="tablet-main">
      <header class="tablet-head"><h1 class="title">Good morning, ${ME.first}</h1><a class="icon-button" href="#" aria-label="Notifications">${icon('bell')}<span class="badge-dot"></span></a></header>
      <section class="panel panel-hero" ${id('Home.balance')}>
        <div class="panel-hero-text">
          <p class="label">Balance</p>${money(BALANCE, { cls: has.bigBalance ? 'money-hero' : 'money-card' })}
          <p class="delta"><b>+€271.30</b>this month</p>
          <div class="two"><a class="pill pill-big pill-soft" href="?screen=request" ${id('Home.request')}>Request</a><a class="pill pill-big pill-accent" href="?screen=send&state=amount" ${id('Home.send')}>Send</a></div>
        </div>
        <div class="panel-chart">${ranges()}${lineChart(330, 150)}</div>
      </section>
      <div class="tablet-grid">
        <section class="panel panel-tall">
          <div class="card-head"><h2>Recent</h2><a class="link" href="?screen=activity" ${id('Home.seeAll')}>See all</a></div>
          <div class="list">${ACTIVITY.slice(0, 6).map(row).join('')}</div>
        </section>
        <section class="panel">
          <div class="card-head"><h2>Pots</h2><span class="card-link">€${POTS_TOTAL.toLocaleString('en-IE')}</span></div>
          <div class="pot-rows">${POTS.map((p) => `<a class="pot-row" href="?screen=pots">${ring(p.saved / p.goal, p.colour, p.glyph, 46)}<span class="row-text"><span class="row-title">${p.name}</span><span class="row-sub">€${(p.goal - p.saved).toLocaleString('en-IE')} to go</span></span><span class="pot-row-sum">€${p.saved.toLocaleString('en-IE')}</span></a>`).join('')}</div>
        </section>
        <section class="panel"><div class="week-head"><div><p class="label">Spent this week</p>${money(94.95, { cls: 'money-mid' })}</div><span class="vs">12% less</span></div>${weekBars()}</section>
      </div>
    </main>
  </div>${homeIndicator()}`;
}

// ——— Send and request ———————————————————————————————————————————————————————————————————————————————

const keypad = () => `<div class="keypad">${['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del'].map((k) => `<button class="key" type="button" ${k === 'del' ? 'aria-label="Delete"' : ''}>${k === 'del' ? icon('back') : k}</button>`).join('')}</div>`;
const closeButton = (href = '?screen=home') => `<a class="plain-button" href="${href}" aria-label="Close">${icon('close')}</a>`;

function sendPeople() {
  const recent = ['lena', 'omar', 'ines', 'sam', 'noor'];
  return `${statusBar()}<main class="scroll">
    <header class="sheet-head"><h1 class="title">Send</h1>${closeButton()}</header>
    <label class="search">${icon('search')}<input type="search" name="to" placeholder="Name, @tag or phone" aria-label="Who to pay" autocomplete="off" spellcheck="false" /></label>
    <div class="section-head"><h2>Recent</h2></div>
    <div class="people-row">${recent.map((k) => `<a class="person" href="?screen=send&state=amount">${avatar(PEOPLE[k], 62)}<span>${PEOPLE[k].first}</span></a>`).join('')}</div>
    <div class="section-head"><h2>Everyone</h2></div>
    <div class="list">${Object.values(PEOPLE).map((p) => `<a class="row" href="?screen=send&state=amount">${avatar(p, 46)}<span class="row-text"><span class="row-title">${p.name}</span><span class="row-sub">${p.tag}</span></span>${icon('chevron', 'i-dim')}</a>`).join('')}</div>
  </main>${homeIndicator()}`;
}

function sendAmount({ request = false } = {}) {
  const amount = 24;
  const to = PEOPLE.lena;
  const people = has.sendPeople && !request;
  const who = people
    ? `<div class="pick" ${id('Send.to')}>${['lena', 'omar', 'ines', 'sam', 'noor'].map((k) => `<span class="pick-person" ${flag('on', k === 'lena')}>${avatar(PEOPLE[k], 56)}${k === 'lena' ? `<span class="pick-tick">${icon('check')}</span>` : ''}<span>${PEOPLE[k].first}</span></span>`).join('')}</div>`
    : request
      ? `<a class="to" href="?screen=send&state=people"><span class="to-label">From</span><span class="to-add">Choose people</span></a>`
      : `<a class="to" href="?screen=send&state=people" ${id('Send.to')}><span class="to-label">To</span><span class="to-who">${avatar(to, 30)}${to.name}</span></a>`;
  const button = request
    ? `<a class="pill pill-accent pill-big pill-wide" href="#" ${id('Request.button')}>Request €${amount}</a>`
    : `<a class="pill pill-accent pill-big pill-wide" href="?screen=send&state=confirm" ${id('Send.button')}>${people ? `Send €${amount} to ${to.first}` : 'Continue'}</a>`;
  return `${statusBar()}<main class="amount-screen">
    <header class="sheet-head"><h1 class="title">${request ? 'Request' : 'Send'}</h1>${closeButton()}</header>
    ${who}
    <div class="amount" ${id(request ? 'Request.amount' : 'Send.amount')}>${money(amount, { cents: false, cls: 'money-key' })}
      <p class="amount-sub">${request ? `Anyone can pay <b>${ME.tag}</b>` : people ? 'Dinner at Nori' : `${plain(BALANCE, false)} available`}</p></div>
    ${people ? `<div class="quick-amounts">${[5, 10, 24, 50].map((n) => `<span class="chip" ${flag('on', n === 24)}>€${n}</span>`).join('')}</div>` : ''}
    ${!people ? `<div class="source"><span class="disc disc-accent" style="--s:40px">${mark(20)}</span><span class="row-text"><span class="row-title">${request ? 'Into Coin balance' : 'Coin balance'}</span><span class="row-sub">${request ? 'For: what’s it for?' : 'Note: Dinner at Nori'}</span></span><span class="chip">${request ? 'Add note' : 'Use all'}</span></div>` : ''}
    ${keypad()}
    ${button}
  </main>${homeIndicator()}`;
}

function sendConfirm() {
  const to = PEOPLE.lena;
  return `${sendAmount()}<div class="scrim"></div>
  <section class="sheet" aria-label="Check and send">
    <div class="sheet-bar"><h2>Check and send</h2><a class="icon-button" href="?screen=send&state=amount" aria-label="Close">${icon('close')}</a></div>
    <div class="sheet-center">${avatar(to, 64)}<p class="sheet-name">${to.name}</p><p class="sheet-when">${to.tag}</p>${money(24, { cls: 'money-sheet' })}</div>
    <div class="facts">
      <div class="fact"><span>From</span><span class="fact-value">${mark(16)}Coin balance</span></div>
      <div class="fact"><span>Note</span><span class="fact-value">Dinner at Nori</span></div>
      <div class="fact"><span>Arrives</span><span class="fact-value"><span class="live-dot"></span>Now</span></div>
    </div>
    <a class="pill pill-accent pill-big pill-wide" href="?screen=send&state=sent" ${id('Send.confirm')}>Send €24.00</a>
  </section>${homeIndicator()}`;
}

function sendSent() {
  return `${statusBar()}<main class="sent">
    <span class="sent-disc">${icon('check')}</span>
    <h1><span class="accent">€24</span> sent<br>to Lena.</h1>
    <p class="sent-sub">She can use it now. Your note says “Dinner at Nori”.</p>
    <div class="sent-actions"><a class="pill pill-big pill-ink" href="?screen=home" ${id('Send.done')}>Done</a><a class="pill pill-big pill-soft" href="#">Split another</a></div>
  </main>${homeIndicator()}`;
}

function send() {
  if (state === 'people') return sendPeople();
  if (state === 'confirm') return sendConfirm();
  if (state === 'sent') return sendSent();
  return sendAmount();
}
function request() { return sendAmount({ request: true }); }

// ——— Activity ———————————————————————————————————————————————————————————————————————————————————————

const FILTERS = ['All', 'In', 'Out', 'Card', 'Pending'];
const filters = () => `<div class="chips" ${id('Activity.filters')}>${FILTERS.map((f, i) => `<span class="chip" ${flag('on', i === 0)}>${f}</span>`).join('')}</div>`;
const weekCard = () => `<section class="card week-card" ${id('Activity.week')}><div class="week-head"><div><p class="label">Spent this week</p>${money(94.95, { cls: 'money-mid' })}</div><span class="vs">12% less than last week</span></div>${weekBars()}</section>`;

function activity() {
  if (device === 'tablet') return activityTablet();
  const body = `${statusBar()}<main class="scroll ${has.dayCards ? 'ground' : ''}">
    <header class="page-head"><h1 class="title">Activity</h1><a class="icon-button" href="#" aria-label="Search">${icon('search')}</a></header>
    ${has.dayCards ? weekCard() : ''}
    ${filters()}
    ${activityList()}
  </main>${tabBar('activity')}${homeIndicator()}`;
  if (state === 'detail') return `${body}<div class="scrim"></div>${detail()}${homeIndicator()}`;
  return body;
}

function activityList() {
  const days = [...new Set(ACTIVITY.map((a) => a.day))];
  const rows = (day) => ACTIVITY.filter((a) => a.day === day).map(row).join('');
  if (has.dayCards) {
    return days.map((day) => {
      const t = dayTotal(day);
      return `<section class="day-card" ${id(`Activity.day.${day.toLowerCase()}`)}><div class="day-head"><span>${day}</span><span class="day-total" ${flag('in', t > 0)}>${plain(t)}</span></div><div class="list">${rows(day)}</div></section>`;
    }).join('');
  }
  return days.map((day) => `<section class="day" ${id(`Activity.day.${day.toLowerCase()}`)}><h3 class="day-label">${day}</h3><div class="list">${rows(day)}</div></section>`).join('');
}

function detail(inline = false) {
  const a = ACTIVITY[1];
  const shop = SHOPS[a.shop];
  return `<section class="${inline ? 'detail-panel' : 'sheet'}" aria-label="Payment" ${id('Activity.detail')}>
    ${inline ? '' : `<div class="sheet-bar"><h2>Payment</h2><a class="icon-button" href="?screen=activity" aria-label="Close">${icon('close')}</a></div>`}
    <div class="sheet-center">${shopDisc(shop, 64)}<p class="sheet-name">${shop.name}</p><p class="sheet-when">Today, ${a.time}</p>${money(a.amount, { cls: 'money-sheet' })}<span class="status-pill"><span class="pending-dot"></span>Pending, clears tonight</span></div>
    <div class="facts">
      <div class="fact"><span>Card</span><span class="fact-value">Coin card •• 4821</span></div>
      <div class="fact"><span>Category</span><span class="fact-value"><span class="cat-dot c-${CATS.food.colour}"></span>${CATS.food.name}</span></div>
      <div class="fact"><span>Note</span><span class="fact-value">${a.note}</span></div>
    </div>
    <div class="two"><a class="pill pill-big pill-soft" href="#">Split</a><a class="pill pill-big pill-soft" href="#">Get help</a></div>
  </section>`;
}

function activityTablet() {
  return `${statusBar()}<div class="tablet">${sidebar('activity')}
    <main class="tablet-main tablet-split">
      <div class="tablet-col">
        <header class="tablet-head"><h1 class="title">Activity</h1></header>
        ${has.dayCards ? weekCard() : ''}
        <div class="ground">${filters()}</div>
        ${has.dayCards ? activityList() : `<div class="list-card">${activityList()}</div>`}
      </div>
      <div class="tablet-col tablet-detail">${detail(true)}</div>
    </main></div>${homeIndicator()}`;
}

// ——— Card, pots, you ——————————————————————————————————————————————————————————————————————————————————

function cardFace(frozen) {
  return `<div class="cardface" ${flag('frozen', frozen)} ${id('Card.face')}>
    <svg class="cardface-art" viewBox="0 0 300 300" aria-hidden="true"><path d="M232 82A104 104 0 1 0 232 218"/><circle cx="150" cy="150" r="30"/></svg>
    <span class="cardface-brand">${mark(24)}<span>coin</span></span>
    <span class="chip-art" aria-hidden="true"></span>
    <span class="cardface-number">•••• 4821</span>
    <span class="cardface-name">Rosa Lind</span>
    ${frozen ? `<span class="frost">${icon('snow')}Frozen</span>` : ''}
  </div>`;
}

function card() {
  const frozen = state === 'frozen';
  const spent = 412.6, limit = 1500;
  const rounds = has.freezeButton
    ? `<div class="rounds">
        <a class="round" href="?screen=card&state=${frozen ? 'default' : 'frozen'}" ${flag('on', frozen)} ${id('Card.freeze')}><span class="round-disc">${icon('snow')}</span>${frozen ? 'Unfreeze' : 'Freeze'}</a>
        <a class="round" href="#" ${id('Card.details')}><span class="round-disc">${icon('eye')}</span>Details</a>
        <a class="round" href="#"><span class="round-disc">${icon('lock')}</span>PIN</a>
      </div>`
    : `<div class="rounds"><a class="round" href="#" ${id('Card.details')}><span class="round-disc">${icon('eye')}</span>Details</a><a class="round" href="#"><span class="round-disc">${icon('lock')}</span>PIN</a></div>`;
  const toggles = [
    ['globe', 'Online payments', !frozen, ''], ['wave', 'Contactless', !frozen, ''], ['clock', 'Cash withdrawals', false, ''],
    ...(has.freezeButton ? [] : [['snow', 'Freeze card', frozen, 'Card.freeze']]),
  ];
  return `${statusBar()}<main class="scroll ground">
    <header class="page-head"><h1 class="title">Card</h1><span class="tag-pill">Virtual</span></header>
    ${cardFace(frozen)}
    ${rounds}
    <section class="card limit" ${id('Card.limit')}><div class="limit-head"><span>This month</span><span>${plain(spent, false)} <span class="dim">of ${plain(limit, false)}</span></span></div>
      <div class="limit-bar"><span style="--f:${spent / limit}"></span></div><p class="row-sub">Your own limit. Change it any time.</p></section>
    <section class="group">${toggles.map(([ic, label, on, did]) => `<div class="setting" ${did ? id(did) : ''}>${icon(ic)}<span class="row-title">${label}</span><span class="switch" ${flag('on', on)}></span></div>`).join('')}</section>
  </main>${tabBar('card')}${homeIndicator()}`;
}

function pots() {
  return `${statusBar()}<main class="scroll ground">
    <header class="page-head"><h1 class="title">Pots</h1><a class="icon-button" href="#" aria-label="New pot">${icon('plus')}</a></header>
    <section class="pots-total" ${id('Pots.total')}><p class="label">Saved in pots</p>${money(POTS_TOTAL, { cents: false, cls: 'money-card' })}<p class="delta"><b>+€86</b>this month, €40 from round-ups</p></section>
    <div class="pots-grid">${POTS.map((p) => `<a class="pot-card" href="#">${ring(p.saved / p.goal, p.colour, p.glyph, 52)}<span class="pot-name">${p.name}</span>${money(p.saved, { cents: false, cls: 'money-tile' })}<span class="pot-goal">€${(p.goal - p.saved).toLocaleString('en-IE')} to go</span></a>`).join('')}
      <a class="pot-card pot-new" href="#"><span class="pot-new-plus">${icon('plus')}</span><span class="pot-name">New pot</span><span class="pot-goal">Save for something</span></a></div>
    <section class="group"><div class="setting">${icon('pot')}<span class="row-text"><span class="row-title">Round-ups</span><span class="row-sub">Spare change into Rainy day</span></span><span class="switch" data-on></span></div></section>
  </main>${tabBar('pots')}${homeIndicator()}`;
}

/** Coin's own tag: dots on four rings round the mark, and three arcs that say which way is up. */
function coinTag() {
  const dots = [];
  let seed = 11;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  for (let r = 0; r < 4; r++) {
    const radius = 40 + r * 13;
    const n = Math.round((2 * Math.PI * radius) / 12.5);
    for (let k = 0; k < n; k++) {
      if (rnd() < 0.34) continue;
      const t = (k / n) * 2 * Math.PI;
      dots.push(`<circle cx="${(110 + radius * Math.cos(t)).toFixed(1)}" cy="${(110 + radius * Math.sin(t)).toFixed(1)}" r="3.8"/>`);
    }
  }
  const arc = (from, to) => {
    const R = 97, a = (from * Math.PI) / 180, b = (to * Math.PI) / 180;
    return `<path d="M${(110 + R * Math.cos(a)).toFixed(1)} ${(110 + R * Math.sin(a)).toFixed(1)}A${R} ${R} 0 0 1 ${(110 + R * Math.cos(b)).toFixed(1)} ${(110 + R * Math.sin(b)).toFixed(1)}"/>`;
  };
  return `<svg class="coin-tag" viewBox="0 0 220 220" aria-hidden="true"><g class="coin-tag-dots">${dots.join('')}</g>
    <g class="coin-tag-arcs">${arc(-120, -60)}${arc(0, 60)}${arc(120, 180)}</g>
    <circle cx="110" cy="110" r="27" class="coin-tag-center"/><g transform="translate(94 94)" class="coin-tag-mark"><path d="M25.4 9.2A11.5 11.5 0 1 0 25.4 22.8" fill="none" stroke-width="5.2" stroke-linecap="round"/><circle cx="16" cy="16" r="3.4"/></g></svg>`;
}

function profile() {
  const rows = [['bell', 'Notifications', 'All on'], ['shield', 'Privacy and security', 'Face ID'], ['card', 'Linked bank', '•• 0193'], ['help', 'Help', '']];
  return `${statusBar()}<main class="scroll ground">
    <header class="page-head"><span></span><a class="icon-button" href="#" aria-label="Scan">${icon('scan')}</a></header>
    <section class="me">${avatar(ME, 88)}<h1 class="title">${ME.name}</h1><p class="me-tag">${ME.tag}</p></section>
    <section class="tag-card" ${id('Profile.tag')}>${coinTag()}<p class="row-sub">Show this to get paid · coin.me/rosa</p></section>
    <div class="rounds"><a class="round" href="#"><span class="round-disc">${icon('share')}</span>Share</a><a class="round" href="#"><span class="round-disc">${icon('scan')}</span>Scan</a><a class="round" href="#"><span class="round-disc">${icon('note')}</span>Copy link</a></div>
    <section class="group">${rows.map(([ic, label, value]) => `<a class="setting" href="#">${icon(ic)}<span class="row-title">${label}</span><span class="setting-value">${value}</span>${icon('chevron', 'i-dim')}</a>`).join('')}</section>
  </main>${tabBar('profile')}${homeIndicator()}`;
}

const SCREENS = { home, send, request, activity, card, pots, profile };
document.documentElement.dataset.theme = appearance;
document.documentElement.dataset.device = device;
document.querySelector('meta[name="theme-color"]').setAttribute('content', appearance === 'dark' ? '#000000' : '#ffffff');
document.getElementById('app').innerHTML = (SCREENS[screen] ?? home)();
document.fonts.ready.then(() => document.documentElement.setAttribute('data-ready', ''));
