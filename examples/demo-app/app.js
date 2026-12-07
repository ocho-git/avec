// Kova: a made-up money app. Everyone and everything in it is invented. It exists so Avec's demo canvas has an app
// of its own to show: capture.ts opens each screen here and takes its still.
//
// The address says what to show:
//   ?screen=home|send|request|activity|card|profile   which screen (home by default)
//   &state=…                                            which state of it (see capture.ts)
//   &device=phone|tablet                                the layout (phone by default)
//   &lane=main|send-redesign|activity-list&v=3           which branch, at which of its versions
// Without lane and v it shows the newest of main. Links between screens keep the rest of the address.

const params = new URLSearchParams(location.search);
const screen = params.get('screen') ?? 'home';
const state = params.get('state') ?? 'default';
const device = params.get('device') ?? 'phone';
const lane = params.get('lane') ?? 'main';
const v = Number(params.get('v') ?? 99);

/** What changed when, per branch: the demo canvas's versions. */
const has = {
  // The other two branches start from main's newest.
  cardButtons: lane === 'main' ? v >= 2 : true,
  bigBalance: lane === 'main' ? v >= 3 : true,
  sendPeople: lane === 'send-redesign' && v >= 2,
  dayCards: lane === 'activity-list' && v >= 2,
};

const ME = { name: 'Rosa Lind', handle: '@rosa', initials: 'RL' };
const PEOPLE = {
  lena: { name: 'Lena Hart', short: 'Lena', handle: '@lenahart', initials: 'LH' },
  omar: { name: 'Omar Diaz', short: 'Omar', handle: '@omar.d', initials: 'OD' },
  ines: { name: 'Ines Kaya', short: 'Ines', handle: '@ineskaya', initials: 'IK' },
  sam: { name: 'Sam Ortiz', short: 'Sam', handle: '@samo', initials: 'SO' },
  noor: { name: 'Noor Vale', short: 'Noor', handle: '@noorvale', initials: 'NV' },
};

/** Activity, newest first. Positive is money in. */
const ACTIVITY = [
  { day: 'Today', who: 'lena', note: 'Dinner at Nori', amount: -32.5 },
  { day: 'Today', who: 'omar', note: 'Concert tickets', amount: 18 },
  { day: 'Today', shop: 'Rye & Co.', note: 'Card · Bakery', amount: -6.4 },
  { day: 'Yesterday', who: 'ines', note: 'Rent split', amount: 45 },
  { day: 'Yesterday', who: 'sam', note: 'Taxi home', amount: -12 },
  { day: 'Yesterday', shop: 'Greenline Market', note: 'Card · Groceries', amount: -27.85 },
  { day: 'Monday', shop: 'Fieldwork Studio', note: 'Salary', amount: 2150 },
  { day: 'Monday', who: 'noor', note: 'Birthday gift', amount: -20 },
];

