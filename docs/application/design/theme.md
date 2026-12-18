<!--
  This file documents the application's design theme.
  Modify freely as the design evolves.
-->

# Industrial Design System Technical Specification

## Overview

This design system combines modern, sleek aesthetics with utilitarian industrial principles and subtle brutalist influences. The system prioritizes information density, functional clarity, and restrained use of color while maintaining visual interest through typography and structure.

## Design Philosophy

### Core Principles

1. **Utilitarian First** - Every element serves a functional purpose
2. **Information Dense** - Maximize data visibility without sacrificing readability
3. **Color as Signal** - Color indicates status and meaning, never decoration
4. **Brutalist Structure** - Bold typography and geometric elements create hierarchy
5. **Modern Refinement** - Contemporary aesthetics with professional polish

### Visual Language

- Bold, geometric typography with wide tracking
- Sharp, unrounded corners and edges
- Thick borders (2px) for strong visual separation
- Monospaced fonts for technical data
- Uppercase text for labels and headers
- Square indicators and blocks over circles

## Color System

### Philosophy

Color is used sparingly and purposefully. Large visual elements (backgrounds, bars, cards) remain neutral. Color appears only on small elements like indicators, status text, and metrics.

### Semantic Color Usage

**Success/Healthy State**

- Green (emerald-400 / green-400 / green-700)
- Token: `chatroom-status-success`
- Indicates: operational status, positive metrics, healthy systems

**Warning/Attention**

- Amber/Yellow (amber-400 / yellow-400 / amber-700)
- Token: `chatroom-status-warning`
- Indicates: degraded performance, high resource usage, non-critical issues
- Also indicates: a user message that started a new session. Same glyph (`RotateCcw`) and hue
  family as the composer's New Session toggle. It is not an alert.

**Error/Critical**

- Red (red-400 / rose-400 / red-700)
- Token: `chatroom-status-error`
- Indicates: failures, critical alerts, system errors

**Informational**

- Blue (blue-400 / cyan-400 / blue-700)
- Token: `chatroom-status-info`
- Indicates: neutral status, informational messages

**Slow/Latency**

- Orange (orange-400 / orange-700)
- Token: `chatroom-status-slow`
- Indicates: a duration much longer than its peers (e.g. a timeline handoff that took far longer than others in view)

**Purple (pending review, merged)**

- Purple (violet-400 / purple-600)
- Token: `chatroom-status-purple`
- Indicates: pending-review backlog items and merged pull requests

**Coordination (delegation loop)**

- Cyan (`cyan-800` light / `cyan-300` dark)
- Indicates: a team's entry-point role name — the role that receives the user's work and delegates it onward
- Token: `chatroom-status-coordination`
- Applies to every team's entry-point role: `coordinator` (trio), `planner` (duo) and `solo` (solo). Every other agent role keeps the informational blue
- Does not apply to the sidebar agent row, which keeps `chatroom-text-primary` for every role

### Color Application Rules

**DO:**

- Apply color to small text labels (10-12px)
- Use the `chatroom-status-*` tokens for status colors
- Use color on status indicators (dots, badges)
- Color numeric metrics when indicating state
- Apply color to small icons

**DO NOT:**

- Color large backgrounds or surfaces
- Use colored borders on cards/panels
- Apply color to progress bars (keep neutral)
- Color large text blocks
- Use Tailwind palette utilities (`text-red-500`, `bg-amber-400`, `border-violet-500`) for status
  colors; they bypass the theme switch and need manual `dark:` pairs

## Typography

### Font Hierarchy

**Primary Font Stack**

- System sans-serif (default Tailwind stack)
- Clean, modern, highly legible

**Monospace Font**

- Used for: IDs, metrics, timestamps, technical data
- Enables proper alignment with `tabular-nums` class

### Type Scale

```
Headers (Section):     text-sm (0.875rem; 14px at 100%) - font-bold uppercase tracking-wider (`chatroomSectionHeaderClassName`)
Headers (Main):        text-2xl (24px) - font-bold uppercase tracking-tight
Body Text:            text-xs (12px) - font-medium/font-bold
Labels:               text-label (0.625rem; 10px at 100%) - font-bold uppercase tracking-wider (`chatroomLabelClassName`)
Micro Text:           text-[9px] (9px) - font-mono only
Metrics (Large):      text-lg (18px) - font-bold tracking-tight tabular-nums
```

