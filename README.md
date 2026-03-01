# Korean Translator — Chrome Extension

Chrome extension that translates Korean websites to Russian or English with dual-language display, powered by Groq AI.

## Features

- Translates Korean text on any webpage
- Dual-language display (original + translation)
- Supports Russian and English as target languages
- Uses Groq API with Llama models (8B fast / 70B quality)
- Simple popup UI for settings

## Installation

1. Clone this repository
2. Open `chrome://extensions/` in Chrome
3. Enable **Developer mode**
4. Click **Load unpacked** and select the project folder

## Setup

1. Get a free API key at [console.groq.com/keys](https://console.groq.com/keys)
2. Click the extension icon and enter your API key
3. Choose target language and model
4. Toggle translation on/off as needed

## Files

| File | Description |
|------|-------------|
| `manifest.json` | Extension manifest (MV3) |
| `background.js` | Service worker — handles Groq API calls |
| `content.js` | Content script — detects Korean text and injects translations |
| `content.css` | Styles for translated text overlay |
| `popup.html/js/css` | Settings popup UI |

## License

MIT
