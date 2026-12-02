// Simulated data: no hardware. Fluid drains on a timer, backrest moves on button press.
// Patients are saved in localStorage so they survive a page refresh.

const KEY = 'smart-monitor-patients';
const MAX_ANGLE = 60;  // fully sitting
const CRITICAL = 5;    // % at which bottle counts as empty
const SPEED = 60;      // demo speed: 1 real second = 60 simulated seconds. Set 1 for real time.

const $ = id => document.getElementById(id);
const tpl = $('card-tpl');
let audio = null;

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(saved)) return saved;
  } catch {}
  return []; // first open: no patients
}

function newPatient(p) {
  return { running: true, angle: 0, target: 0, alerted: false, ...p };
}

// `el` holds DOM nodes, so leave it out of storage.
const save = () => localStorage.setItem(KEY, JSON.stringify(patients, (k, v) => (k === 'el' ? undefined : v)));

let patients = load();

function addCard(p) {
  const card = tpl.content.firstElementChild.cloneNode(true);
  const q = sel => card.querySelector(sel);
  q('.name').textContent = p.name;
  q('.bed-no').textContent = 'Bed ' + p.bed;
  q('.fluid-type').textContent = p.type || 'IV fluid'; // older saved patients have no type
  p.el = { card, fluid: q('.fluid'), pct: q('.pct'), ml: q('.ml'), eta: q('.eta'), toggle: q('.toggle'),
           badge: q('.badge'), back: q('.back'), angle: q('.angle'), state: q('.lift-state') };

  q('.toggle').onclick = () => { if (p.ml > 0) p.running = !p.running; render(p); save(); };
  q('.replace').onclick = () => { p.ml = p.cap; p.alerted = false; render(p); renderAlert(); save(); };
  q('.up').onclick = () => (p.target = MAX_ANGLE);
  q('.down').onclick = () => (p.target = 0);
  q('.stop').onclick = () => (p.target = p.angle);
  q('.remove').onclick = async () => {
    if (!(await ask(`${p.name} (Bed ${p.bed}) will be removed from the list.`))) return;
    patients = patients.filter(x => x !== p);
    card.remove();
    renderAlert();
    save();
  };

  $('patients').append(card);
  render(p);
}

const minsLeft = p => p.ml / p.rate;
const alertMin = p => p.alertMin ?? 10; // patients saved before this feature default to 10 min

function status(p) {
  if ((p.ml / p.cap) * 100 <= CRITICAL) return 'critical';
  if (minsLeft(p) <= alertMin(p)) return 'low';
  return 'ok';
}

// 83.5 minutes -> "1:23:30"
function clock(mins) {
  const s = Math.ceil(mins * 60);
  const pad = n => String(n).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

function render(p) {
  const pct = (p.ml / p.cap) * 100;
  const s = status(p);
  p.el.card.className = 'card ' + s;
  p.el.badge.textContent = { ok: 'Normal', low: 'Ending soon', critical: 'Replace now' }[s];
  p.el.fluid.style.height = pct + '%';
  p.el.pct.textContent = p.ml <= 0 ? 'Empty' : clock(minsLeft(p));
  p.el.ml.textContent = `${Math.round(pct)}% · ${Math.round(p.ml)} / ${p.cap} ml`;
  p.el.eta.textContent = (p.ml > 0 && !p.running ? 'Paused · ' : '') + `Alert at ${alertMin(p)} min left`;
  p.el.toggle.textContent = p.running ? 'Pause IV' : 'Start IV';

  const a = Math.round(p.angle);
  p.el.back.style.transform = `rotate(${a}deg)`;
  p.el.angle.textContent = a + '°';
  p.el.state.textContent =
    a !== p.target ? (p.target > a ? 'Lifting…' : 'Lowering…')
    : a === 0 ? 'Lying down' : a === MAX_ANGLE ? 'Sitting up' : 'Stopped';
}

function renderAlert() {
  const low = patients.filter(p => status(p) !== 'ok');
  $('alert').hidden = !low.length;
  $('alert').textContent = '⚠ IV ending: ' + low.map(p => `Bed ${p.bed} (${p.name}) ${Math.ceil(minsLeft(p))} min`).join(', ');
  $('empty').hidden = patients.length > 0;
  document.body.classList.toggle('no-patients', !patients.length);
  $('iv-count').hidden = !low.length;
  $('iv-count').textContent = low.length;
  $('summary').hidden = !patients.length;
  $('summary').classList.toggle('warn', low.length > 0);
  $('summary').textContent = low.length ? `${low.length} alert${low.length > 1 ? 's' : ''}` : 'All normal';
}

// Bottom tab bar
const TITLES = { iv: 'IV Monitoring', bed: 'Assistive Bed Control' };
function setTab(tab) {
  document.body.dataset.tab = tab;
  $('subtitle').textContent = TITLES[tab];
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tabbar button').forEach(b => (b.onclick = () => setTab(b.dataset.tab)));

function notify(p) {
  const msg = `Bed ${p.bed} – ${p.name}: IV ends in ${Math.ceil(minsLeft(p))} min`;
  if (audio) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.2;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + 0.5);
  }
  navigator.vibrate?.([300, 100, 300]);
  if (window.Notification?.permission === 'granted') new Notification('IV Alert', { body: msg });
}

