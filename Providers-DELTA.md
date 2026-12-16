# Providers design deltas and verification

Read-only JSON sources: `C:/Users/zen/Desktop/workspace/design/router-mini/figspec/Providers-Light-1280-Expanded.json`, `Providers-Light-1280-Collapsed.json`, `Providers-Dark-1280-Expanded.json`, `Providers-Dark-1280-Collapsed.json`, `Providers-Light-390-Collapsed.json`, `Providers-Dark-390-Collapsed.json`, `Providers-ChatGPT-OAuth.json`. Live QA runs `node qa-providers.mjs` on a random available port and disposable temp data; seed has 2 ChatGPT, 3 Command Code, 2 OpenCode Go, 1 DeepSeek accounts, no OpenRouter account.

| Element | Design | Live DOM | Delta |
| --- | ---: | ---: | ---: |
| Main content 1280 | x232,w1016 | x232,w1016 | 0 |
| ChatGPT outer card, 1280 | x232,y104.3,w1016,h343 | x232,y104.3,w1016,h423 | +80h; live frame has different model/account state |
| ChatGPT account row | 53px | 53px | 0 |
| API account row | 48px | 48px | 0 |
| Command Code frame card | w1016,h397 | first seeded API card h615.1 | +218.1; live catalog/actions differ from frame state |
| Card radius | 10px | 10px | 0 |
| Card light fill/stroke | #FFF / #C4C4BE | rgb(255,255,255) / rgb(196,196,190) | 0 |
| Inner inset | 17px (982px content within 1016px card) | 17px (982px content) | 0 |
| Title/subtitle font | 15px/700; 11.5px/400 | 15px/700; 11.5px/400 | 0 |
| 390 card width | 296px | x78,w296 | 0 |

Responsive live geometry, page-content x/width and document scrollWidth: 1280x900 -> 232/1016, 1280; 1024x900 -> 232/760, 1024; 768x900 -> 232/504, 768; 390x844 -> 78/296, 390; portrait 900x1600 -> 232/636, 900. No document horizontal overflow at these viewports. At mobile the seeded page scrollHeight is 4313px. Latest QA run at 1280 also measured OAuth account row x249,y186.7,w982,h53.

Agent-browser real clicks (not JS `.click()`): Add account form toggles open/closed; custom dropdown opens and selects `work`; Remove opens dialog titled `Remove account work`; Cancel closes and preserves both accounts. API key submission, model checkbox/save, provider enable/disable, confirmed deletion, filter/custom model controls were not browser-verified. `npm test`: 48 passed, 0 failed after the last CSS change.

Backend/data gaps: account quota/balance requires provider API access; actual OAuth requires OpenAI network and callback. OAuth design note says Connect redirects to OpenAI and returns via flash (no waiting screen), while current `src/dashboard.js` still renders a waiting screen; this remains a known mismatch. Model names/counts and seeded state differ from design examples, so card height deltas are not a claim of pixel-equivalence. Responsive figures are page geometry only; Dark states were not separately measured in the browser.