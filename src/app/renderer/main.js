// All text from outside is set with textContent, never as HTML.
const api = window.pcRemote;
const $ = (id) => document.getElementById(id);

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

let messageTimer;
function say(text) {
  $('message').textContent = text;
  $('message').hidden = false;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { $('message').hidden = true; }, 6000);
}

/** Runs an app action and shows why it failed, if it did. */
async function attempt(action, done) {
  try {
    const result = await action();
    if (done) say(done);
    return result;
  } catch (error) {
    say(error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    return undefined;
  }
}

const RESULTS = { ok: 'Reachable', down: 'Not reachable', unknown: 'Could not test (is the internet down?)' };

const TITLES = {
  off: ['Off', 'Instinct cannot reach this PC.'],
  starting: ['Turning on…', 'Connecting to Tailscale.'],
  on: ['On', 'Instinct has full access to this PC.'],
  stopping: ['Turning off…', 'Closing access.'],
  close_failed: ['NOT fully closed', 'The server is stopped, but Funnel could not be turned off.'],
};

let state;
let currentTab = 'home';

async function showHome() {
  state = await api.getState();
  const settings = await api.getSettings();
  let [title, detail] = TITLES[state.state];
  if (state.state === 'on' && state.error) [title, detail] = ['Reconnecting…', 'Access resumes as soon as the connection returns.'];
  if (state.state === 'off' && state.wanted) [title, detail] = ['Waiting to connect', 'The app keeps trying until it works.'];
  $('stateTitle').textContent = title;
  $('stateDetail').textContent = detail;
  $('toggle').setAttribute('aria-pressed', String(state.wanted));
  $('toggle').setAttribute('aria-label', state.wanted ? 'Turn access off' : 'Turn access on');
  $('toggle').dataset.state = state.error && state.state !== 'close_failed' ? 'waiting' : state.state;
  $('problem').hidden = !state.error;
  $('problem').textContent = state.error ?? '';
  $('waiting').hidden = !state.waiting;
  $('waiting').textContent = `${state.waiting} deletion(s) waiting for your answer`;
  $('address').textContent = state.publicUrl ?? '–';
  $('lastRequest').textContent = state.lastRequest
    ? `${new Date(state.lastRequest.time).toLocaleString()} (${state.lastRequest.route})`
    : 'None yet';
  $('checked').textContent = state.checked
    ? `${RESULTS[state.checked.result]} at ${new Date(state.checked.time).toLocaleTimeString()}`
    : 'Not tested yet';
  $('firstRun').hidden = settings.firstRunDone;
  await showJobs();
}

async function showJobs() {
  const jobs = (await api.listJobs()).toReversed().slice(0, 15);
  const items = jobs.map((job) => {
    const item = element('li');
    item.append(element('span', job.status, `tag ${job.status}`), element('span', job.label, 'grow'));
    const button = (text, run) => {
      const node = element('button', text);
      node.type = 'button';
      node.addEventListener('click', () => attempt(run));
      item.append(node);
    };
    if (job.status === 'running') button('Stop', () => api.stopJob(job.job_id));
    else if (job.claude) button('Open on desktop', () => api.openClaudeWindow(job.job_id));
    return item;
  });
  $('jobs').replaceChildren(...(items.length ? items : [element('li', 'No jobs yet.', 'muted')]));
}

async function showChecks() {
  $('checks').replaceChildren(element('li', 'Checking…', 'muted'));
  const checks = await attempt(() => api.checkSetup()) ?? [];
  $('checks').replaceChildren(...checks.map((check) => {
    const item = element('li');
    item.append(
      element('span', check.ok ? 'OK' : 'Fix', `tag ${check.ok ? 'done' : 'failed'}`),
      element('span', check.label),
      element('span', check.detail, 'muted grow'),
    );
    return item;
  }));
}

async function showActivity() {
  const entries = await attempt(() => api.getActivity($('search').value)) ?? [];
  const items = entries.map((entry) => {
    const item = element('li');
    const details = element('details', undefined, 'grow');
    const summary = element('summary');
    summary.append(
      element('span', entry.outcome, `tag ${entry.outcome}`),
      element('span', new Date(entry.time).toLocaleString(), 'muted'),
      element('span', `${entry.source} · ${entry.tool}`),
    );
    details.append(summary, element('pre', JSON.stringify({ args: entry.args, detail: entry.detail }, null, 2)));
    item.append(details);
    return item;
  });
  $('entries').replaceChildren(...(items.length ? items : [element('li', 'Nothing found.', 'muted')]));
}

async function showSettings() {
  const settings = await api.getSettings();
  for (const control of document.querySelectorAll('[data-setting]')) {
    const value = settings[control.dataset.setting];
    if (control.type === 'checkbox') control.checked = value;
    else control.value = value;
  }
}

const SHOW = {
  home: showHome,
  connect: async () => {
    $('key').textContent = await api.getKeyMasked();
    await showChecks();
  },
  activity: showActivity,
  settings: showSettings,
};

for (const tab of document.querySelectorAll('[data-tab]')) {
  tab.addEventListener('click', () => {
    currentTab = tab.dataset.tab;
    for (const other of document.querySelectorAll('[data-tab]')) other.classList.toggle('active', other === tab);
    for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== currentTab;
    attempt(SHOW[currentTab]);
  });
}

$('toggle').addEventListener('click', () => attempt(() => api.setOn(!state.wanted)));
$('firstRunDone').addEventListener('click', () => attempt(async () => {
  await api.setSettings({ firstRunDone: true });
  await showHome();
}));
$('waiting').addEventListener('click', () => attempt(() => api.showConfirmations()));
$('recheck').addEventListener('click', showChecks);
$('refreshActivity').addEventListener('click', showActivity);
$('search').addEventListener('input', showActivity);

const DONE = {
  copyKey: 'Key copied.',
  copyInstructions: 'Instructions copied. Paste them into Instinct.',
  copyMcp: 'MCP settings copied.',
};
for (const button of document.querySelectorAll('[data-action]')) {
  button.addEventListener('click', async () => {
    const { action } = button.dataset;
    const result = await attempt(() => api[action](), DONE[action]);
    if (action === 'newKey' && result) {
      $('key').textContent = await api.getKeyMasked();
      say('New key created. Send Instinct the new instructions.');
    }
  });
}

for (const control of document.querySelectorAll('[data-setting]')) {
  control.addEventListener('change', async () => {
    const value = control.type === 'checkbox' ? control.checked : control.value;
    await attempt(() => api.setSettings({ [control.dataset.setting]: value }));
    await showSettings(); // shows what was really saved
  });
}

api.onUpdate(() => {
  if (currentTab === 'home') attempt(showHome);
});
// Job status changes without an app event.
setInterval(() => {
  if (currentTab === 'home' && !document.hidden) showJobs().catch(() => {});
}, 3000);

attempt(showHome);
