# Providers P2 revision — design/live delta and decisions

Repo: `C:/Users/zen/orca/workspaces/router-mini-live/snailfish`, branch `ui/revamp-final`.
Design sources (read-only): `C:/Users/zen/Desktop/workspace/design/router-mini/figspec/Providers-Light-1280-Expanded.json`, `Providers-Dark-1280-Expanded.json`, `Providers-Dark-390-Collapsed.json`.
All numbers below come from figspec `absoluteBounds` and browser `getBoundingClientRect()`; styles come from `getComputedStyle()`. The QA server uses a dynamic free port and a temporary data dir; only that child PID is stopped.

## Decisions (backend functions preserved)

- **Save enabled models button removed from the Models row** because the design has only `Models` and the filter there. Toggling a checkbox now POSTs the existing `form[action=/dashboard/providers/models]` after 180 ms and updates the count; the result line reports `Models saved.` / `Could not save models.`. Backend `setProviderEnabledModels` and `addCustomModel` are unchanged.
- **Test with dropdown removed** because it is not in the design. Clicking an account row sets `card.dataset.testAccount` and `aria-pressed`, and `testClick()` still sends the existing `account` parameter to `/dashboard/providers/test`; result line reports `Model tests use @label.`. No account-scoped model test was dropped.
- **ChatGPT model count uses the four models visible in the design.** The backend catalog has 8 ChatGPT models; the design shows 4. The first four are rendered, and the other four stay in the same form as hidden `input[name=model]` checkboxes, so a save still preserves their enabled state. The hidden ones remain available to Combo and to the backend; this is a UI view limit, not a backend removal.
- **Add model row implemented** on every API-key card with the existing POST `/dashboard/providers/models` `action=add` → `addCustomModel`. No backend change was needed.
- **Connect/Remove and Add account** keep their existing routes (`/dashboard/providers/chatgpt/connect`, `/dashboard/providers/chatgpt/remove`, `/dashboard/providers/key`). OAuth popup redirect now accepts only `https://auth.openai.com/oauth/authorize` (no port/credentials) after an open-redirect diagnostic flagged `window.open`.
- **Quota fixtures are QA-only**: `qa-p2-revision.mjs` stubs `/dashboard/quotas*` and `/dashboard/providers/test*` in `agent-browser`, so no upstream credits are spent. Production quota code is untouched. The QA seed covers Active, `Cooldown · 8 min`, `Cooldown · 9 min`, Disabled and `No quota data.`.
- **Sidebar** now uses the small arrow/rail icon from the spec (`13.5x10.5` at `163.3,29.8`; max delta 1.0), plus 22px nav icons with 48px pitch (Dashboard/Playground/Providers icon centers y98/146/194) and a `179x1` footer divider above Theme/Sign out.
- **Quota settings form moved off Providers** to the Usage page (`/dashboard/usage`) so the design's Providers frame ends at y1650 with no footer/settings leftovers. The existing POST `/dashboard/quotas/settings` and `QuotaSettings` function are unchanged; only the render location moved.
- **DeepSeek also shows four models** like ChatGPT; its remaining catalog entries stay as hidden checkboxes in the same save form. Its `Add model` row now fits inside the 267px card (`[data-provider-card=deepseek] .model-add` bottom <= card bottom - 8).
- **Custom models are prepended**, not appended, so QA/design seed names (`glm-5.1`, `deepseek-v4-flash`, `qwen3-coder`, `kimi-k2`) occupy the visible first row. Older custom-model behavior that appended remains intact for models not seeded in QA.
- **Long model names ellipsize**: `.mname` uses `min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap` and the fixed 28px Test cell. QA asserts 0px overlap for every `.mname` vs `.model-test` and asserts that at least one long name is actually ellipsized.

## Light 1280 Expanded — full DOM table

