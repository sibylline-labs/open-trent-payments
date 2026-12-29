# Design System — Open Trent Payments

Shares the Sibylline public-infrastructure design language (`open-gbr` / Sigil): warm paper ground, crisp ink typography, one lime primary CTA, forest-green focus/semantic accents, deep teal/night registers for financial control & Bacs proof bands, and strict WCAG 2.2 AA contrast across both English (`en-GB`, Severn Trent Water) and Welsh (`cy-GB`, Hafren Dyfrdwy Cyfyngedig).

## Palette Tokens

| Token | Value | Role |
|---|---|---|
| `--color-paper` | `#f5f2ee` | Default page ground |
| `--color-paper-2` | `#f0ede8` | Sunken band / table header |
| `--color-bone` | `#ede6d9` | Subtle warm container |
| `--color-sheet` | `#fdfcfb` | Elevated card / form surface |
| `--color-ink` | `#0a0a0a` | Primary typography |
| `--color-ink-2` | `rgb(10 10 10 / 0.72)` | Secondary body copy |
| `--color-lime` | `#8bc540` | Primary CTA surface (`#0a0a0a` ink) |
| `--color-forest` | `#1a6b3c` | Semantic positive / verified / focus ring |
| `--color-forest-deep` | `#124a2a` | Hover / active accent |
| `--color-teal` | `#0d2e2b` | Dark focal band (DST Seed Lab, Pragma graph, £cost receipt) |
| `--color-night` | `#0e1116` | Code / Bacs Standard 18 fixed-width wire inspector |
| `--color-coral` | `#ff7b54` | Alert / failed debit / mutant trigger |
| `--color-danger` | `#b92d1b` | Error / rejected mandate |

## Typography

* **Display / Headings:** `"Playfair Display"`, Georgia, serif (`-0.02em` to `-0.03em` tracking)
* **UI / Body:** `"DM Sans"`, system sans (`tabular-nums` for all £ amounts, sort codes, and dates)
* **Wire / Bacs / Ledger:** `"JetBrains Mono"`, monospace
