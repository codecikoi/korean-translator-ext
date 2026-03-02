// ─── Constants ───
const KOREAN_REGEX = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/;
const WRAPPER_CLASS = 'kr-translate-wrapper';
const TRANSLATION_CLASS = 'kr-translation-text';
const ORIGINAL_CLASS = 'kr-original-text';
const TRANSLATED_ATTR = 'data-kr-translated';

const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'CODE', 'PRE', 'SVG',
]);

const BATCH_SIZE = 20;
const BATCH_DELAY_MS = 300;
const MAX_TEXT_LENGTH = 500;

// ─── State ───
const state = {
  enabled: false,
  settings: null,
  processedNodes: new WeakSet(),
  pendingBatch: [],
  batchTimer: null,
  observer: null,
  batchCounter: 0,
};

// ─── Initialization ───
async function init() {
  const settings = await new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (response) => {
      resolve(response || { targetLang: 'ru', model: 'llama-3.1-8b-instant', enabled: true, apiKey: '' });
    });
  });

  state.settings = settings;

  if (!settings.apiKey || !settings.enabled) return;
  state.enabled = true;

  scanDocument();
  startMutationObserver();
}

// ─── DOM Scanning ───
function scanDocument(rootNode = document.body) {
  if (!rootNode || !state.enabled) return;

  const walker = document.createTreeWalker(
    rootNode,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (state.processedNodes.has(node)) return NodeFilter.FILTER_REJECT;

        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;

        if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;

        // Skip our own elements
        if (parent.closest('.' + WRAPPER_CLASS)) return NodeFilter.FILTER_REJECT;

        const text = node.textContent.trim();
        if (text.length === 0) return NodeFilter.FILTER_REJECT;
        if (!KOREAN_REGEX.test(text)) return NodeFilter.FILTER_REJECT;

        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );

  const koreanNodes = [];
  while (walker.nextNode()) {
    koreanNodes.push(walker.currentNode);
  }

  for (const textNode of koreanNodes) {
    queueForTranslation(textNode);
  }
}

// ─── Queue Text Node for Translation ───
function queueForTranslation(textNode) {
  if (state.processedNodes.has(textNode)) return;
  state.processedNodes.add(textNode);

  const text = textNode.textContent.trim();
  if (!text || !KOREAN_REGEX.test(text)) return;

  // Wrap: <span class="kr-translate-wrapper">
  //         <span class="kr-original-text">original</span>
  //         <span class="kr-translation-text">translation</span>
  //       </span>
  const wrapper = document.createElement('span');
  wrapper.className = WRAPPER_CLASS;
  wrapper.setAttribute(TRANSLATED_ATTR, 'pending');

  const originalSpan = document.createElement('span');
  originalSpan.className = ORIGINAL_CLASS;
  originalSpan.textContent = textNode.textContent;

  const translationSpan = document.createElement('span');
  translationSpan.className = TRANSLATION_CLASS;

  wrapper.appendChild(originalSpan);
  wrapper.appendChild(translationSpan);

  textNode.parentNode.replaceChild(wrapper, textNode);

  state.pendingBatch.push({ text, wrapper, translationSpan });
  scheduleBatchFlush();
}

// ─── Batch Management ───
function scheduleBatchFlush() {
  clearTimeout(state.batchTimer);
  state.batchTimer = setTimeout(() => flushBatches(), BATCH_DELAY_MS);
}

function flushBatches() {
  if (state.pendingBatch.length === 0) return;

  // Prioritize visible content
  const sorted = state.pendingBatch.sort((a, b) => {
    const aVis = isInViewport(a.wrapper);
    const bVis = isInViewport(b.wrapper);
    if (aVis && !bVis) return -1;
    if (!aVis && bVis) return 1;
    return 0;
  });

  state.pendingBatch = [];

  for (let i = 0; i < sorted.length; i += BATCH_SIZE) {
    const chunk = sorted.slice(i, i + BATCH_SIZE);
    sendBatch(chunk);
  }
}

function isInViewport(el) {
  const rect = el.getBoundingClientRect();
  return (
    rect.top < window.innerHeight &&
    rect.bottom > 0 &&
    rect.left < window.innerWidth &&
    rect.right > 0
  );
}

// ─── Send Batch to Service Worker ───
async function sendBatch(items) {
  const batchId = `batch_${++state.batchCounter}`;
  const texts = items.map(item =>
    item.text.length > MAX_TEXT_LENGTH
      ? item.text.substring(0, MAX_TEXT_LENGTH) + '...'
      : item.text
  );

  try {
    const response = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        { type: 'TRANSLATE_BATCH', payload: { texts, batchId } },
        (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          if (!response?.success) {
            reject(new Error(response?.error || 'Translation failed'));
            return;
          }
          resolve(response.payload);
        },
      );
    });

    if (response?.translations) {
      applyTranslations(items, response.translations);
    }
  } catch (err) {
    console.warn('[Korean Translator] Batch failed:', err.message);
    for (const item of items) {
      item.wrapper.setAttribute(TRANSLATED_ATTR, 'error');
      item.translationSpan.textContent = 'Translation error';
    }
  }
}

// ─── Apply Translations to DOM ───
function applyTranslations(items, translations) {
  requestAnimationFrame(() => {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const translation = translations[i];

      if (!translation) {
        item.wrapper.setAttribute(TRANSLATED_ATTR, 'failed');
        continue;
      }

      item.translationSpan.textContent = translation;
      item.wrapper.setAttribute(TRANSLATED_ATTR, 'done');
    }
  });
}

// ─── MutationObserver for Dynamic Content ───
function startMutationObserver() {
  state.observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.classList?.contains(WRAPPER_CLASS) ||
              node.classList?.contains(TRANSLATION_CLASS)) {
            continue;
          }
          scanDocument(node);
        } else if (node.nodeType === Node.TEXT_NODE) {
          if (KOREAN_REGEX.test(node.textContent) && !state.processedNodes.has(node)) {
            queueForTranslation(node);
          }
        }
      }
    }
  });

  state.observer.observe(document.body, {
    childList: true,
    subtree: true,
  });
}

// ─── Toggle Original/Translation on Click ───
const SHOWING_ATTR = 'data-kr-showing';

document.addEventListener('click', (e) => {
  const wrapper = e.target.closest('.' + WRAPPER_CLASS);
  if (!wrapper) return;
  if (wrapper.getAttribute(TRANSLATED_ATTR) !== 'done') return;

  const current = wrapper.getAttribute(SHOWING_ATTR);
  if (current === 'original') {
    wrapper.removeAttribute(SHOWING_ATTR);
  } else {
    wrapper.setAttribute(SHOWING_ATTR, 'original');
  }
});

// ─── Toggle All Translations (from popup) ───
function toggleTranslations(show) {
  const wrappers = document.querySelectorAll('.' + WRAPPER_CLASS + '[' + TRANSLATED_ATTR + '="done"]');
  wrappers.forEach(wrapper => {
    if (show) {
      wrapper.removeAttribute(SHOWING_ATTR);
    } else {
      wrapper.setAttribute(SHOWING_ATTR, 'original');
    }
  });
}

// ─── Listen for Messages from Popup ───
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'TOGGLE_TRANSLATION') {
    toggleTranslations(message.payload);
    state.enabled = message.payload;
    sendResponse({ ok: true });
  }
});

// ─── Start ───
init();