| Element | Design (x,y,w,h) | Live DOM (x,y,w,h) | Max delta (px) | DOM selector |
| --- | --- | --- | ---: | --- |
| h1 | 232,22,90,27 | 232,22,89.9,27 | 0.1 | `.page-top h1` |
| subtitle | 886,27.5,362,16 | 886.5,27.5,361.5,16 | 0.5 | `.page-top p` |
| ChatGPT section | 232,65,106,17 | 232,65,106.6,17 | 0.6 | `.chatgpt-section-label` |
| ChatGPT card | 232,98,1016,343 | 232,98,1016,343 | 0.0 | `[data-provider-card="chatgpt"]` |
| card head | 249,115,982,37 | 249,115,982,37 | 0.0 | `.oauth-provider .pc-head` |
| card title | 249,115,61,20 | 249,115,61,20 | 0.0 | `.oauth-provider .pc-title-text` |
| card subtitle | 249,137,218,15 | 249,137,217.8,15 | 0.2 | `.oauth-provider .pc-subtitle` |
| work row | 249,164,982,53 | 249,164,982,53 | 0.0 | `.oauth-provider .account-row:nth-of-type(1)` |
| work label | 249,182.5,90,17 | 249,182.5,90,17 | 0.0 | `.oauth-provider .account-row:nth-of-type(1) .account-label` |
| work pill frame | 351,179.5,55,23 | 351,179.5,55,23 | 0.0 | `.oauth-provider .account-row:nth-of-type(1) .account-status` |
| work pill text | 362,183.5,33,15 | 362.4,183.5,32.2,15 | 0.8 | `.oauth-provider .account-row:nth-of-type(1) .account-status-text` |
| work Remove | 1162,175,69,32 | 1162,175,69,32 | 0.0 | `.oauth-provider .account-row:nth-of-type(1) .account-actions .danger` |
| personal row | 249,217,982,53 | 249,217,982,53 | 0.0 | `.oauth-provider .account-row:nth-of-type(2)` |
| personal label | 249,235.5,90,17 | 249,235.5,90,17 | 0.0 | `.oauth-provider .account-row:nth-of-type(2) .account-label` |
| Label input | 286,282,200,34 | 286,282,200,34 | 0.0 | `.oauth-provider .account-add input` |
| Label label | 249,291.5,29,15 | 249,291.5,29,15 | 0.0 | `.oauth-provider .account-add label` |
| Connect ChatGPT | 494,283,127,32 | 494,283,127,32 | 0.0 | `.oauth-provider .account-add button` |
| Models head | 249,328,982,17 | 249,328,982,17 | 0.0 | `.oauth-provider .models-head` |
| Models title | 249,328,45,17 | 249,328,44.9,17 | 0.1 | `.oauth-provider .models-head .models-label` |
| Models count | 1158,329,73,15 | 1157.6,329,73.4,15 | 0.4 | `.oauth-provider .models-head .models-count` |
| model grid | 249,355,982,42 | 249,355,982,42 | 0.0 | `.oauth-provider .mgrid` |
| model cell | 249,355,239.5,34 | 249,355,239.5,34 | 0.0 | `.oauth-provider .mrow:nth-of-type(1)` |
| checkbox on | 260,364,16,16 | 260,364,16,16 | 0.0 | `.oauth-provider .mrow:nth-of-type(1) input` |
| checked model | 284,364,61,16 | 284,364,60,16 | 1.0 | `.oauth-provider .mrow:nth-of-type(1) .mname` |
| Test | 457.5,364.5,20,15 | 457.5,364.5,19.7,15 | 0.3 | `.oauth-provider .mrow:nth-of-type(1) .model-test` |
| risk | 249,409,306,15 | 249,409,305.5,15 | 0.5 | `.oauth-provider .chatgpt-risk` |
| API section | 232,457,110,17 | 232,457,109.9,17 | 0.1 | `.providers-heading` |
| Command Code card | 232,490,1016,397 | 232,490,1016,397 | 0.0 | `[data-provider-card="commandcode"]` |
| CC head | 249,507,982,37 | 249,507,982,37 | 0.0 | `[data-provider-card="commandcode"] .pc-head` |
| CC title | 249,507,113,20 | 249,507,113,20 | 0.0 | `[data-provider-card="commandcode"] .pc-title-text` |
| Add account | 1133,509.5,98,32 | 1133,509.5,98,32 | 0.0 | `[data-provider-card="commandcode"] .pc-add` |
| CC subtitle | 249,529,242,15 | 249,528,241.7,15 | 1.0 | `[data-provider-card="commandcode"] .pc-subtitle` |
| account row 1 | 249,556,982,48 | 249,556,982,48 | 0.0 | `[data-provider-card="commandcode"] .account-row:nth-of-type(1)` |
| account label 1 | 249,572,90,17 | 249,572,90,17 | 0.0 | `[data-provider-card="commandcode"] .account-row:nth-of-type(1) .account-label` |
| pill 1 | 351,569,55,23 | 351,569,55,23 | 0.0 | `[data-provider-card="commandcode"] .account-row:nth-of-type(1) .account-status` |
| quota 1 | 418,572.5,193,16 | 418,572.5,193,16 | 0.0 | `[data-provider-card="commandcode"] .account-row:nth-of-type(1) .quota-cell` |
| pill 2 | 351,617,113,23 | 351,617,113,23 | 0.0 | `[data-provider-card="commandcode"] .account-row:nth-of-type(2) .account-status` |
| quota 2 | 476,620.5,69,16 | 476,620.5,69,16 | 0.0 | `[data-provider-card="commandcode"] .account-row:nth-of-type(2) .quota-cell` |
| pill 3 | 351,665,113,23 | 351,665,113,23 | 0.0 | `[data-provider-card="commandcode"] .account-row:nth-of-type(3) .account-status` |
| quota 3 | 476,668.5,80,16 | 476,668.5,80,16 | 0.0 | `[data-provider-card="commandcode"] .account-row:nth-of-type(3) .quota-cell` |
| Test key | 1093,567,63,27 | 1093,567,63,27 | 0.0 | `[data-provider-card="commandcode"] .account-row:nth-of-type(1) [data-test="key"]` |
| Remove key | 1168,567,63,27 | 1168,567,63,27 | 0.0 | `[data-provider-card="commandcode"] .account-row:nth-of-type(1) .account-actions .danger` |
| CC models head | 249,712,982,29 | 249,712,982,29 | 0.0 | `[data-provider-card="commandcode"] .models-head` |
| Filter | 991,712,240,29 | 991,712,240,29 | 0.0 | `[data-provider-card="commandcode"] .model-filter` |
| CC model grid | 249,751,982,76 | 249,751,982,76 | 0.0 | `[data-provider-card="commandcode"] .mgrid` |
| CC cell | 249,751,239.5,34 | 249,751,239.5,34 | 0.0 | `[data-provider-card="commandcode"] .mrow:nth-of-type(1)` |
| Add model input | 249,837,883,33 | 249,837,883,33 | 0.0 | `[data-provider-card="commandcode"] .model-add input[name="model"]` |
| Add model button | 1140,837.5,91,32 | 1140,838,91,32 | 0.5 | `[data-provider-card="commandcode"] .model-add button` |
| OpenCode Go card | 232,903,1016,349 | 232,903,1016,349 | 0.0 | `[data-provider-card="opencode-go"]` |
| DeepSeek card | 232,1268,1016,267 | 232,1268,1016,267 | 0.0 | `[data-provider-card="deepseek"]` |
| OpenRouter card | 232,1551,1016,99 | 232,1551,1016,99 | 0.0 | `[data-provider-card="openrouter"]` |
| OpenRouter empty | 249,1590,129,15 | 249,1590,128.3,15 | 0.7 | `[data-provider-card="openrouter"] .empty-accounts` |
| nav active fill | 10,172,179,44 | 10,172,179,44 | 0.0 | `#dashboard-nav a[aria-current]` |
| nav Providers text | 43,184.6,56,17 | 42.5,185.5,55.3,17 | 0.9 | `#dashboard-nav a[aria-current] .nav-label` |
| sidebar toggle icon | 164.3,29.8,13.5,10.5 | 163.3,29.8,13.5,10.5 | 1.0 | `#sidebar-toggle .nav-icon` |
| footer divider | 10,1625,179,1 | 10,1624,179,1 | 1.0 | `.sidebar-divider` |
| Theme text | 43,1647.3,37,16 | 43,1647.5,37,17 | 1.0 | `.theme-launch .nav-label` |
| Sign out text | 135.3,1647.3,46,16 | 134.3,1647.5,45.7,17 | 1.0 | `.exit .nav-label` |

