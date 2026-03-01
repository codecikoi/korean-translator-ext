const DEFAULTS = {
  targetLang: 'ru',
  model: 'llama-3.1-8b-instant',
  enabled: true,
  apiKey: '',
};

const els = {
  enabled: document.getElementById('enabled'),
  apiKey: document.getElementById('apiKey'),
  targetLang: document.getElementById('targetLang'),
  model: document.getElementById('model'),
  saveBtn: document.getElementById('saveBtn'),
  status: document.getElementById('status'),
};

// Load settings
chrome.storage.sync.get(DEFAULTS, (settings) => {
  els.enabled.checked = settings.enabled;
  els.apiKey.value = settings.apiKey;
  els.targetLang.value = settings.targetLang;
  els.model.value = settings.model;
});

// Save
els.saveBtn.addEventListener('click', () => {
  const apiKey = els.apiKey.value.trim();

  if (!apiKey) {
    showStatus('Please enter an API key.', 'error');
    return;
  }

  if (!apiKey.startsWith('gsk_')) {
    showStatus('API key should start with "gsk_".', 'error');
    return;
  }

  const settings = {
    enabled: els.enabled.checked,
    apiKey,
    targetLang: els.targetLang.value,
    model: els.model.value,
  };

  chrome.storage.sync.set(settings, () => {
    showStatus('Saved! Reload pages to apply.', 'success');
    notifyActiveTab(settings.enabled);
  });
});

// Instant toggle
els.enabled.addEventListener('change', () => {
  notifyActiveTab(els.enabled.checked);
});

function notifyActiveTab(enabled) {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]) {
      chrome.tabs.sendMessage(tabs[0].id, {
        type: 'TOGGLE_TRANSLATION',
        payload: enabled,
      }).catch(() => {}); // ignore if content script not loaded
    }
  });
}

function showStatus(message, type) {
  els.status.textContent = message;
  els.status.className = 'status ' + (type || '');
  setTimeout(() => {
    els.status.textContent = '';
    els.status.className = 'status';
  }, 3000);
}
