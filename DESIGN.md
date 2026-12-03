# DESIGN.md — "Jakarta" design language

A portable design system for **dense tool UIs**: dashboards, admin panels, editors,
data or map tools, and productivity apps. It was originally taken from
*transum-app*, but nothing in the core depends on that project.

- **§1–8** cover the platform-neutral design rules: tokens, typography, layout,
  components, motion, and accessibility.
- **§9** covers Web (Tailwind v4 + shadcn). **§10** covers Android (Jetpack
  Compose + Material 3).
- **Appendices** are optional add-ons. **A**: projects with a map. **B**: the
  vertical rail (timeline/stepper) pattern.

> **Fit:** the defaults are compact (10–16 px text, tight rows). For content-heavy
> or marketing sites, keep the colors and fonts but switch to the
> **Comfortable density** in §4.1.

---

## 1. Principles

1. **Workspace first, chrome second.** The main workspace (canvas, table,
   editor, media, map) gets the space. Controls live in one deep-navy **panel**
   beside it or on top of it.
2. **One dark surface, built with translucency.** The panel is always navy, even
   in light mode. Hierarchy inside it comes from **white at fixed opacities**,
   not from extra colors.
3. **Color means data.** The only saturated colors come from the content, such
   as a category, tag, status, project, or user color. The UI itself has no
   accent besides navy and the selected blue.
4. **Dense but readable.** Small type, tight rows, condensed labels for codes.
   This is a tool, not a brochure.
5. **Dark mode darkens; it does not invert.** The navy panel keeps its hue and
   gets darker so it fades back at night.

---

## 2. Color

### 2.1 Panel tokens

| Token            | Light                          | Dark                           | Use                                    |
| ---------------- | ------------------------------ | ------------------------------ | -------------------------------------- |
| `panel`          | `#0C1B2A` (hsl 210 56% 11%)    | `#070F18` (hsl 210 56% 6%)     | Sidebar, bottom sheet, cards, popovers |
| `panel-selected` | `#00629F` (hsl 203 100% 31%)   | `#004B7A` (hsl 203 100% 24%)   | Selected list row / current item       |
| `on-panel`       | `#FFFFFF`                      | `#FFFFFF`                      | All text and icons on the panel        |

> In transum-app these tokens are called `jakarta` / `jakarta-selected`. Pick
> whichever name you like, but use the same name everywhere in a project.

### 2.2 Opacity ladder on the panel (white over navy)

Use **only these steps**. Do not add new grays.

| Alpha  | Role                                                           |
| ------ | -------------------------------------------------------------- |
| 100%   | Primary text, active indicator, emphasized items              |
| 85%    | Secondary list text                                           |
| 60%    | Meta text, idle icon buttons (close, back), breadcrumbs       |
| 50%    | Subtitles, placeholders, hints                                |
| 40–45% | Section labels (UPPERCASE), dotted connectors, spinner track  |
| 35%    | Footnotes, disclaimers                                        |
| 30%    | Drag handle, inactive indicator dot                           |
| 20%    | Input borders, skeleton shapes                                |
| 15%    | **Active / pressed** fill (chips, toggles), skeleton bars     |
| 10%    | **Hover** fill, dividers, input fill, card ring               |
| 5%     | Subtle hover on collapsible headers                           |

### 2.3 Neutral app base (shadcn "neutral")

Used outside the panel: page background, forms, menus, dialogs, plain pages.

| Token                  | Light     | Dark      |
| ---------------------- | --------- | --------- |
| background             | `#FFFFFF` | `#0A0A0A` |
| foreground             | `#0A0A0A` | `#FAFAFA` |
| primary                | `#171717` | `#FAFAFA` |
| primary-foreground     | `#FAFAFA` | `#171717` |
| secondary/muted/accent | `#F5F5F5` | `#262626` |
| muted-foreground       | `#737373` | `#A3A3A3` |
| border / input         | `#E5E5E5` | `#262626` |
| ring                   | `#0A0A0A` | `#D4D4D4` |
| destructive            | `#EF4444` | `#7F1D1D` |

### 2.4 Feedback (on the panel)