// IV drain: every second, subtract rate * speed / 60 ml from running bottles.
setInterval(() => {
  for (const p of patients) {
    if (p.running) p.ml = Math.max(0, p.ml - (p.rate * SPEED) / 60);
    if (p.ml === 0) p.running = false;
    const s = status(p);
    if (s !== 'ok' && !p.alerted) { p.alerted = true; notify(p); }
    if (s === 'ok') p.alerted = false;
    render(p);
  }
  renderAlert();
  save();
}, 1000);

// Bed motor: move backrest 1 degree every 50 ms toward target.
setInterval(() => {
  for (const p of patients) {
    if (p.angle === p.target) continue;
    p.angle += Math.sign(p.target - p.angle);
    render(p);
  }
}, 50);

// In-app confirm sheet (replaces the browser's confirm() popup). Resolves true on "Remove".
function ask(msg) {
  const d = $('confirm-dlg');
  $('confirm-msg').textContent = msg;
  d.returnValue = '';
  d.showModal();
  return new Promise(res => d.addEventListener('close', () => res(d.returnValue === 'yes'), { once: true }));
}

// Custom dropdowns: each .field's radio list becomes a pop-up menu under a button.
const fields = [...document.querySelectorAll('.chips')].map(c => c.parentElement);
const closeMenus = () => fields.forEach(f => f.classList.remove('open'));
fields.forEach(field => {
  const list = field.querySelector('.chips');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dd-btn';
  btn.setAttribute('aria-haspopup', 'listbox');
  field.insertBefore(btn, list);
  field.sync = () => (btn.textContent = list.querySelector(':checked + span').textContent);
  btn.onclick = () => {
    const open = !field.classList.contains('open');
    closeMenus();
    field.classList.toggle('open', open);
  };
  list.onchange = field.sync;
  list.onclick = e => { if (e.target.closest('label')) field.classList.remove('open'); };
  field.sync();
});
document.addEventListener('click', e => { if (!e.target.closest('.field')) closeMenus(); });
// form.reset() restores the default radios; refresh button text after it runs
$('add-form').addEventListener('reset', () => setTimeout(() => fields.forEach(f => f.sync())));

// Timer steppers: − / + change hours (1 h steps, 0–24) and minutes (5 min steps, 0–55).
const form = $('add-form');
const showStep = st => (st.querySelector('output').textContent = `${st.querySelector('input').value} ${st.dataset.unit}`);
document.querySelectorAll('.stepper').forEach(st => {
  const input = st.querySelector('input');
  const { min, max, step } = st.dataset;
  const change = dir => {
    input.value = Math.min(+max, Math.max(+min, +input.value + dir * step));
    // Timer can't be 0 h 0 min: bump minutes to 5 so 0 hours still works.
    const { hrs, mins } = form.elements;
    if (+hrs.value === 0 && +mins.value === 0) mins.value = 5;
    form.querySelectorAll('.stepper').forEach(showStep);
  };
  st.querySelector('.dec').onclick = () => change(-1);
  st.querySelector('.inc').onclick = () => change(1);
});

// Add patient dialog
$('add').onclick = $('add-empty').onclick = () => { closeMenus(); $('add-dlg').showModal(); };
$('add-form').onsubmit = e => {
  if (e.submitter?.value !== 'ok') return;
  const f = new FormData(e.target);
  const cap = +f.get('cap');
  const duration = +f.get('hrs') * 60 + +f.get('mins'); // how long the bottle should run, in minutes
  const p = newPatient({
    name: f.get('name').trim(),
    type: f.get('type').trim(),
    bed: f.get('bed').trim(),
    cap,
    ml: cap,
    rate: cap / duration,
    alertMin: +f.get('alertMin'),
    running: f.get('start') === 'on',
  });
  patients.push(p);
  addCard(p);
  renderAlert();
  save();
  e.target.reset();
};

// Browsers allow sound/notifications only after a user tap, so unlock them on the first tap anywhere.
document.addEventListener('pointerdown', () => {
  audio ??= new AudioContext();
  if (window.Notification?.permission === 'default') Notification.requestPermission();
}, { once: true });

patients.forEach(addCard);
renderAlert();
setTab('iv');

// Hide splash screen shortly after the app opens.
setTimeout(() => $('splash').classList.add('hide'), 1200);