No breakpoint overrides `--text-*`. The header and the label are `rem`, so they follow Display Size. At every preset the header stays 1.4 times the label. At 100% they read 14px and 10px.

### Typography Rules

- All section headers: UPPERCASE, bold, `tracking-wider`, `text-sm`. Use `chatroomSectionHeaderClassName`.
- A section header is larger than every label in its section. Never put `text-label` on a section-header bar.
- All labels, tags, and sub-heading labels use one recipe: `chatroomLabelClassName` in `industrialDialogStyles.ts`.
- Labels are eyebrow text. They are smaller than body copy. Weight, case, tracking, and colour carry the hierarchy.
- Use `text-[9px]` only with `font-mono` for technical micro text. Never use it for a label, tag, or heading.
- Numeric data: Always use `tabular-nums` for alignment
- Process/item names: UPPERCASE with wide tracking for industrial feel
- Use font-bold liberally for hierarchy

## Theme Variants

### Dark Steel (Primary Recommendation)

A sophisticated dark theme that balances professionalism with industrial character.

**Colors:**

```css
Background:        #09090b (zinc-950)
Surface:           rgba(24, 24, 27, 0.5) (zinc-900/50) + backdrop-blur
Text Primary:      #fafafa (zinc-100)
Text Muted:        #9a9aa3 (5.34:1 minimum against bg-hover)
Accent:            #fafafa (zinc-100) on #09090b (zinc-950)
Accent Subtle:     #27272a (zinc-800) on #fafafa (zinc-100)

Status Colors:
Success:           #34d399 (emerald-400)
Warning:           #fbbf24 (amber-400)
Error:             #f87171 (red-400)
Info:              #60a5fa (blue-400)
Slow:              #fb923c (orange-400)
```

**Use Cases:**

- Primary dashboard interface
- Data-heavy applications
- 24/7 monitoring systems
- Professional tools requiring extended viewing

**Characteristics:**

- Excellent for low-light environments
- High contrast for readability
- Reduces eye strain during extended use
- Premium, modern aesthetic

### Neutral Glass (Secondary Recommendation)

A light theme with subtle glassmorphism effects, ideal for daytime use.

**Colors:**

```css
Background:        #f5f5f5 (neutral-100)
Surface:           rgba(255, 255, 255, 0.6) (white/60) + backdrop-blur
Text Primary:      #171717 (neutral-900)
Text Muted:        #666666 (4.56:1 minimum against bg-hover)
Accent:            #171717 (neutral-900) on #fafafa (neutral-50)
Accent Subtle:     #f5f5f5 (neutral-100) on #171717 (neutral-900)

Status Colors:
Success:           #15803d (green-700)
Warning:           #b45309 (amber-700)
Error:             #b91c1c (red-700)
Info:              #1d4ed8 (blue-700)
Slow:              #c2410c (orange-700)
```

**Use Cases:**

- Daytime office environments
- Client-facing dashboards
- Presentations and demos
- Well-lit workspaces

**Characteristics:**

- Clean, professional appearance
- Excellent readability in bright environments
- Softer, less intense than pure white
- Subtle depth through glassmorphism

## Layout & Spacing

### Grid System

**Primary Grid:**

- 12-column grid for main layout
- 8-column grid for metric cards
- 4-column breakpoint for dense data display

**Spacing Scale:**

```
Gap between cards:     0.75rem (gap-3)
Card padding:          1rem (p-4)
Section margin:        0.75rem (mb-3)
Tight spacing:         0.5rem (gap-2)
```

### Component Spacing

**Metrics Cards:**

- Padding: 0.75rem (p-3)
- Grid gap: 0.5rem (gap-2)
- Internal spacing: 0.375rem (gap-1.5)

**Data Tables/Lists:**

- Row padding: 0.5rem vertical (py-2)
- Column gap: 0.75-1rem (gap-3/gap-4)
- Row divider: 1px bottom (`border-b border-chatroom-border`); the 2px section rule sits above the list, never on its rows

## Components

### Status Indicators

**Format:** Small dots or squares with color

```html
<!-- Dot indicator -->
<div class="w-1.5 h-1.5 bg-chatroom-status-success"></div>

<!-- Square indicator -->
<div class="w-1.5 h-1.5 bg-chatroom-status-warning"></div>
```

### Metric Cards

**Structure:**

- Icon + change percentage (top)
- Label in uppercase (middle)
- Large value + unit (bottom)

**Typography:**