| State     | Recipe                                                                 |
| --------- | ---------------------------------------------------------------------- |
| Error box | bg `red-900 @ 40%` (`#7F1D1D66`), text `red-200` (`#FECACA`), radius 4, padding 12 (8 in compact cards) |
| Loading   | 12 px ring spinner: 2 px border white/40, top edge solid white         |
| Skeleton  | 40 px circle white/20 + 12 px bar white/15, pulsing                    |

### 2.5 Data colors

- Content brings its own color, for example a category, label, project, status,
  or user color.
- **Text on a data color** is picked by luminance:
  `L = 0.2126 R + 0.7152 G + 0.0722 B` (each channel 0–1).
  If `L > 0.5`, use **black** text; otherwise use **white**.
- If the color is missing or invalid, treat L as 0 and use white text.
- Use data colors for **content markers only** (badges, lines, dots, chart
  series). Never use them for UI chrome.

---

## 3. Typography

| Family             | Weights          | Use                                                   |
| ------------------ | ---------------- | ----------------------------------------------------- |
| **PT Sans**        | 400, 700, italic | Everything: body, titles, list items                  |
| **PT Sans Narrow** | 400, 700         | Short codes, IDs, and abbreviations inside badges or pills |

Self-host the fonts. Do not use a runtime Google Fonts `@import`.

### Type scale (compact, default)

| Name        | Size / line-height | Weight  | Notes                                         |
| ----------- | ------------------ | ------- | --------------------------------------------- |
| App title   | 20 / 28            | 700     | Panel header (desktop only)                   |
| Panel title | 18 / 1.25          | 700     | Detail view heading                           |
| Body        | 16 / 24            | 400     | List item primary line                        |
| Small       | 14 / 20            | 400–700 | Card title, error text, code in a 40 px badge |
| Caption     | 12 / 16            | 400     | Subtitles, compact rows                       |
| Micro       | 11                 | 400     | Meta text in cards, chips, segmented toggles  |
| Overline    | 10–12, UPPERCASE, tracking 0.025em | 700 | Section labels, white/40          |

---

## 4. Spacing, size, shape

- **Base unit 4 px.** Common steps: 4, 6, 8, 12, 16.
- Panel padding **16**; padding inside floating cards **12**.
- List row: padding 8 vertical × 16 horizontal, gap 8. Rows run **edge to
  edge** (negative margins cancel the panel padding) so hover fills the full
  width.
- Row leading element: **40 × 40** circle.

| Radius token | Value | Use                                             |
| ------------ | ----- | ----------------------------------------------- |
| `sm`         | 4     | Small buttons, chips, error boxes, rows in cards |
| `md`         | 6     | Inputs, buttons                                 |
| `lg`         | 8     | Floating cards, popovers                        |
| `2xl`        | 16    | Top corners of the mobile bottom sheet          |
| `full`       | ∞     | Badges, avatars, dots, drag handle              |

Elevation: only floating elements get it. Use `shadow-xl` plus a **1 px
white/10 ring**, and add backdrop blur when the card is 95% opaque. Docked
panels have no shadow.

Icons: **Lucide**, outline. 16 px in menus; **13 px** in compact cards at
opacity 60%. Chevrons rotate 90° to show expand state.

### 4.1 Comfortable density (for content-heavy or consumer UIs)

Keep every color and font. Change only these:

| Setting           | Compact (default) | Comfortable |
| ----------------- | ----------------- | ----------- |
| Smallest text     | 10–11             | 12          |
| Caption / Body    | 12 / 16           | 14 / 16–18  |
| Row padding (V×H) | 8 × 16            | 12 × 16     |
| Card padding      | 12                | 16–20       |
| Panel width       | 320–384           | 360–420     |

---

## 5. Layout: workspace + panel

### Wide screens (≥ 768 px)
```
┌────────────┬──────────────────────────────────┐
│   Panel    │                                  │
│  (navy)    │           Workspace              │
│  384 px    │   ┌──────────┐                   │
│ (320 @1024)│   │ floating │                   │
│            │   │  card    │             (◐)   │ ← theme toggle, top-right pill
│            │   └──────────┘                   │
└────────────┴──────────────────────────────────┘
```
- The panel holds navigation, search, lists, and filters. The workspace holds
  the main content.
