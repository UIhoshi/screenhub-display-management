# ScreenHub Display Management — Design System (`DESIGN.md`)

## 1. Surface Mode & Aesthetic Direction
- **Admin Console**: `Operate` Surface Mode — **Light Precision Control Room**
  - High-clarity, calm industrial workbench optimized for bright office/showroom monitors and long operational sessions.
- **Client Player**: `Operate / Kiosk` Surface Mode — **Dark Industrial Standby & Frosted Ops Overlay**
  - Zero-distraction full-bleed playback stage; high-contrast dark graphite standby/pairing screen readable from across a room.

## 2. Color Tokens (WCAG AA >= 4.5:1)
### Admin Console (Light Precision Control Room)
| Token | Hex / Value | Usage |
| :--- | :--- | :--- |
| `--bg-canvas` | `#EAEFF2` | Main workspace cool stone background |
| `--bg-well` | `#E1E8EC` | Recessed filter/well surfaces |
| `--bg-sidebar` | `#12171D` | Matte ink-charcoal left navigation rail |
| `--bg-sidebar-active` | `#1E2630` | Active nav item elevation |
| `--bg-surface` | `#FFFFFF` | Primary elevated cards & drawers |
| `--bg-surface-glass` | `rgba(255, 255, 255, 0.88)` | Frosted drawers & command palette (`backdrop-filter: blur(20px)`) |
| `--border-hairline` | `rgba(18, 23, 29, 0.09)` | Crisp 1px structural borders |
| `--text-primary` | `#141C24` | Primary headings & body text (>13:1 on white) |
| `--text-muted` | `#546472` | Secondary labels & metadata (>=5.2:1 on white) |
| `--accent-primary` | `#C86635` | Terracotta primary CTA & active focus |
| `--accent-hover` | `#B35526` | Primary CTA hover |
| `--status-online` | `#1C8256` | Connected / healthy telemetry |
| `--status-pending` | `#B77614` | Pending approval / warning (>75% usage) |
| `--status-danger` | `#C23B33` | Error state / critical (>90%) / destructive actions |
| `--status-offline` | `#6E7D8B` | Disconnected / neutral offline state |

### Client Player (Dark Industrial Standby)
| Token | Hex / Value | Usage |
| :--- | :--- | :--- |
| `--kiosk-bg` | `#0B0F14` | Deep graphite standby canvas |
| `--kiosk-glass` | `rgba(16, 22, 29, 0.78)` | Hot-corner On-Site Ops Drawer (`backdrop-filter: blur(20px)`) |
| `--kiosk-line` | `rgba(255, 255, 255, 0.10)` | Subtle edge hairlines |
| `--kiosk-text` | `#F4F7FA` | High-contrast pairing code & headings |
| `--kiosk-muted` | `rgba(244, 247, 250, 0.68)` | Secondary diagnostics & labels |

## 3. Typography & Hierarchy (100% Offline-Safe)
- **UI Sans**: `"Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei", "Hiragino Sans", sans-serif`
- **Monospace**: `"Cascadia Mono", "JetBrains Mono", Consolas, monospace` (used for `machineId`, IPs, ports, 6-digit pairing codes)
- **Numeric Discipline**: `font-variant-numeric: tabular-nums` on all CPU/RAM/Disk percentages, transfer speeds, ETAs, and playlist durations.

## 4. Layout & Signature Components
1. **Admin Shell**: `248px` fixed dark sidebar + fluid main workspace; top command bar with search input, `Ctrl+K` trigger pill, status filter pills (`All | Online | Offline | Pending | Error`), Card/Table Auto-FLIP toggle, and live Transfer Radar summary pill.
2. **Device Fleet Cards / Table**:
   - Card mode: `repeat(auto-fill, minmax(330px, 1fr))` grid; 16:9 live screenshot preview, pulsing online dot / offline gray badge / crimson error highlight, 3 slim `4px` telemetry bars, live Transfer Focus strip (file, MB/s, ETA), **2 primary pill buttons** (`Configure`, `Capture`, or `Approve`) + `...` overflow menu + confirmation modal for destructive actions (`Quit`, `Unbind`).
   - Table mode: High-density 20+ screen operational table with inline status, telemetry, and quick actions.
3. **Dual-Column Playlist Composer Drawer**:
   - Left column: searchable asset/folder browser with thumbnails and `+` quick add.
   - Right column: draggable playlist timeline with thumbnail, image duration stepper, folder play-mode selector (`sequence`/`random`), total duration summary, and morphing `Push to N Devices` CTA.
4. **Client Standby & Ops Overlay**:
   - Centered pairing centerpiece: `READY TO PAIR` pill, oversized monospaced 6-digit pairing code, `hostname • IP` chip, and 5-step horizontal diagnostic pipeline (`LAN -> Discovery -> Approval -> WebSocket -> Playlist`).
   - Bottom-right frosted-glass On-Site Ops Overlay triggered via top-right hot corner or standby mode.

## 5. Living UI Motion Spec
- **Compositor-only**: Animate `transform` and `opacity` only (zero `transition: all`).
- **Auto-FLIP**: Smooth layout transitions when toggling Card/Table view, filtering devices, or reordering playlist items.
- **0ms Instant Power-User Actions**: `Ctrl+K` command palette opens/closes instantaneously (`0ms`).
- **Tactile Feedback**: `button:active { transform: scale(0.97); }`; WS-driven telemetry & download bars use `transition: width 400ms cubic-bezier(0.16, 1, 0.3, 1)`.
- **Reduced Motion**: `@media (prefers-reduced-motion: reduce)` disables all non-essential transitions and pulsing animations.
