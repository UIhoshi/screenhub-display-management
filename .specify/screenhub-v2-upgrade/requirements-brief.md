# Requirements Brief: ScreenHub v2 Security, Architecture & UI Upgrade

## Status
- Task classification: substantial_refactor
- User approval: approved
- Mockup decision: requested

## Goal and users
- **Primary users**:
  1. **LAN Signage Operators** managing distributed Windows display screens via the Electron/Express **Admin Console** (`server/src/admin-ui/`).
  2. **On-Site Technicians** pairing, configuring fixed-IP/auto-discovery connections, and troubleshooting kiosks via the **Client Player** (`client/src/renderer/`).
- **Goal**: Resolve P0 security/stability bugs, modularize monolithic `server.js` and `client/src/main.js` into maintainable services with automated tests, and redesign both UIs under the **Light Precision Control Room** (Admin Console) and **Dark Industrial Standby** (Client Player) direction with Living UI motion.

## Core flow
1. **Admin Console**: Operator opens console (seamless loopback auto-auth on localhost; token login modal on remote LAN IP) -> filters/searches fleet devices or switches Card/Table view -> approves pending pairing codes -> monitors live CPU/RAM/Disk/Transfer Radar via WebSocket `DEVICE_PATCH` (no 1s full-DOM flash) -> opens dual-column Playlist Composer drawer to drag-order assets/folders and push -> executes grouped device actions (`Ctrl+K` instant palette or overflow menu with confirmation modal for destructive actions).
2. **Client Player**: Displays full-screen dual-stage cross-fading media playback -> when unpaired or offline, displays a high-contrast dark industrial standby/pairing screen with 6-digit code and 5-step diagnostic pipeline -> hot corner reveals frosted-glass On-Site Ops Overlay for fixed-IP testing, media library path, and support-pack export.

## Scope and non-goals
- **In scope**:
  - Phase 1: P0 security hardening (strict CORS, non-loopback token protection, `HttpOnly; SameSite=Strict` session cookie, constant-time WS auth, client playlist fingerprint/approval gate, Electron `sandbox: true`, sandboxed HTML `<iframe>`), `package.json` scripts.
  - Phase 2: Modular extraction of `server/src/backend/services/` (`asset-catalog.js`, `diagnostics.js`, `smb-pusher.js`) and `client/src/services/` (`config-store.js`, `system-monitor.js`, `diagnostics.js`, `process-guard.js`), plus `node --test` suites.
  - Phase 3 (Wave 2, post-mockup approval): Modularize and rebuild Admin Console UI and Client Player UI per `DESIGN.md`.
- **Non-goals**:
  - Cloud SaaS migration or internet-dependent CDNs.
  - Heavy frontend bundler/framework rewrite (React/Vite); keep zero-build vanilla HTML/CSS/ES modules for offline LAN reliability and existing NSIS packaging (`windows/`).

## Content, brand, and assets
- **Brand**: ScreenHub Display Management (v1.0.x offline-first LAN).
- **Languages**: Tri-lingual i18n (`zh-CN`, `en`, `ja`).
- **Assets**: 100% offline-safe inline SVGs and system font stacks; zero external font/icon CDN calls.

## Integrations, data, and permissions
- Express HTTP (`3000`) + WebSocket (`3001`) + UDP (`8888`) + optional SMB staging (`\\<ip>\screen`).
- Loopback auto-authentication + remote LAN login (`POST /api/auth/login` -> `HttpOnly; SameSite=Strict` cookie `ad_admin_session`).
- Electron `BrowserWindow`: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; HTML media `<iframe>` sandboxed.

## Responsive, accessibility, and performance constraints
- WCAG AA contrast (`>= 4.5:1` for body text), `>= 44x44px` touch/click targets, `prefers-reduced-motion` fallbacks.
- Zero `innerHTML` XSS vectors (safe DOM rendering / escaping) and zero 1s full-DOM `#deviceList` rebuilds.
- Instant `0ms` response for `Ctrl+K` command palette; GPU-composited (`transform`/`opacity`) Living UI transitions; zero horizontal overflow at `1280x800` desktop and `390x844` mobile inspection.

## Acceptance criteria
1. Validated requirements brief + `DESIGN.md` + user-approved `.specify/mockups/admin-console-v2.png` and `.specify/mockups/client-player-v2.png`.
2. `npm run check` and `npm test` pass with 0 failures in both `server/` and `client/`.
3. Post-Wave-2 real-browser Playwright + accessibility (`@axe-core/playwright`) Design QA passes with 0 `P0`/`P1` defects.

## Existing-layout change brief
- Current screenshot path: N/A (code-level UI audit documented prior to Wave 2 UI implementation; baseline inspected directly in `server/src/admin-ui/index.html` and `client/src/renderer/index.html`).
- User dissatisfaction and requested changes: Fix 1s full-DOM polling flicker, CPU/path concatenation bug, offline green badge bug, hardcoded `/api/assets?dir=item`, flat 10-button card clutter without confirmation, and `<select>`-based playlist editor; upgrade to Light Precision Control Room Admin Console (card/table Auto-FLIP, `Ctrl+K`, dual-column playlist composer, transfer radar, immersive media library) and Dark Industrial Standby Client Player.

## Decision log
- Decision: Visual direction — Option (A) Light Precision Control Room for Admin Console + Dark Industrial Standby for Client Player.
  - Status: user-confirmed
  - Rationale: Best legibility and comfort in bright office/showroom operations while preserving high-contrast kiosk standby clarity.
- Decision: Combined execution — Phase 1 + Phase 2 backend/client-main hardening & modularization + Phase 3 Gate 2 UI redesign.
  - Status: user-confirmed
  - Rationale: Eliminates P0 security/stability bugs and monolith debt before rebuilding the UI.
- Decision: Gate 2 Mockup-Before-Code.
  - Status: user-confirmed
  - Rationale: Generate `.specify/mockups/admin-console-v2.png` and `.specify/mockups/client-player-v2.png` for user approval before rewriting production UI files.