- Floating cards hold details about the current selection and sit over the
  workspace, inset by 12.

### Narrow screens (< 768 px): bottom sheet
```
┌──────────────────────┐
│      Workspace       │
│                      │
├──────────────────────┤ ← rounded-t 16, drag handle 40×4 white/30
│   Panel as sheet     │   height 42% (peek) ↔ 70% (expanded)
│   search + list      │   300 ms ease-out height transition
└──────────────────────┘
```
- Use the **dynamic viewport height** (`100dvh`), not `100vh`.
- Selecting an item collapses the sheet so the workspace has room.
- Wide-screen-only chrome (app title, mode switchers) is hidden on narrow
  screens.

### Projects without a workspace
For ordinary page-based apps (settings, forms, CRUD), use the neutral base
(§2.3) for pages. Keep the navy **panel** as the navigation sidebar and for
floating cards and popovers, so the identity carries over.

---

## 6. Components

### Search input (on the panel)
Height 40, radius 6, fill white/10, border white/20, text white, placeholder
white/50, focus ring white/40 offset onto navy. A clear button sits inside on
the right: padding 6, icon white/50; on hover, white/10 fill and white icon.

### List row
`[40 px leading badge/avatar/icon] [title (16) / subtitle (12, white/50)]`
- Idle: transparent. Hover: white/10. **Selected: `panel-selected`**; hover
  adds 10% brightness.
- A loading row shows the 12 px spinner on the right.

### Color badge
A short code or initials on a data color (§2.5).

| Size   | Shape                   | Text                              |
| ------ | ----------------------- | --------------------------------- |
| 40 px  | circle                  | 14 px Narrow Bold                 |
| 28 px  | circle                  | 12 px Narrow Bold                 |
| inline | radius 4, padding 2 × 6 | 10 px Narrow Bold, line-height 1 |

Use it for categories, tags, projects, avatars with initials, status codes, and
similar.

### Section header (overline)
UPPERCASE, 10–12 px, bold, tracking-wide, white/40, padding 16 horizontal, 4
bottom.

### Collapsible header (in cards)
`[13 px icon @60%] [OVERLINE label + 12 px current value] [chevron @60%]`,
padding 8 × 12, hover white/5.

### Option row (radio-like)
`[6 px dot] [title 12 / sub 11 white/50]`. Active: dot white, row white/15.
Idle: dot white/30, hover white/10.

### Segmented chips (2-column grid)
Grid gap 4. Each chip is radius 4, padding 4 × 8, 11 px. Active: white/15 fill
and white text. Idle: white/50 text, hover white/10.

### Floating card
Width 288 (384 when it has two columns), radius 8, `panel @ 95%`, backdrop
blur, shadow-xl, ring white/10. Header: badge + title + close button. Dividers
are 1 px white/10 lines inset 12 from each side. The body scrolls inside the
card; the header stays fixed.

### Popover / tooltip card
Width 224, radius 8, panel surface, shadow-xl, ring white/10. Header: 13 px
icon @60%, 14 px bold title, 11 px white/50 subtitle. An optional footer action
spans the full width, is separated by a top border white/10, and uses 11 px
bold text.

### Theme toggle
A ghost icon button in a `panel @ 70%` round pill, floating top-right over the
workspace. Options: Light / Dark / **System (default)**.

### Standard controls (buttons, menus, selects, checkboxes)
Use shadcn/ui defaults on the neutral base. When they sit **on the panel**,
restyle them like the search input: fill white/10, border white/20, white text,
chevron icons at 70%.

---

## 7. Motion

| What                | Duration / easing                     |
| ------------------- | ------------------------------------- |
| Color/hover changes | 150 ms, colors only                   |
| Sheet height        | 300 ms ease-out (narrow screens only) |
| Chevron rotate      | 150 ms                                |
| Accordion           | 200 ms ease-out                       |
| Theme switch        | **No transition** (avoids a flash)    |

