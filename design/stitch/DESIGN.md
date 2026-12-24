---
name: "Quantara Financial Research Design System"
description: "A trustworthy, restrained light-mode design system for Indian equity, mutual fund, and portfolio research with deep navy typography and explicit data freshness indicators."
---

## Overview

Quantara is a modern Indian investment research platform built for clarity, verification, and calm decision-making. The visual direction pairs a light neutral canvas with deep navy typography, restrained financial green and red semantic indicators, and compact yet legible tabular data layouts. Every metric surfaces its verified source, as-of timestamp, and freshness state rather than hiding behind false real-time tickers or gamified badges.

- **Target Audience:** Indian retail and active investors researching NSE/BSE equities, SEBI-categorized mutual funds, and consolidated CAS portfolios.
- **Design Style:** **Corporate / Modern** with **Low-Contrast Outlines** — crisp 1px structural borders, tonal surface tiers, zero decorative gradients, and high-legibility tabular numbers (`tabular-nums`).

## Colors

The palette anchors on a deep institutional navy (`#00152A` / `#102A43`) for primary actions and headings, set against a cool-neutral paper canvas (`#FAF9FB`) and pure white data cards (`#FFFFFF`). Financial gains and losses use restrained, accessible forest green and crimson red, paired with amber warning tones for stale or delayed data.

- **Primary:** Deep navy for primary actions, active navigation states, and key headings.
- **Positive / Negative:** Restrained financial green (`#166534`) and red (`#B91C1C`) used strictly for verified price changes, returns, and risk deltas — never decoratively.
- **Warning (Stale / Delayed):** Amber (`#B45309`) for data freshness badges when a filing or NAV is delayed or excluded from ranking.

```yaml
colors:
  positive: "#166534"
  on-positive: "#FFFFFF"
  positive-container: "#DCFCE7"
  on-positive-container: "#14532D"
  negative: "#B91C1C"
  on-negative: "#FFFFFF"
  negative-container: "#FEE2E2"
  on-negative-container: "#7F1D1D"
  warning: "#B45309"
  on-warning: "#FFFFFF"
  warning-container: "#FEF3C7"
  on-warning-container: "#78350F"
  light:
    primary: "#00152A"
    on-primary: "#FFFFFF"
    primary-container: "#102A43"
    on-primary-container: "#D1E4FF"
    secondary: "#565F6B"
    on-secondary: "#FFFFFF"
    secondary-container: "#D8E0EF"
    on-secondary-container: "#141C26"
    tertiary: "#201100"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#3B2400"
    on-tertiary-container: "#FFDDB4"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#FAF9FB"
    on-background: "#1B1C1E"
    surface: "#FAF9FB"
    surface-dim: "#DBD9DC"
    surface-bright: "#FAF9FB"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#F4F3F5"
    surface-container: "#EFEDF0"
    surface-container-high: "#E9E8EA"
    surface-container-highest: "#E3E2E4"
    on-surface: "#1B1C1E"
    surface-variant: "#E0E2EA"
    on-surface-variant: "#43474D"
    outline: "#74777E"
    outline-variant: "#C3C6CE"
    inverse-surface: "#2F3032"
    inverse-on-surface: "#F2F0F3"
    inverse-primary: "#B0C9E8"
  dark:
    primary: "#B0C9E8"
    on-primary: "#19324B"
    primary-container: "#102A43"
    on-primary-container: "#D1E4FF"
    secondary: "#BEC7D5"
    on-secondary: "#29313C"
    secondary-container: "#3F4753"
    on-secondary-container: "#DAE3F1"
    tertiary: "#E8C08C"
    on-tertiary: "#442B04"
    tertiary-container: "#3B2400"
    on-tertiary-container: "#FFDDB4"
    error: "#FFB4AB"
    on-error: "#690005"
    error-container: "#93000A"
    on-error-container: "#FFDAD6"
    background: "#121315"
    on-background: "#E3E2E4"
    surface: "#121315"
    surface-dim: "#121315"
    surface-bright: "#38393B"
    surface-container-lowest: "#0D0E10"
    surface-container-low: "#1B1C1E"
    surface-container: "#1F2022"
    surface-container-high: "#292A2C"
    surface-container-highest: "#343537"
    on-surface: "#E3E2E4"
    surface-variant: "#43474D"
    on-surface-variant: "#C3C6CE"
    outline: "#8D9198"
    outline-variant: "#43474D"
    inverse-surface: "#E3E2E4"
    inverse-on-surface: "#2F3032"
    inverse-primary: "#49607C"
```

