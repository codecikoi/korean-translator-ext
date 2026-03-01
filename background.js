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
  const langName = settings.targetLang === 'ru' ? 'Russian' : 'English';

  const numberedTexts = texts.map((t, i) => `[${i}] ${t}`).join('\n');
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
  const translations = parseNumberedResponse(rawContent, texts.length);

  return { batchId, translations };
}

// ─── System Prompt ───
function buildSystemPrompt(targetLang) {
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
[0] ${targetLang === 'Russian' ? 'Здравствуйте' : 'Hello'}
[1] ${targetLang === 'Russian' ? 'Сегодня хорошая погода' : 'The weather is nice today'}`;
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