const euro = (n, sign = true) => {
  const abs = Math.abs(n).toLocaleString('en-IE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign ? (n < 0 ? '−' : '+') : ''}€${abs}`;
};
const link = (s, st) => {
  const next = new URLSearchParams(params);
  next.set('screen', s);
  if (st) next.set('state', st); else next.delete('state');
  return `?${next}`;
};
const id = (name) => `data-id="${name}"`;

// Icons: drawn for Kova, on a 24 grid, 1.8 stroke.
const path = {
  home: 'M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z',
  activity: 'M4 7h16M4 12h16M4 17h10',
  card: 'M3.5 7.5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2zM3.5 10h17M7 15h4',
  profile: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M15 5l-7 7 7 7',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  chevron: 'M9 5l7 7-7 7',
  snow: 'M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5 12 7l2.5-2.5M9.5 19.5 12 17l2.5 2.5',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  limit: 'M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 13l3-3M12 3v2',
  pin: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3',
  swap: 'M7 4 3.5 7.5 7 11M3.5 7.5H17M17 13l3.5 3.5L17 20M20.5 16.5H7',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4',
  lock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5',
  bag: 'M5 8h14l-1 12H6zM9 8V6.5a3 3 0 0 1 6 0V8',
  del: 'M9 6h11v12H9l-6-6zM12.5 9.5l5 5M17.5 9.5l-5 5',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2zM16 16h2v2h-2z',
};
const icon = (name, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}><path d="${path[name]}"/></svg>`;

const statusBar = () => `
  <div class="status" aria-hidden="true">
    <span>9:41</span>
    <span class="status-icons">
      <svg width="18" height="12" viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1" fill="currentColor"/><rect x="5" y="5.5" width="3" height="6.5" rx="1" fill="currentColor"/><rect x="10" y="3" width="3" height="9" rx="1" fill="currentColor"/><rect x="15" y="0" width="3" height="12" rx="1" fill="currentColor"/></svg>
      <svg width="16" height="12" viewBox="0 0 16 12"><path d="M8 2.2c2.3 0 4.4.9 6 2.4l1-1.1A10 10 0 0 0 8 .7 10 10 0 0 0 1 3.5l1 1.1a8.6 8.6 0 0 1 6-2.4zm0 3.3c1.4 0 2.7.5 3.7 1.4l1-1.1A7 7 0 0 0 8 4a7 7 0 0 0-4.7 1.8l1 1.1A5.5 5.5 0 0 1 8 5.5zM8 8.8l2.1 2.3L8 12 5.9 11.1z" fill="currentColor"/></svg>
      <svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.5" fill="none" stroke="currentColor" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2" fill="currentColor"/><path d="M25 4.5v4c.8-.3 1.3-1.1 1.3-2s-.5-1.7-1.3-2z" fill="currentColor" opacity=".45"/></svg>
    </span>
  </div>`;

const tabs = (current) => `
  <nav class="tabs" ${id('TabBar')}>
    ${[['home', 'Home'], ['activity', 'Activity'], ['card', 'Card'], ['profile', 'You']].map(([s, t]) => `<a class="tab" href="${link(s)}" ${current === s ? 'aria-current="page"' : ''} ${id(`TabBar.${s}`)}>${icon(s === 'home' ? 'home' : s)}${t}</a>`).join('')}
  </nav>`;

const avatar = (entry, size) => entry.who
  ? `<span class="avatar" ${size ? `data-size="${size}"` : ''}>${PEOPLE[entry.who].initials}</span>`
  : `<span class="avatar" data-shop ${size ? `data-size="${size}"` : ''}>${icon('bag')}</span>`;

const row = (entry, i) => `
  <div class="row" ${id(`Activity.row.${i}`)}>
    ${avatar(entry)}
    <div class="row-main">
      <div class="row-name">${entry.who ? PEOPLE[entry.who].name : entry.shop}</div>
      <div class="row-sub">${entry.note}</div>
    </div>
    <div class="row-amount" ${entry.amount > 0 ? 'data-in' : ''}>${euro(entry.amount)}</div>
  </div>`;

const balance = (amount) => {
  const [whole, cents] = euro(amount, false).split('.');
  return `
    <div class="balance" ${has.bigBalance ? 'data-big' : ''} ${id('Home.balance')}>
      <div class="label">Balance</div>
      <div class="amount">${whole}<span class="cents">.${cents}</span></div>
      <div class="balance-note">${amount ? '<b>+€2,213.00</b> in this week' : 'Add money to get started'}</div>
    </div>
    <div class="actions" ${has.bigBalance ? 'data-big' : ''}>
      <a class="button" data-kind="kova" href="${link('send', 'amount')}" ${id('Home.send')}>${icon('up')}Send</a>
      <a class="button" data-kind="ink" href="${link('request')}" ${id('Home.request')}>${icon('down')}Request</a>
    </div>`;
};

function home() {
  const fresh = state === 'new';
  return phone('home', `
    <div class="top">
      <div class="mark"><img src="logo.svg" alt="" />Kova</div>
      <a class="avatar" data-me data-size="sm" href="${link('profile')}">${ME.initials}</a>
    </div>
    ${balance(fresh ? 0 : 2486.2)}
    ${fresh
      ? `<div class="empty" ${id('Home.empty')}><h3>No activity yet</h3><p>Money you send, request and spend shows up here.</p><a class="button" data-kind="quiet" data-wide href="#">Add money</a></div>`
      : `<div class="section-head"><h2>Recent</h2><a href="${link('activity')}" ${id('Home.seeAll')}>See all</a></div>
         <div class="list" ${id('Home.recent')}>${ACTIVITY.slice(0, 4).map(row).join('')}</div>`}
  `);
}

const keypad = () => `
  <div class="keypad" ${id('Send.keypad')}>
    ${['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0'].map((k) => `<button class="key">${k}</button>`).join('')}
    <button class="key" aria-label="Delete">${icon('del')}</button>
  </div>`;

function send() {
  if (state === 'sent') {
    return phone(null, `
      <div class="done" ${id('Send.done')}>
        <div class="done-mark">${icon('check', 'stroke-width="2.6"')}</div>
        <h1>€24 sent</h1>
        <p>to Lena Hart, for dinner</p>
      </div>
      <div class="send-bar"><a class="button" data-kind="ink" data-wide href="${link('home')}" ${id('Send.doneButton')}>Done</a></div>
    `, false);
  }
  const lena = PEOPLE.lena;
  if (has.sendPeople) {
    return phone(null, `
      <div class="sheet-top"><a class="icon-button" href="${link('home')}" aria-label="Close">${icon('close')}</a><h1>Send</h1><span style="width:40px"></span></div>
      <div class="people" ${id('Send.people')}>
        ${['lena', 'omar', 'ines', 'sam', 'noor'].map((p, i) => `<div class="person" ${i === 0 ? 'data-on' : ''} ${id(`Send.person.${p}`)}><span class="avatar">${PEOPLE[p].initials}</span>${PEOPLE[p].short}</div>`).join('')}
      </div>
      <div class="amount-card" ${id('Send.amount')}>
        <div class="to-label">To ${lena.name}</div>
        <div class="big-amount"><span class="currency">€</span>24</div>
        <span class="note" ${id('Send.note')}>For dinner</span>
      </div>
      ${keypad()}
      <div class="send-bar"><a class="button" data-kind="kova" data-wide href="${link('send', 'sent')}" ${id('Send.button')}>Send €24 to Lena</a></div>
    `, false);
  }
  return phone(null, `
    <div class="sheet-top"><a class="icon-button" href="${link('home')}" aria-label="Close">${icon('close')}</a><h1>Send</h1><span style="width:40px"></span></div>
    <div class="to" ${id('Send.to')}>
      <span class="avatar" data-size="sm">${lena.initials}</span>
      <div class="row-main"><div class="to-label">To</div><div class="row-name">${lena.name} <span class="muted" style="font-weight:500">${lena.handle}</span></div></div>
      ${icon('chevron', 'class="chevron" style="width:16px;height:16px;color:var(--faint)"')}
    </div>
    <div class="big-amount" ${id('Send.amount')}><span class="currency">€</span>24</div>
    <span class="note" ${id('Send.note')}>For dinner</span>
    ${keypad()}
    <div class="send-bar"><a class="button" data-kind="kova" data-wide href="${link('send', 'sent')}" ${id('Send.button')}>Send €24</a></div>
  `, false);
}

function request() {
  const omar = PEOPLE.omar;
  return phone(null, `
    <div class="sheet-top"><a class="icon-button" href="${link('home')}" aria-label="Close">${icon('close')}</a><h1>Request</h1><span style="width:40px"></span></div>
    <div class="to" ${id('Request.from')}>
      <span class="avatar" data-size="sm">${omar.initials}</span>
      <div class="row-main"><div class="to-label">From</div><div class="row-name">${omar.name} <span class="muted" style="font-weight:500">${omar.handle}</span></div></div>
      ${icon('chevron', 'class="chevron" style="width:16px;height:16px;color:var(--faint)"')}
    </div>
    <div class="big-amount" ${id('Request.amount')}><span class="currency">€</span>18</div>
    <span class="note" ${id('Request.note')}>Concert tickets</span>
    ${keypad()}
    <div class="send-bar"><a class="button" data-kind="ink" data-wide href="${link('home')}" ${id('Request.button')}>Request €18</a></div>
  `, false);
}

const days = () => [...new Set(ACTIVITY.map((a) => a.day))];

function activity() {
  if (has.dayCards) {
    return phone('activity', `
      <h1 class="title">Activity</h1>
      <div class="chips" ${id('Activity.filters')}>
        <span class="chip" aria-pressed="true">All</span><span class="chip">Sent</span><span class="chip">Received</span><span class="chip">Card</span>
      </div>
      ${days().map((d) => {
        const items = ACTIVITY.map((a, i) => [a, i]).filter(([a]) => a.day === d);
        const total = items.reduce((sum, [a]) => sum + a.amount, 0);
        return `<section class="day-card" ${id(`Activity.day.${d.toLowerCase()}`)}><div class="day-card-head"><span>${d}</span><b>${euro(total)}</b></div>${items.map(([a, i]) => row(a, i)).join('')}</section>`;
      }).join('')}
    `);
  }
  return phone('activity', `
    <h1 class="title">Activity</h1>
    <div class="segments" ${id('Activity.filters')}><span class="segment" aria-pressed="true">All</span><span class="segment">Sent</span><span class="segment">Received</span></div>
    ${days().map((d) => `<div class="day" ${id(`Activity.day.${d.toLowerCase()}`)}>${d}</div><div class="list">${ACTIVITY.map((a, i) => [a, i]).filter(([a]) => a.day === d).map(([a, i]) => row(a, i)).join('')}</div>`).join('')}
  `);
}

function card() {
  const frozen = state === 'frozen';
  const face = `
    <div class="kova-card" ${frozen ? 'data-frozen' : ''} ${id('Card.card')}>
      ${frozen ? `<div class="frozen-badge"><span>${icon('snow')}Frozen</span></div>` : ''}
      <div class="kova-card-top"><img src="logo.svg" alt="" /><span>DEBIT</span></div>
      <div><div class="kova-card-number">•••• 4821</div><div class="kova-card-name">${ME.name}</div></div>
    </div>`;
  if (has.cardButtons) {
    return phone('card', `
      <h1 class="title">Card</h1>
      ${face}
      <div class="card-actions">
        <a class="button" data-kind="${frozen ? 'kova' : 'ink'}" href="${link('card', frozen ? 'default' : 'frozen')}" ${id('Card.freeze')}>${icon('snow')}${frozen ? 'Unfreeze' : 'Freeze'}</a>
        <a class="button" data-kind="quiet" href="#" ${id('Card.details')}>${icon('eye')}Details</a>
      </div>
      <div class="settings">
        <div class="setting" ${id('Card.limit')}>${icon('limit')}<span>Spending limit</span><small>€500 a day</small>${icon('chevron', 'class="chevron"')}</div>
        <div class="setting" ${id('Card.pin')}>${icon('pin')}<span>Show PIN</span>${icon('chevron', 'class="chevron"')}</div>
        <div class="setting" ${id('Card.replace')}>${icon('swap')}<span>Replace card</span>${icon('chevron', 'class="chevron"')}</div>
      </div>
    `);
  }
  return phone('card', `
    <h1 class="title">Card</h1>
    ${face}
    <div class="settings">
      <div class="setting" ${id('Card.details')}>${icon('eye')}<span>Card details</span>${icon('chevron', 'class="chevron"')}</div>
      <div class="setting" ${id('Card.limit')}>${icon('limit')}<span>Spending limit</span><small>€500 a day</small>${icon('chevron', 'class="chevron"')}</div>
      <div class="setting" ${id('Card.pin')}>${icon('pin')}<span>Show PIN</span>${icon('chevron', 'class="chevron"')}</div>
      <div class="setting" ${id('Card.freeze')}>${icon('snow')}<span>Freeze card</span><span class="toggle" ${frozen ? 'data-on' : ''} style="flex:0 0 auto"></span></div>
      <div class="setting" ${id('Card.replace')}>${icon('swap')}<span>Replace card</span>${icon('chevron', 'class="chevron"')}</div>
    </div>
  `);
}

function profile() {
  return phone('profile', `
    <div class="profile-head" ${id('Profile.head')}>
      <span class="avatar" data-me data-size="lg">${ME.initials}</span>
      <h1>${ME.name}</h1>
      <p>${ME.handle}</p>
    </div>
    <div class="code-card" ${id('Profile.code')}>${icon('qr', 'stroke="#ffcc1a"')}<div><b>Your Kova code</b><span>Show it to get paid in person</span></div></div>
    <div class="settings">
      <div class="setting" ${id('Profile.details')}>${icon('person')}<span>Personal details</span>${icon('chevron', 'class="chevron"')}</div>
      <div class="setting" ${id('Profile.notifications')}>${icon('bell')}<span>Notifications</span>${icon('chevron', 'class="chevron"')}</div>
      <div class="setting" ${id('Profile.privacy')}>${icon('lock')}<span>Privacy</span>${icon('chevron', 'class="chevron"')}</div>
      <div class="setting" ${id('Profile.help')}>${icon('help')}<span>Help</span>${icon('chevron', 'class="chevron"')}</div>
    </div>
  `);
}

function phone(tab, body, withTabs = true) {
  return `<div class="phone">${statusBar()}<main class="screen">${body}</main>${withTabs ? tabs(tab) : ''}<div class="home-indicator"></div></div>`;
}

function tablet() {
  const nav = ['home', 'activity', 'card', 'profile'];
  const names = { home: 'Home', activity: 'Activity', card: 'Card', profile: 'You' };
  const side = `
    <aside class="side" ${id('Sidebar')}>
      <div class="mark"><img src="logo.svg" alt="" />Kova</div>
      ${nav.map((s) => `<a href="${link(s)}" ${screen === s ? 'aria-current="page"' : ''}>${icon(s)}${names[s]}</a>`).join('')}
      <div class="side-me"><span class="avatar" data-me data-size="sm">${ME.initials}</span>${ME.name}</div>
    </aside>`;
  const table = (items) => `
    <div class="table-row table-head"><span></span><span>Name</span><span>Day</span><span style="text-align:right">Amount</span></div>
    ${items.map((a, i) => `<div class="table-row" ${id(`Activity.row.${i}`)}>${avatar(a)}<div><div class="row-name">${a.who ? PEOPLE[a.who].name : a.shop}</div><div class="row-sub">${a.note}</div></div><span class="muted">${a.day}</span><span class="row-amount" ${a.amount > 0 ? 'data-in' : ''}>${euro(a.amount)}</span></div>`).join('')}`;
  const main = screen === 'activity'
    ? `<main class="main" data-one><h1 class="title">Activity</h1><div class="panel" ${id('Activity.table')}>${table(ACTIVITY)}</div></main>`
    : `<main class="main" data-one><h1 class="title">Good morning, Rosa</h1>
        <div class="tablet-money">${balance(2486.2)}</div>
        <div class="panel" ${id('Home.recent')}><h2>Recent</h2><div class="list">${ACTIVITY.slice(0, 6).map(row).join('')}</div></div>
      </main>`;
  return `<div class="tablet-wrap">${statusBar()}<div class="tablet">${side}${main}</div></div>`;
}

const screens = { home, send, request, activity, card, profile };
document.getElementById('app').innerHTML = device === 'tablet' ? tablet() : (screens[screen] ?? home)();
document.title = `Kova · ${screen}`;
document.documentElement.dataset.ready = '';