## Typography

Quantara uses **Poppins** for structured headings, **Lato** for clean, high-legibility body copy and compact data tables, and **Source Code Pro** for ticker symbols, ISINs, timestamps, and tabular financial figures. All numeric metrics, percentages, and currency values (`₹`) must apply `tabular-nums` so columns align vertically.

```yaml
typography:
  display-lg:
    fontFamily: "Poppins"
    fontSize: 36px
    fontWeight: 600
    lineHeight: 44px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Poppins"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 34px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Poppins"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 32px
    letterSpacing: -0.25px
  headline-md:
    fontFamily: "Poppins"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: 0px
  title-lg:
    fontFamily: "Poppins"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: 0px
  title-md:
    fontFamily: "Poppins"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  title-sm:
    fontFamily: "Poppins"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  body-lg:
    fontFamily: "Lato"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
    letterSpacing: 0px
  body-md:
    fontFamily: "Lato"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Lato"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0.1px
  label-lg:
    fontFamily: "Lato"
    fontSize: 14px
    fontWeight: 700
    lineHeight: 20px
    letterSpacing: 0.1px
  label-md:
    fontFamily: "Lato"
    fontSize: 12px
    fontWeight: 700
    lineHeight: 16px
    letterSpacing: 0.2px
  label-sm:
    fontFamily: "Lato"
    fontSize: 12px
    fontWeight: 700
    lineHeight: 14px
    letterSpacing: 0.25px
  mono-md:
    fontFamily: "Source Code Pro"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 18px
    letterSpacing: 0px
  mono-sm:
    fontFamily: "Source Code Pro"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

Quantara is designed **mobile-first** (`390px` base) with a single-column stacked flow, sticky compact header, and bottom navigation bar on mobile, expanding cleanly into a 12-column responsive grid (`max-w-7xl`) with a persistent top/side workspace switcher on tablet and desktop (`md:` / `lg:`). Tables must avoid endless horizontal scrolling on mobile by prioritizing 2–3 core columns or collapsing rows into structured summary cards.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 24px
  section: 32px
  page-margin: 16px
```

## Elevation & Depth

Quantara relies on **tonal surface layering** and **1px hairline outlines** (`outline-variant`) rather than heavy drop shadows. Primary cards sit on `light-surface-container-lowest` (`#FFFFFF`) over the `light-surface` (`#FAF9FB`) canvas with a subtle `1px` border. Interactive drawers, filter sheets, and sticky headers use `shadow-sm` only to separate overlapping layers.

## Shapes

Corners are crisp and restrained to reinforce analytical precision — avoiding pill-shaped cards or overly soft bubbles. Chips and freshness badges use subtle rounding (`4px`–`6px`), while cards and inputs use `8px`–`12px`.

```yaml
rounded:
  sm: 4px
  DEFAULT: 8px
  md: 10px
  lg: 12px
  xl: 16px
  full: 9999px
```

## Motion & Micro-interaction

Transitions are crisp and immediate, helping users switch between timeframes, filter sheets, and workspace tabs without sluggishness. No decorative loops, pulsing live dots, or celebratory confetti.

```yaml
motion:
  state-change:
    duration: 100ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone:** Calm, factual, and transparent. Never hype returns, promise alpha, or use exclamation marks.
- **Capitalisation:** Sentence case for headings, labels, and buttons (`Filter by sector`, `Import CAS statement`).
- **Data Freshness:** Every price, ratio, NAV, and portfolio total must display its verified source (e.g., `NSE`, `BSE`, `AMFI`, `SEBI Filing`) and as-of timestamp (e.g., `As of 23 Dec, 15:30 IST`). Missing or stale metrics must be labeled `Excluded — stale` or `Unavailable` and omitted from rankings.
- **Currency & Units:** Indian numbering system (`₹1,42,850`, `₹24.5 Cr`, `₹1,250.40`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Input Field** → `@components/input-field.html` — `input-field-text`, `input-field-icon`
- **Table** → `@components/table.html` — `table-standard`, `table-interactive`, `table-selectable`
- **Tabs** → `@components/tabs.html` — `tabs-horizontal`, `tabs-with-icon`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