- Label: `chatroomLabelClassName` (text-label, 10px) uppercase tracking-wider font-bold
- Value: text-lg font-bold tabular-nums
- Unit: text-label font-bold
- Change: text-label font-mono font-bold (colored)

### Progress Bars

**Style:**

- Height: 1.5px (h-1.5)
- No rounded corners
- Background: theme.accentSubtle
- Fill: theme.accent
- No color coding (remain neutral)

### Data Tables

**Row Structure:**

- 2px bottom border for data tables (the section tier); compact list rows use the 1px row divider
- Hover state with subtle background
- Negative margin expansion on hover

**Column Layout:**

- Fixed-width numeric columns (w-10, w-12)
- Flexible name column (flex-1)
- Right-aligned numbers with tabular-nums

### Alert/Status Lists

**Format:**

- Small colored label (INFO/WARN/ERROR)
- Message text
- Timestamp in muted text
- 1px bottom row divider (`border-b border-chatroom-border`)

### Feedback & Notifications

Enforced by the `local/no-toast` ESLint rule (`eslint-rules/no-toast.mjs`): toast components and toast libraries fail `pnpm lint`.

**No transient notifications:**

- Do not use toasts, snackbars, or popup notifications
- Do not add a notification library for them

**Where feedback goes (next to the action that caused it):**

- **Field validation:** message beside the field; set `aria-invalid` on the input and link the message with `aria-describedby`
- **Action failure:** `role="alert"` text beside the control that triggered the action
- **Page or card failure:** the `Alert` component (`apps/webapp/src/components/ui/alert.tsx`)

**Persistence:**

- Failures stay visible until the user acts on them
- Successes already visible in the UI (e.g. a new row in a list) need no message

**Only allowed transient:**

- Copy confirmation: for about 2 seconds, swap the control's icon to `Check` and its label to "Copied", then revert

**Colors:** theme-aware tokens only; no hard-coded colors (see Color System above).

## Borders & Dividers

### Border Weight

- Section dividers: 2px (`border-b-2`) — section headers, list top rules, action bars, collapsed-section triggers
- Row dividers: 1px (`border-b border-chatroom-border`) — compact list rows (chatroom sidebar)
- Surface borders: 1px (`border`)
- Reduced opacity: 10% (`border-opacity-10`)

### Usage

- Section headers: thick bottom border
- Table rows: 2px bottom border for data tables; compact list rows use the 1px row tier
- Cards: thin border with low opacity
- Action bar: thick top border

## Loading States

Placeholders are the loaded content's structural twin, not a grey box.

- **Row skeletons mirror the row.** Copy the loaded row's box model exactly (`min-h-12`, `px-3 py-2`, the same `border-b`) and the same columns. The columns are status dot, name bar, meta bar, status bar, and chevron slot. One block per row is a defect — it reads as a slab.
- **Fill:** `bg-chatroom-text-muted/30` on `bg-chatroom-bg-primary`. Never `bg-muted` on the chatroom panel: it is `#f5f5f5` on `#f5f5f5` in light mode and a flat `#262626` slab in dark mode. Surface tokens (`bg-tertiary`, `bg-hover`) are too weak on the panel to be legible. These are peak values. `animate-pulse` drives opacity to 0.5 at the trough, where the same fill reads ≈1.21:1 in both themes. That is enough to hold the row shape, not text-level contrast.
- **Variation:** give consecutive rows different bar widths so the placeholder reads as rows, not a table. Never render a count, a status colour, a chip or an action in a placeholder.
- **Dividers:** the placeholder uses the same tier as the rows it stands in for. Use 1px `border-b border-chatroom-border` on active rows and none on retired rows (whose loaded rows carry none either). Keep the section's 2px or 1px rule above it.
- **Motion:** one `animate-pulse` per block with a per-row `[animation-delay:…]` cascade (150ms steps, as in `WorkingIndicator`), plus `motion-reduce:animate-none`. Never animate a whole row as one element.
- **Indeterminate loader:** `ChatroomLoader` in `apps/webapp/src/components/ui/chatroom-loader.tsx` is the only one. `PageLoader` wraps it for the route and auth gates; `PanelLoader` wraps it for lazy panels. Pair every `animate-spin` icon with `motion-reduce:animate-none`.
- **Region:** the `role="status"` + `aria-label="Loading <thing>"` + `aria-busy="true"` wrapper is a plain element (`<div>`); the visual list inside it is `aria-hidden="true"` and no descendant is focusable. Never put `role="status"` on a `<ul>` — that role is not permitted there and it orphans the `listitem` children. Reference implementation: `ChatroomSidebarSkeleton.tsx`.

