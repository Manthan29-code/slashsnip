// sidepanel/sidepanel.js
// All reads/writes go through chrome.storage.local under one key,
// 'snipcmd_commands', as an array of:
//   { id, trigger, expansion, category, createdAt, updatedAt }
// The content script listens to chrome.storage.onChanged and rebuilds its
// trie automatically, so no messaging is needed between this panel and
// the content scripts.

const STORAGE_KEY = 'snipcmd_commands';

const els = {
  editId: document.getElementById('edit-id'),
  trigger: document.getElementById('trigger'),
  category: document.getElementById('category'),
  categoryList: document.getElementById('category-list'),
  expansion: document.getElementById('expansion'),
  saveBtn: document.getElementById('save-btn'),
  cancelEditBtn: document.getElementById('cancel-edit-btn'),
  formTitle: document.getElementById('form-title'),
  formError: document.getElementById('form-error'),
  search: document.getElementById('search'),
  listContainer: document.getElementById('list-container'),
  emptyState: document.getElementById('empty-state'),
  exportBtn: document.getElementById('export-btn'),
  importInput: document.getElementById('import-input')
};

let allCommands = [];

// --- storage helpers -------------------------------------------------
function loadCommands() {
  chrome.storage.local.get(STORAGE_KEY, (data) => {
    allCommands = data[STORAGE_KEY] || [];
    render();
  });
}

function saveCommands(next) {
  allCommands = next;
  chrome.storage.local.set({ [STORAGE_KEY]: next }, render);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[STORAGE_KEY]) {
    allCommands = changes[STORAGE_KEY].newValue || [];
    render();
  }
});

// --- validation --------------------------------------------------------
function normalizeTrigger(raw) {
  return raw.trim().replace(/^\\+/, '').replace(/\s+/g, '');
}

function validate(trigger, expansion, editId) {
  if (!trigger) return 'Trigger is required.';
  if (!/^[a-zA-Z0-9_]+$/.test(trigger)) {
    return 'Trigger can only contain letters, numbers, and underscores.';
  }
  if (!expansion.trim()) return 'Expansion text is required.';
  const clash = allCommands.find((c) => c.trigger === trigger && c.id !== editId);
  if (clash) return `"\\${trigger}" already exists. Edit that command instead, or pick a different trigger.`;
  return null;
}

// --- form ---------------------------------------------------------------
function resetForm() {
  els.editId.value = '';
  els.trigger.value = '';
  els.category.value = '';
  els.expansion.value = '';
  els.formTitle.textContent = 'New command';
  els.cancelEditBtn.hidden = true;
  els.saveBtn.textContent = 'Save command';
  hideError();
}

function showError(msg) {
  els.formError.textContent = msg;
  els.formError.hidden = false;
}
function hideError() {
  els.formError.hidden = true;
}

function startEdit(cmd) {
  els.editId.value = cmd.id;
  els.trigger.value = cmd.trigger;
  els.category.value = cmd.category || '';
  els.expansion.value = cmd.expansion;
  els.formTitle.textContent = `Editing \\${cmd.trigger}`;
  els.cancelEditBtn.hidden = false;
  els.saveBtn.textContent = 'Update command';
  hideError();
  els.trigger.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

els.cancelEditBtn.addEventListener('click', resetForm);

els.saveBtn.addEventListener('click', () => {
  const editId = els.editId.value || null;
  const trigger = normalizeTrigger(els.trigger.value);
  const expansion = els.expansion.value;
  const category = els.category.value.trim() || 'General';

  const err = validate(trigger, expansion, editId);
  if (err) {
    showError(err);
    return;
  }

  let next;
  if (editId) {
    next = allCommands.map((c) =>
      c.id === editId ? { ...c, trigger, expansion, category, updatedAt: Date.now() } : c
    );
  } else {
    next = [
      ...allCommands,
      {
        id: 'c-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        trigger,
        expansion,
        category,
        createdAt: Date.now()
      }
    ];
  }
  saveCommands(next);
  resetForm();
});

function deleteCommand(id) {
  const cmd = allCommands.find((c) => c.id === id);
  if (!cmd) return;
  // eslint-disable-next-line no-alert
  if (!confirm(`Delete "\\${cmd.trigger}"? This only removes this command from SlashSnip's own storage \u2014 nothing else is touched.`)) {
    return;
  }
  saveCommands(allCommands.filter((c) => c.id !== id));
}

// --- list rendering (grouped by category, filtered by search) ----------
function matchesSearch(cmd, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    cmd.trigger.toLowerCase().includes(q) ||
    (cmd.category || '').toLowerCase().includes(q) ||
    cmd.expansion.toLowerCase().includes(q)
  );
}