---

## 8. Content and accessibility

- Write `aria-label`s and other accessible labels in the same language as the
  UI, and set `lang` on the root.
- Toggles use `aria-pressed`, sheet handles use `aria-expanded`, and skeletons
  use `aria-busy`.
- Hover is only an enhancement. Preview-on-hover runs for mouse pointers only;
  touch goes straight to the select action.
- Readable text must be white/50 or brighter. Use white/35–45 only for
  overlines and footnotes.
- Never show meaning through a data color alone. Pair it with a label or code.

---

## 9. Web implementation (Tailwind v4 + shadcn)

Stack: Tailwind CSS v4, shadcn/ui (`style: default`, `baseColor: neutral`),
Radix, `lucide-react`, `next-themes` (`attribute="class"`), `tw-animate-css`.

```css
/* globals.css: the parts that matter */
@import 'tailwindcss';
@import 'tw-animate-css';
@custom-variant dark (&:is(.dark *));

@theme {
  --color-panel: hsl(var(--panel));
  --color-panel-selected: hsl(var(--panel-selected));
  --radius-lg: var(--radius);
  --radius-md: calc(var(--radius) - 2px);
  --radius-sm: calc(var(--radius) - 4px);
  --font-pt-sans: var(--font-pt-sans-src), sans-serif;
  --font-pt-sans-narrow: var(--font-pt-sans-narrow-src), sans-serif;
  /* + the standard shadcn --color-* mappings */
}

@layer base {
  :root {
    --radius: 0.5rem;
    --panel: 210 55.56% 10.59%;           /* #0C1B2A */
    --panel-selected: 203.02 100% 31.18%; /* #00629F */
    /* + shadcn neutral light vars */
  }
  .dark {
    --panel: 210 55.56% 6%;
    --panel-selected: 203.02 100% 24%;
    /* + shadcn neutral dark vars */
  }
}
```

Fonts (Next.js; other frameworks can use `@fontsource/pt-sans` and
`@fontsource/pt-sans-narrow`):
```ts
const ptSans = PT_Sans({ subsets: ["latin"], weight: ["400","700"], style: ["normal","italic"], variable: "--font-pt-sans-src", display: "swap" });
const ptSansNarrow = PT_Sans_Narrow({ subsets: ["latin"], weight: ["400","700"], variable: "--font-pt-sans-narrow-src", display: "swap" });
// <html className={`${ptSans.variable} ${ptSansNarrow.variable}`}> <body className="font-pt-sans">
```

Data-color text helper:
```ts
export const onDataColor = (hex?: string | null) => {
  const c = (hex ?? "").replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(c)) return "white";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? "black" : "white";
};
```

Class recipes:
```
Panel        bg-panel text-white
Sheet        rounded-t-2xl h-[42%] / h-[70%] transition-[height] duration-300 ease-out md:h-full md:w-96 lg:w-80 md:rounded-none
Row          flex items-center gap-2 p-2 px-4 text-left transition-colors hover:bg-white/10
Row selected bg-panel-selected hover:brightness-110
Overline     px-4 pb-1 text-xs font-bold uppercase tracking-wide text-white/40
Input        border-white/20 bg-white/10 text-white placeholder:text-white/50 focus-visible:ring-white/40 focus-visible:ring-offset-panel
Badge 40     flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold font-pt-sans-narrow
Badge inline rounded px-1.5 py-0.5 text-[10px] leading-none font-bold font-pt-sans-narrow
Card         rounded-lg bg-panel/95 text-white shadow-xl ring-1 ring-white/10 backdrop-blur-sm
Error        rounded bg-red-900/40 p-3 text-sm text-red-200
Spinner      h-3 w-3 rounded-full border-2 border-white/40 border-t-white animate-spin
Icon button  rounded p-1 text-white/60 transition-colors hover:bg-white/10 hover:text-white
Chip         rounded px-2 py-1 text-[11px] transition-colors  (active: bg-white/15 text-white | idle: text-white/50 hover:bg-white/10)
```