## Interactive States

### Hover States

**Buttons:**

- Primary: opacity-90
- Secondary: opacity-80
- Transition: transition-opacity

**Table Rows:**

- Background: theme.accentSubtle
- Padding expansion: px-2, -mx-2
- Transition: transition-all duration-100

### Active States

**Selected Theme:**

- Uses theme.accent colors
- Font: font-bold uppercase

**Default State:**

- Uses theme.accentSubtle colors
- Font: font-bold uppercase

## Accessibility

### Contrast Requirements

- All text meets WCAG AA standards
- Status colors tested against backgrounds
- Muted text maintains 4.5:1 ratio minimum against `bg-primary`, `bg-tertiary`, and `bg-hover` in both themes (`apps/webapp/src/app/globals.tokens.test.ts`)
- The light export token map mirrors the light `:root` chatroom tokens, guarded by the same test

### Typography Accessibility

- WCAG 2.2 sets no minimum font size. Do not add a pixel floor.
- Sizes are `rem`, so they follow Display Size: the label is 0.625rem and body copy is 0.75rem.
- At 100% the label reads 10px and body copy reads 12px. At 67% they read 6.7px and 8.04px.
- Readability comes from bold weight, uppercase tracking, and contrast, not from a 10px floor.
- WCAG 1.4.4 is met by uncapped browser zoom and the Display Size presets (67-125%).
- Tabular numbers for scanability.
- High contrast between text weights.

### Focus Indicators

- Do **not** rely on the shadcn default global `outline-ring` on all elements. It produces large blue outlines on modals and panels when Radix focus traps activate.
- Every control uses `chatroomFocusOutlineClassName` in `industrialDialogStyles.ts`: a 2px `chatroom-status-info` outline at 2px offset. It reads at least 5.32:1 light and 5.86:1 dark across `bg-primary`, `bg-tertiary`, and `bg-hover`. Do not add `focus-visible:ring-*` utilities.
- Chatroom modals, editors, and industrial inputs use `outline-none`; use border or background changes for interactive state instead (see `chatroomIndustrialInputClassName`).

## Implementation Guidelines

### Token family

`--chatroom-*` in `apps/webapp/src/app/globals.css` is the only color token family in the app.

- Every route uses these tokens: `/app`, `/app/chatroom`, `/app/machines`, `/app/profile`, `/app/admin`, `/app/admin/invites`, `/app/admin/users`, `/app/system-admin`, `/app/system-admin/google-auth`, `/login`, `/login/code`, `/signup/invite`, `/recover`, and `/cli-auth`.
- The root layout shell carries `bg-chatroom-bg-primary` and `text-chatroom-text-primary`. `/app`, `/app/chatroom`, and `/app/machines` also carry `.chatroom-root`. Do not add `.chatroom-root` to the shell; it sets the font stack.
- `/` (the landing page) is the only exception. It keeps its own dark palette until a separate landing-page design pass.
- The shadcn neutral tokens (`--background`, `--foreground`, `--card`, `--popover`, `--primary`, `--secondary`, `--muted`, `--accent`, `--destructive`, `--border`, `--input`, `--ring`, `--chart-*`, `--sidebar-*`) are removed. Do not use their utilities (`bg-background`, `text-muted-foreground`, `border-border`) in app source.

### UI primitives (webapp)

Every primitive in `apps/webapp/src/components/ui/` reads the `--chatroom-*` tokens.

| Surface                      | Module path                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------ |
| Theme tokens (CSS variables) | `apps/webapp/src/app/globals.css` (`--chatroom-*`)                             |
| Shared class constants       | `apps/webapp/src/modules/chatroom/components/shared/industrialDialogStyles.ts` |
| Command palette dialogs      | `apps/webapp/src/modules/chatroom/components/shared/commandDialogStyles.ts`    |
| Dropdown / context menus     | `apps/webapp/src/components/ui/dropdown-menu.tsx`, `context-menu.tsx`          |
| Select dropdowns             | `apps/webapp/src/components/ui/select.tsx`                                     |
| Popover panels               | `apps/webapp/src/components/ui/popover.tsx`                                    |
| Modals (create, edit)        | `apps/webapp/src/components/ui/dialog.tsx`                                     |
| Confirmations (delete)       | `apps/webapp/src/components/ui/alert-dialog.tsx`                               |

