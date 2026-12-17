# TwoSides — Universal Device Compatibility

## Requirement
Works properly on Android phones/tablets, iPhones/iPads, Windows/macOS/Linux laptops & desktops, and any modern browser. Tested on the **actual deployed application** (in-app browser + programmatic viewport probes), not desktop-only assumptions.

## What was implemented

### Responsive layout
- Single fluid layout (`max-w-4xl` centered); breakpoints at `sm` (640px) for padding/type.
- Chat screen is **full-viewport** (`100dvh` with `vh` fallback, `.chat-viewport`): header/composer pinned, message list flexes (`min-h-0` + momentum scroll `scroll-touch`). Portrait ↔ landscape resizes cleanly; no `70vh` fixed heights that broke with mobile chrome/keyboards.
- Header buttons **wrap** on narrow screens instead of overflowing.
- Legal pages + landing flow verified at 320/375/414/768/1024/1440px: **zero horizontal overflow** (`scrollWidth == clientWidth` at every width).

### Touch & keyboard
- All interactive targets **≥44px** (measured: Report/Block/Next/End/Send all 44px tall).
- Chat input is **16px** font → no iOS Safari focus auto-zoom; `enterKeyHint="send"`, `autoComplete="off"`, `autoCorrect` on.
- Modals become **bottom sheets** on small screens (`items-end` + `rounded-t-2xl`, scrollable, safe-area padded); centered dialogs on ≥sm.
- Radio/checkbox rows are full-width 44–48px tap rows with 20px controls.

### Safe areas & viewport
- `viewportFit: "cover"` + `env(safe-area-inset-*)` padding on body/header/footer/composer/modals.
- `themeColor` set; `100dvh` throughout (dynamic mobile chrome safe).

### Performance (incl. low-end Android)
- First Load JS ≈ **149 kB** (Next.js build output); no heavyweight animation libs on the hot path (Framer Motion removed from chat/matchmaking; CSS-only where needed).
- `prefers-reduced-motion` media query disables animations/transitions globally.
- Message list is plain mapped DOM (no virtualization overhead needed at chat scale); scroll is `behavior:"smooth"` only on append.

### Realtime across networks/devices
- Raw WebSocket (`ws`) — works in Chrome/Edge/Firefox/Safari/Android Chrome/iOS Safari latest stable.
- **Fresh socket per reconnect attempt** with exponential backoff + jitter (1s→30s); `online` event + `visibilitychange` trigger immediate recovery (Wi-Fi↔cellular switch, lock-screen wake, tab restore).
- **Never restores messages:** transcript lives only in volatile React state; reconnect re-enters matchmaking; SEEN acks for messages delivered while hidden are flushed on wake (status scalars only, no bodies).
- `ConnectionBanner` communicates offline/away states honestly (no fake "delivered").

## Test evidence (actual app, in-app browser)

| Check | Result |
|-------|--------|
| Landing → gender → terms → matchmaking (real clicks) | ✅ flow completes; queue position shown |
| Matched with scripted partner; received message | ✅ rendered with timestamp |
| Sent message from browser; partner received it | ✅ partner log: `msg "Hello from the browser test!"` |
| Delivered/Seen ticks in browser UI | ✅ `✓✓` visible (screenshot) |
| Overflow at 320–1440px | ✅ none at any width |
| Touch targets | ✅ all ≥44px (measured) |
| Input font size (iOS zoom guard) | ✅ 16px (measured) |
| Partner disconnect → auto requeue, history cleared | ✅ observed live |
| Vitest + smoke regression | ✅ 28/28 tests; smoke PASSED |

## Honest scope note

Verification used the deployed local stack (Next.js production build + Fastify/WS server) driven through a real Chromium-based browser surface plus programmatic viewport probes. Physical-device passes (real iPhone/Android hardware, Safari/Firefox binaries) were **not** executed in this environment; the CSS/JS follows the standard cross-browser patterns (dvh, safe-area env(), 16px inputs, native WebSocket) that those engines implement. **Do not treat this as physical-device certification** — recommend a device-lab pass (BrowserStack/LambdaTest or owned hardware) before public marketing claims of per-device support.

## Files

- `apps/web/src/app/globals.css` — dvh, safe areas, momentum scroll, reduced motion
- `apps/web/src/app/layout.tsx` — viewport metadata (`viewportFit: cover`, themeColor)
- `apps/web/src/app/page.tsx` — full-viewport shell, chat takes remaining height
- `apps/web/src/components/ChatInterface.tsx` — wrapping header, 44px targets, bottom-sheet modals, keyboard-safe composer
- `apps/web/src/components/ConnectionBanner.tsx` — offline/away UX
- `apps/web/src/lib/socket-client.ts` — fresh-socket reconnect + online/visibility recovery
