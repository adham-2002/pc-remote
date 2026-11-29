const api = window.pcRemote;
const list = document.getElementById('requests');
const SOURCES = { api: 'Instinct', mcp: 'Instinct (MCP)', hook: 'Claude Code' };
let shown = '';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, className, run) {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', run);
  return node;
}

async function show() {
  const waiting = await api.listConfirmations();
  const ids = waiting.map((item) => item.confirmation_id).join();
  if (ids === shown) return;
  shown = ids;
  list.replaceChildren(...waiting.map((item) => {
    const row = element('li', undefined, 'request');
    const allow = button('Allow', 'danger', () => api.allow(item.confirmation_id));
    // Stops a click meant for the previous list from allowing a new request.
    allow.disabled = true;
    setTimeout(() => { allow.disabled = false; }, 1000);
    const deny = button('Deny', 'primary', () => api.deny(item.confirmation_id));
    const actions = element('div', undefined, 'row');
    actions.append(deny, allow);
    row.append(
      element('strong', item.summary),
      element('span', `Asked by ${SOURCES[item.source] ?? item.source} at ${new Date(item.requested_at).toLocaleString()}`, 'muted'),
      element('pre', item.details),
      actions,
    );
    return row;
  }));
  list.querySelector('button.primary')?.focus();
}

api.onUpdate(show);
show();