- Portaled menus (dropdown, select, popover, context menu) MUST use opaque `bg-chatroom-bg-primary` — never `bg-chatroom-bg-surface` or backdrop blur on portaled content.

### Corners

- `--radius`, `--radius-sm`, `--radius-md`, `--radius-lg`, and `--radius-xl` are `0px` in `apps/webapp/src/app/globals.css`.
- `rounded-none` is the only radius utility. Do not write `rounded`, `rounded-sm`, `rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-full`, or `rounded-[Npx]`.
- A square indicator replaces a circular one on every route.

### Source guards

`apps/webapp/src/app/design-system-utilities.test.ts` scans the production source and fails on:

- a Tailwind palette utility such as `text-red-500` or `bg-zinc-900`
- a `*-chatroom-*` utility with no `--color-*` entry in `@theme inline`
- a literal `text-[10px] font-bold uppercase tracking-wider` copy outside `chatroomLabelClassName`
- `text-[8px]`
- a shadcn neutral color utility such as `bg-muted` or `text-muted-foreground`
- a radius utility other than `rounded-none`
- an `animate-spin` utility without `motion-reduce:animate-none`

The scan skips four accepted exceptions: `src/app/page.tsx`, `/test`, `/dev` and `/developer`.
`apps/webapp/src/app/globals.tokens.test.ts` holds the token contracts for `globals.css` and the markdown export map.

### Tailwind Classes

**Common Patterns:**

```css
/* Headers */
.section-header {
  @apply text-xs font-bold uppercase tracking-wider;
}

/* Labels */
.label {
  @apply text-label font-bold uppercase tracking-wider text-chatroom-text-muted;
}

/* Metrics */
.metric-value {
  @apply text-lg font-bold tracking-tight tabular-nums;
}

/* Status Text */
.status-success {
  @apply text-chatroom-status-success text-label font-bold font-mono;
}
.status-warning {
  @apply text-chatroom-status-warning text-label font-bold font-mono;
}
```

### Component Examples

**Metric Card:**

```jsx
<div className="bg-surface p-3 border border-subtle">
  <div className="flex items-center justify-between mb-1.5">
    <Icon className="w-3.5 h-3.5 text-chatroom-text-muted" strokeWidth={2} />
    <span className="text-[10px] font-mono font-bold text-success">+12.3%</span>
  </div>
  <div className="text-[10px] text-chatroom-text-muted uppercase tracking-wider font-bold mb-0.5">
    Throughput
  </div>
  <div className="flex items-baseline gap-0.5">
    <span className="text-lg font-bold tracking-tight tabular-nums">12.4K</span>
    <span className="text-[10px] text-chatroom-text-muted font-bold">/s</span>
  </div>
</div>
```

**Status Indicator:**

```jsx
<div className="flex items-center gap-2">
  <div className="w-1.5 h-1.5 bg-chatroom-status-success"></div>
  <span className="text-xs font-bold uppercase tracking-wide">Database</span>
  <span className="text-chatroom-status-success text-label font-bold font-mono">OPERATIONAL</span>
</div>
```

## Design Tokens

### Spacing Tokens

```js
const spacing = {
  cardPadding: '1rem', // p-4
  tightPadding: '0.75rem', // p-3
  gridGap: '0.75rem', // gap-3
  rowGap: '0.5rem', // gap-2
  iconSize: '0.875rem', // w-3.5 h-3.5
  indicatorSize: '0.375rem', // w-1.5 h-1.5
};
```

### Typography Tokens

```js
const typography = {
  header: {
    fontSize: '0.875rem', // text-sm
    fontWeight: '700', // font-bold
    textTransform: 'uppercase',
    letterSpacing: '0.05em', // tracking-wider
  },
  label: {
    fontSize: '10px',
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
  },
  metric: {
    fontSize: '1.125rem', // text-lg
    fontWeight: '700',
    fontVariantNumeric: 'tabular-nums',
  },
};
```

## Best Practices

### Do's

1. Use uppercase for all labels and headers
2. Apply tabular-nums to all numeric data
3. Keep colors on small elements only
4. Use 2px borders for strong separation
5. Maintain high information density
6. Use font-bold for hierarchy
7. Apply wide tracking to uppercase text

### Don'ts