function render() {
  // keep the category datalist fresh for autocomplete in the form
  const categories = [...new Set(allCommands.map((c) => c.category || 'General'))].sort();
  els.categoryList.innerHTML = categories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('');

  const query = els.search.value.trim();
  const filtered = allCommands.filter((c) => matchesSearch(c, query));

  els.emptyState.hidden = allCommands.length > 0;
  els.listContainer.innerHTML = '';

  if (filtered.length === 0) {
    if (allCommands.length > 0) {
      els.listContainer.innerHTML = `<p class="empty-state">No commands match "${escapeHtml(query)}".</p>`;
    }
    return;
  }

  const groups = new Map();
  for (const cmd of filtered) {
    const cat = cmd.category || 'General';
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(cmd);
  }

  for (const [cat, cmds] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const groupEl = document.createElement('div');
    groupEl.className = 'category-group';
    const heading = document.createElement('h3');
    heading.textContent = `${cat} (${cmds.length})`;
    groupEl.appendChild(heading);

    for (const cmd of cmds.sort((a, b) => a.trigger.localeCompare(b.trigger))) {
      groupEl.appendChild(renderCommandCard(cmd));
    }
    els.listContainer.appendChild(groupEl);
  }
}

function renderCommandCard(cmd) {
  const card = document.createElement('div');
  card.className = 'command-card';
  card.innerHTML = `
    <div class="command-top">
      <span class="command-trigger">\\${escapeHtml(cmd.trigger)}</span>
      <span class="command-actions">
        <button type="button" data-action="edit">Edit</button>
        <button type="button" data-action="delete">Delete</button>
      </span>
    </div>
    <div class="command-preview">${escapeHtml(cmd.expansion)}</div>
  `;
  card.querySelector('[data-action="edit"]').addEventListener('click', () => startEdit(cmd));
  card.querySelector('[data-action="delete"]').addEventListener('click', () => deleteCommand(cmd.id));
  return card;
}

els.search.addEventListener('input', render);

// --- import / export -----------------------------------------------------
els.exportBtn.addEventListener('click', () => {
  const payload = JSON.stringify(allCommands, null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `slashsnip-commands-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

els.importInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error('File must contain a JSON array of commands.');

    const valid = [];
    for (const item of parsed) {
      if (!item || typeof item.trigger !== 'string' || typeof item.expansion !== 'string') continue;
      valid.push({
        id: item.id && typeof item.id === 'string' ? item.id : 'c-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        trigger: normalizeTrigger(item.trigger),
        expansion: item.expansion,
        category: typeof item.category === 'string' && item.category.trim() ? item.category.trim() : 'General',
        createdAt: item.createdAt || Date.now()
      });
    }

    if (valid.length === 0) {
      alert('No valid commands found in that file.');
      return;
    }

    // eslint-disable-next-line no-alert
    const merge = confirm(
      `Found ${valid.length} valid command(s).\n\nOK = merge with existing (imported triggers overwrite matching existing ones)\nCancel = replace your entire list with this file`
    );

    let next;
    if (merge) {
      const byTrigger = new Map(allCommands.map((c) => [c.trigger, c]));
      for (const v of valid) byTrigger.set(v.trigger, v);
      next = [...byTrigger.values()];
    } else {
      next = valid;
    }
    saveCommands(next);
  } catch (err) {
    alert('Import failed: ' + err.message);
  } finally {
    els.importInput.value = '';
  }
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

loadCommands();