Gotchas:
- Tailwind v4 removed `bg-opacity-*`. Write `bg-white/10` instead.
- Keep each dynamic class string **on one line** so the Tailwind scanner finds it.
- The v4 default border color is `currentColor`. Keep the shadcn base-layer
  border override.

---

## 10. Android implementation (Jetpack Compose + Material 3)

Same tokens, applied the native Android way. **Do not copy web behavior
directly.**

### Unit mapping
- 1 px in this doc = **1 dp** (sizes/spacing) or **1 sp** (text).
- Tailwind step `n` = `n × 4 dp`.
- **Minimum touch target 48 dp.** Keep the visual size but pad small icon
  buttons to 48 dp (Material `IconButton` already does this).

### Tokens
```kotlin
// ui/theme/Color.kt
val Panel             = Color(0xFF0C1B2A)
val PanelDark         = Color(0xFF070F18)
val PanelSelected     = Color(0xFF00629F)
val PanelSelectedDark = Color(0xFF004B7A)
val ErrorOnPanelBg    = Color(0x667F1D1D) // red-900 @ 40%
val ErrorOnPanelText  = Color(0xFFFECACA) // red-200

object OnPanel {               // the opacity ladder (§2.2)
    val primary  = Color.White
    val strong   = Color.White.copy(alpha = .85f)
    val meta     = Color.White.copy(alpha = .60f)
    val subtle   = Color.White.copy(alpha = .50f)
    val overline = Color.White.copy(alpha = .40f)
    val handle   = Color.White.copy(alpha = .30f)
    val border   = Color.White.copy(alpha = .20f)
    val active   = Color.White.copy(alpha = .15f)  // pressed/selected fill
    val divider  = Color.White.copy(alpha = .10f)
}

@Immutable data class PanelColors(val surface: Color, val selected: Color)
val LocalPanel = staticCompositionLocalOf { PanelColors(Panel, PanelSelected) }
// Provide PanelDark / PanelSelectedDark when isSystemInDarkTheme().

fun onDataColor(c: Color) =
    if (0.2126f * c.red + 0.7152f * c.green + 0.0722f * c.blue > 0.5f) Color.Black else Color.White
```

Material 3 scheme: start from a **neutral** `lightColorScheme` /
`darkColorScheme` (values from §2.3). **Turn off dynamic color** (Material You);
otherwise it replaces the navy identity.

```kotlin
// ui/theme/Type.kt (fonts in res/font, or downloadable Google Fonts)
val PtSans = FontFamily(Font(R.font.pt_sans_regular), Font(R.font.pt_sans_bold, FontWeight.Bold), Font(R.font.pt_sans_italic, style = FontStyle.Italic))
val PtSansNarrow = FontFamily(Font(R.font.pt_sans_narrow_regular), Font(R.font.pt_sans_narrow_bold, FontWeight.Bold))

val AppTypography = Typography(
    titleLarge  = TextStyle(fontFamily = PtSans, fontWeight = FontWeight.Bold, fontSize = 20.sp, lineHeight = 28.sp),
    titleMedium = TextStyle(fontFamily = PtSans, fontWeight = FontWeight.Bold, fontSize = 18.sp, lineHeight = 22.sp),
    bodyLarge   = TextStyle(fontFamily = PtSans, fontSize = 16.sp, lineHeight = 24.sp),
    bodyMedium  = TextStyle(fontFamily = PtSans, fontSize = 14.sp, lineHeight = 20.sp),
    bodySmall   = TextStyle(fontFamily = PtSans, fontSize = 12.sp, lineHeight = 16.sp),
    labelSmall  = TextStyle(fontFamily = PtSans, fontWeight = FontWeight.Bold, fontSize = 11.sp, letterSpacing = 0.4.sp), // overline: .uppercase()
)
val BadgeText = TextStyle(fontFamily = PtSansNarrow, fontWeight = FontWeight.Bold, fontSize = 14.sp)

val AppShapes = Shapes(
    extraSmall = RoundedCornerShape(4.dp), small = RoundedCornerShape(6.dp),
    medium = RoundedCornerShape(8.dp), extraLarge = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp),
)
```