1. Do not color large backgrounds
2. Do not use rounded corners on bars/indicators
3. Do not mix font weights randomly
4. Do not use color for decoration
5. Do not add unnecessary spacing
6. Do not use circles (use squares)
7. Do not go below the divider tier: 2px for sections, 1px for compact list rows
8. Do not use toasts, snackbars, or popups for feedback (see Feedback & Notifications)

## Overlay stacking

Z-index layers for portaled UI. SSOT: `apps/webapp/src/modules/chatroom/components/shared/overlayLayers.ts`.

| Layer         | Constant          | Value   | Use                                            |
| ------------- | ----------------- | ------- | ---------------------------------------------- |
| Layout chrome | `Z_LAYOUT_CHROME` | z-30    | Mobile nav scrims                              |
| Panel         | `Z_PANEL`         | z-40    | Side panels, light backdrops                   |
| Base modal    | `Z_MODAL`         | z-50    | FixedModal, page-level Dialogs, portaled menus |
| Floating      | `Z_FLOATING`      | z-[100] | Nested modals/dialogs above parent modal       |
| Confirmation  | `Z_CONFIRMATION`  | z-[110] | Alert/confirm dialogs above floating menus     |

**Auto-elevate:** Components inside a parent modal's `OverlayPortalContainerProvider` context auto-elevate:

- `DialogContent` → `Z_FLOATING` (z-[100])
- `AlertDialogContent` → `Z_CONFIRMATION` (z-[110])
- `FixedModal` overlay + content → `Z_FLOATING` (z-[100])
- `Drawer` overlay + content → `Z_FLOATING` (z-[100])

Portaled menus stay at `Z_MODAL` (z-50); inside modals they elevate via the portal host at z-[60].

**Rule:** Any portaled interactive UI that opens _inside_ a modal must use `Z_FLOATING`. Base modals use `Z_MODAL` (z-50); nested/floating dialogs stack above via z-[100].

### Global shadcn UI (`components/ui/*`)

Non-chatroom pages keep inline `z-50` on `components/ui/dialog`, `dropdown-menu`, `popover`, etc. These mirror `Z_MODAL` semantically but intentionally do **not** import `overlayLayers.ts` to avoid coupling generic UI primitives to the chatroom module. Chatroom-scoped overlays must use `overlayLayers` constants.

`releaseBodyPointerLock` (body pointer-events/overflow safety net on dialog close) is wired on both the chatroom `Dialog` root and the global `components/ui/dialog` root.

### Dialog layout contracts

`components/ui/dialog.tsx` has two consumer layout patterns for chatroom dialogs:

| Pattern        | DialogContent className                                | Body scroll                     | When to use                                     |
| -------------- | ------------------------------------------------------ | ------------------------------- | ----------------------------------------------- |
| Grid (default) | Industrial default only, or `sm:max-w-*` sizing tokens | None — content fits             | Short forms, confirmations, pickers             |
| Flex scroll    | `flex flex-col min-h-0 max-h-[...]`                    | `<DialogScrollBody>` wraps body | Long lists, settings panels, mobile full-height |

**Rules:**

- `DialogContent` must stay `overflow-visible` (enforced internally) for portaled popovers
- Never pass `overflow-*` on DialogContent — stripped silently; use DialogScrollBody
- Consumer utilities win over industrial defaults because tailwind-merge keeps the last conflicting class. `flex flex-col` replaces `grid gap-4`; use it only with DialogScrollBody.
- `sm:max-w-*` replaces `sm:max-w-lg`. A bare `max-w-*` replaces the mobile inset `max-w-[calc(100%-2rem)]` and applies below `sm:` only. Pass both only when you want that behavior.
- For sidebar layouts use `FixedModal` (row flex at root), not Dialog

**Canonical scroll example:** `ScheduledPromptsDialog.tsx`

## Responsive Behavior

### Breakpoints

- Mobile: Single column, stacked metrics
- Tablet: 2-column metrics, adjusted sidebar
- Desktop: Full 8-column metric grid, 12-column layout

### Adaptive Density

- Mobile: Slightly reduced density, essential data only
- Desktop: Full density with all metrics visible
- Always maintain readability at minimum size

## Future Considerations

### Potential Additions

- Dark mode toggle animation
- Additional theme variants (slate-carbon, monochrome-pro)
- Extended color palette for data visualization
- Animation guidelines for state changes
- Extended component library

### Scalability

This system is designed to scale across:

- Multiple dashboard types
- Various data densities
- Different application contexts
- Team collaboration tools
- Monitoring and analytics platforms