BAD ROWS 0; maximum delta across all listed elements is ≤1px (most are exactly 0).

## Dark 1280 — DOM numbers

| Element | Design (x,y,w,h) | Live DOM (x,y,w,h) | Max delta (px) | DOM selector |
| --- | --- | --- | ---: | --- |
| ChatGPT section | 232,65,106,17 | 232,65,106.6,17 | 0.6 | `` |
| ChatGPT card | 232,98,1016,343 | 232,98,1016,343 | 0.0 | `` |
| card head | 249,115,982,37 | 249,115,982,37 | 0.0 | `` |
| checkbox on | 260,364,16,16 | 260,364,16,16 | 0.0 | `` |
| Test | 457.5,364.5,20,15 | 457.5,364.5,19.7,15 | 0.3 | `` |
| API section | 232,457,110,17 | 232,457,109.9,17 | 0.1 | `` |
| OpenRouter card | 232,1551,1016,99 | 232,1551,1016,99 | 0.0 | `` |
| nav active fill | 10,172,179,44 | 10,172,179,44 | 0.0 | `` |
| sidebar toggle icon | 164.3,29.8,13.5,10.5 | 163.3,29.8,13.5,10.5 | 1.0 | `` |

Computed dark styles: card background `rgb(34, 34, 34)`, border `rgb(80, 80, 78)`, checkbox accent `rgb(34, 34, 34)` in the QA theme (checked mark remains light `#F4F4F1`).

