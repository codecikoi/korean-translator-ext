// ─── Constants ───
const MSG = {
  TRANSLATE_BATCH: 'TRANSLATE_BATCH',
  GET_SETTINGS: 'GET_SETTINGS',
  TOGGLE_TRANSLATION: 'TOGGLE_TRANSLATION',
};

const DEFAULTS = {
  targetLang: 'ru',
  model: 'llama-3.1-8b-instant',
  enabled: true,
  apiKey: '',
};

// ─── Cache ───
const CACHE_PREFIX = 'cache_';
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function cacheKey(lang, text) {
  return `${CACHE_PREFIX}${lang}_${text}`;
}

async function getCached(keys) {
  return new Promise(resolve => chrome.storage.local.get(keys, resolve));
}

async function setCached(entries) {
  return new Promise(resolve => chrome.storage.local.set(entries, resolve));
}

async function cleanupStaleCache() {
  const all = await new Promise(resolve => chrome.storage.local.get(null, resolve));
  const now = Date.now();
  const staleKeys = [];
  for (const [key, val] of Object.entries(all)) {
    if (key.startsWith(CACHE_PREFIX) && (now - (val.ts || 0)) > CACHE_TTL_MS) {
      staleKeys.push(key);
    }
  }
  if (staleKeys.length > 0) {
    await new Promise(resolve => chrome.storage.local.remove(staleKeys, resolve));
  }
}

// Run cleanup on extension startup
cleanupStaleCache();

// ─── Rate Limiting ───
let lastRequestTime = 0;
const MIN_REQUEST_INTERVAL_MS = 250;

// ─── Message Listener ───
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === MSG.TRANSLATE_BATCH) {
    handleTranslateBatch(message.payload)
      .then(result => sendResponse({ success: true, payload: result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true; // keep channel open for async
  }

  if (message.type === MSG.GET_SETTINGS) {
    chrome.storage.sync.get(DEFAULTS, (settings) => {
      sendResponse(settings);
    });
    return true;
  }
});

// ─── Core Translation ───
async function handleTranslateBatch(payload) {
  const settings = await getSettings();

  if (!settings.apiKey) {
    throw new Error('API key not configured. Click the extension icon to set it.');
  }

  const { texts, batchId } = payload;
  const lang = settings.targetLang;
  const langName = lang === 'ru' ? 'Russian' : 'English';

  // 1. Look up each text in cache
  const keys = texts.map(t => cacheKey(lang, t));
  const cached = await getCached(keys);

  // 2. Split into cached and uncached
  const translations = new Array(texts.length).fill(null);
  const uncachedIndices = [];

  for (let i = 0; i < texts.length; i++) {
    const entry = cached[keys[i]];
    if (entry && (Date.now() - entry.ts) < CACHE_TTL_MS) {
      translations[i] = entry.translation;
    } else {
      uncachedIndices.push(i);
    }
  }

  // 3. Call API only for uncached texts
  if (uncachedIndices.length > 0) {
    const numberedTexts = uncachedIndices
      .map((origIdx, seqIdx) => `[${seqIdx}] ${texts[origIdx]}`)
      .join('\n');
    const systemPrompt = buildSystemPrompt(langName);

    await throttle();

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify({
        model: settings.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: numberedTexts },
        ],
        temperature: 0.1,
        max_tokens: 4096,
      }),
    });

    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after') || 'a few seconds';
      throw new Error(`Rate limited. Retry after ${retryAfter}.`);
    }

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(`Groq API error ${response.status}: ${errBody}`);
    }

    const data = await response.json();
    const rawContent = data.choices[0]?.message?.content || '';
    const apiTranslations = parseNumberedResponse(rawContent, uncachedIndices.length);

    // 4. Store new translations in cache and merge results
    const newEntries = {};
    for (let seqIdx = 0; seqIdx < uncachedIndices.length; seqIdx++) {
      const origIdx = uncachedIndices[seqIdx];
      translations[origIdx] = apiTranslations[seqIdx];
      if (apiTranslations[seqIdx] != null) {
        newEntries[cacheKey(lang, texts[origIdx])] = {
          translation: apiTranslations[seqIdx],
          ts: Date.now(),
        };
      }
    }
    if (Object.keys(newEntries).length > 0) {
      await setCached(newEntries);
    }
  }

  return { batchId, translations };
}

// ─── System Prompt ───
function buildSystemPrompt(targetLang) {
  if (targetLang === 'Russian') {
    return `You are a Korean to Russian translator. You will receive numbered Korean text segments.

Rules:
1. Translate each segment from Korean to natural Russian.
2. Preserve the numbering format: [0], [1], [2], etc.
3. Return ONLY the translations with their numbers, one per line.
4. Do not add explanations, notes, or commentary.
5. If a segment contains no Korean text or is just punctuation/numbers, return it unchanged.
6. Use correct Russian grammar: proper cases (падежи), gender agreement, verb conjugation, and natural word order.
7. Prefer natural conversational Russian over literal word-by-word translation.
8. When Korean text contains English words, keep widely known English terms (API, iPhone, YouTube) as-is, but translate descriptive English to Russian.

Example input:
[0] 안녕하세요
[1] 오늘 날씨가 좋습니다
[2] 로그인
[3] 장바구니에 담기
[4] 이 기능은 현재 사용할 수 없습니다
[5] 자세히 보기

Example output:
[0] Здравствуйте
[1] Сегодня хорошая погода
[2] Войти
[3] Добавить в корзину
[4] Эта функция сейчас недоступна
[5] Подробнее`;
  }

  return `You are a Korean to ${targetLang} translator. You will receive numbered Korean text segments.

Rules:
1. Translate each segment from Korean to ${targetLang}.
2. Preserve the numbering format: [0], [1], [2], etc.
3. Return ONLY the translations with their numbers, one per line.
4. Do not add explanations, notes, or commentary.
5. If a segment contains no Korean text or is just punctuation/numbers, return it unchanged.
6. Keep translations natural and accurate.

Example input:
[0] 안녕하세요
[1] 오늘 날씨가 좋습니다

Example output:
[0] Hello
[1] The weather is nice today`;
}

// ─── Response Parser ───
function parseNumberedResponse(rawContent, expectedCount) {
  const translations = new Array(expectedCount).fill(null);
  const lines = rawContent.split('\n').filter(l => l.trim());

  for (const line of lines) {
    const match = line.match(/^\[(\d+)\]\s*(.+)$/);
    if (match) {
      const index = parseInt(match[1], 10);
      if (index >= 0 && index < expectedCount) {
        translations[index] = match[2].trim();
      }
    }
  }

  return translations;
}

// ─── Throttle ───
async function throttle() {
  const now = Date.now();
  const elapsed = now - lastRequestTime;
  if (elapsed < MIN_REQUEST_INTERVAL_MS) {
    await new Promise(r => setTimeout(r, MIN_REQUEST_INTERVAL_MS - elapsed));
  }
  lastRequestTime = Date.now();
}

// ─── Settings Helper ───
function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(DEFAULTS, resolve);
  });
}