### Web → Android component mapping
| Web pattern                  | Android                                                          |
| ---------------------------- | ---------------------------------------------------------------- |
| Narrow-screen bottom sheet   | `BottomSheetScaffold`, `sheetPeekHeight ≈ 0.42 × screen`, `containerColor = LocalPanel.current.surface`, top corners 16 dp, drag handle 40×4 dp white/30 |
| Wide-screen side panel       | `WindowWidthSizeClass.Medium+` (tablets/foldables): a permanent side pane 320–384 dp wide |
| `hover:bg-white/10`          | Ripple tinted white; pressed/selected = white/15                 |
| Selected row                 | `background(PanelSelected)`                                      |
| Floating card + backdrop blur| `Surface(color = Panel.copy(.95f), shape = medium, shadowElevation = 8.dp, border = BorderStroke(1.dp, OnPanel.divider))`. `Modifier.blur` only on API 31+, so skip blur below that |
| Theme toggle                 | Follow the system by default; offer an in-app override in Settings |
| `100dvh`                     | `enableEdgeToEdge()` + `WindowInsets` padding on the sheet       |
| Spinner / skeleton           | `CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 2.dp, color = White, trackColor = White.copy(.4f))`; pulse via `rememberInfiniteTransition` |
| Lucide icons                 | Lucide Compose port, or Material Symbols *Outlined* as the closest match |

### Android-specific rules
- System bar icons: light over the navy panel and dark workspaces, dark over
  light workspaces.
- Back gesture: first collapse the expanded sheet, then clear the selection,
  then navigate back or exit.
- Honor font scaling. 10–11 sp labels must wrap rather than truncate important
  data at 200% scale.

---

## Appendix A: Map projects (optional)

Use this when the workspace is a map (MapLibre / Mapbox / Google Maps).

| Element               | Value                                                          |
| --------------------- | -------------------------------------------------------------- |
| Basemap               | OpenFreeMap **Positron** (light) / **Dark** (dark)             |
| Basemap labels        | Muted: `#9AA3B0` light / `#8A94A6` dark, 1 px halo `rgba(255,255,255,.85)` / `rgba(12,27,42,.75)`, PT Sans Regular. Re-paint them at build time so your own data stands out |
| Background lines      | data color, opacity **0.35**, width 1 → 2.5 (zoom 9 → 13)      |
| Selected line         | data color, width **3**, opacity 1 (0.75 if several are shown) |
| Point marker          | radius 5, fill `#0C1B2A`, 2 px ring `#FFFFFF`                  |
| Point marker hover    | radius 6, inverted (white fill, navy ring)                     |
| Point marker active   | radius 7, inverted                                             |
| Your own map labels   | text `#0C1B2A`, halo `#FFFFFF` width 2                         |

- **Map popups** use the Popover card (§6). Strip the library's default white
  popup chrome (background, padding, shadow, radius) and color the popup tip
  with the panel color.
- Self-host the glyphs, built from PT Sans, so map labels match the UI font.
- **Android:** use MapLibre Native with the same style JSON and the same paint
  values.

## Appendix B: Vertical rail (timeline / stepper) (optional)

Originally a stop-by-stop route diagram. It works for any ordered sequence:
timelines, order tracking, process steps, version history, itineraries.

- A **4 px vertical rail** in the data color runs through each row, with no
  gaps between rows, so rows of any height keep the line continuous.
- Nodes are white with a border in the data color. Normal nodes are 10 px with
  a 2 px border. Start/end nodes are 14 px with a 3 px border and a bold label.
- All nodes are centered on the middle of the first text line, so wrapped
  labels still line up.
- Labels are 12 px, line-height 16, white/85 (white and bold at the ends).
  Rows are clickable: radius 4, hover white/10, focused white/15.
- **Two parallel sequences** (e.g. two directions, plan vs. actual) use a
  3-column grid `1fr | 44px | 1fr`. Items shared by both show a pill that
  bridges both rails. Unpaired items use a dotted white/40 connector.
- Direction chevrons (white, 1 px dark drop shadow) sit midway between nodes,
  positioned from the measured node positions rather than from row counts.