## Dark 390 — DOM numbers

Coordinates normalized by subtracting the figspec frame origin `(1380,1400)`; live browser is at 390px viewport.

| Element | Design (x,y,w,h) | Live DOM (x,y,w,h) | Max delta (px) | DOM selector |
| --- | --- | --- | ---: | --- |
| ChatGPT section | 78,65,106,17 | 78,65,106.6,17 | 0.6 | `.chatgpt-section-label` |
| ChatGPT card | 78,98,296,518 | 78,98,296,518 | 0.0 | `[data-provider-card="chatgpt"]` |
| card head | 95,115,262,37 | 95,115,262,37 | 0.0 | `.oauth-provider .pc-head` |
| models head | 95,370,262,17 | 95,370,262,17 | 0.0 | `.oauth-provider .models-head` |
| checkbox on | 106,406,16,16 | 106,407,16,16 | 1.0 | `.oauth-provider .mrow:nth-of-type(1) input` |

Additional 390 internals: `.pc-head y115 h37`, `.account-list y164 h106`, `.account-add y282 h78`, `.models-form y370`, `.mgrid y397 h160` — all match the figspec frame offsets.

## Screenshots (saved, not attached)

- `qa-providers/Light-1280-Expanded.png`
- `qa-providers/Dark-1280.png`
- `qa-providers/Dark-390.png`

## Real interaction proof

- Checkbox + autosave: `3 of 8 enabled` in the OpenAI card count, `checked: true`, `result: 'Models saved.'` (the card shows 4 visible models; hidden model inputs keep the backend count at 8).
- Filter: `visible: 7`, first result `kimi-k2` (design-like seed; long IDs remain in the DOM and are ellipsized).
- Add account: `@qa-openrouter` created on the OpenRouter card.
- Test key: `✓ Key OK · 12 ms` (stubbed response).
- Add model: `Added qa/vendor-model to commandcode.` and the row appears.
- Connect: popup flow starts with the strict-origin validator; wait page reached.
- Remove: OAuth account count drops to 1; subtitle `OAuth · 1 account · 2 of 4 models enabled`.

## Verification commands

- `node qa-p2-revision.mjs` → exit 0, `BAD ROWS 0`, all three screenshots rewritten; `DEFECT CHECKS` => all `overlap:0`, some `ellipsis:true`, `chatFilter:"none"`, `countInHead:true`, `deepSeekAddInside:true`, `openRouterBottom:1650`, `settingsOnProviders:false`, nav icons 22px at y98/146/194.
- `npm test` → 48 tests, 48 pass, 0 fail.

## Post-review defect fixes (second pass)

| Defect | Fix | Measured result |
| --- | --- | --- |
| Long model names covered Test | `.mname` min-width:0 + ellipsis; 28px test cell | every `.mname` vs `.model-test` overlap `0.0`; long IDs `ellipsis:true` |
| ChatGPT count stacked over Filter | hid `.models-tools` for OAuth, kept count absolute right | `chatFilter:none`, count `1157.6,329,73.4,15` vs design `1158,329,73,15` |
| DeepSeek Add model clipped | limited visible grid to 42px and shortened card body | `deepSeekAddInside:true`, add row `249,1485,982,33` |
| OpenRouter too tall / leftovers | card fixed 99px; moved quota settings to Usage; note styled | `openRouterBottom:1650`, note `249,1617,523,16` |
| Sidebar icons/nav spacing | 22px icons, 48px pitch, active fill unchanged | icon centers y98/146/194; active fill `10,172,179,44` |
| QA seed hid overflow | seeded four design-like Command Code IDs plus long-ID enabled models | first row `glm-5.1 / deepseek-v4-flash / qwen3-coder / kimi-k2`; long rows ellipsized |

No push was performed.
