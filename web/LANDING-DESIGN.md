# Landing page design engineering

The landing page uses scoped monochrome tokens in `src/styles/landing.css`. Fumadocs keeps its own neutral theme. The hero shader loads when its panel is visible and animates on mouse hover. The static gradient covers reduced motion and browsers without WebGL2. The ink video uses a poster and a local silent file. The hero and footer use a silent, 4.5-second excerpt from [Mixkit’s rocky coast footage](https://mixkit.co/free-stock-video/overhead-view-of-a-rocky-coast-and-waves-crashing-51502/) under the Mixkit Stock Video Free License. All three decorative videos loop while visible and pause offscreen or when the tab is hidden. Reduced motion shows the posters. The workflow adds a screenshot of the real TUI and a scroll-linked delegation diagram. The original trail and bird silhouettes borrow motion ideas from the two Designeer references. Product marks use local SVGs with brand colors or tinted badges from [Lobe Icons](https://github.com/lobehub/lobe-icons) and [Simple Icons](https://simpleicons.org/).

| Standard | Status | Evidence |
| --- | --- | --- |
| Semantic OKLCH colors and AA contrast | Partial | The landing has one monochrome appearance. Neutral foreground pairs on the page, terminal and request panel meet the text contrast threshold. |
| Dark surface elevation | Done | The command panel is lighter than the terminal surface. |
| Hairlines and highlights | Partial | CSS uses 1px rules with a lighter top edge on the terminal. Device-pixel hairlines are unverified. |
| Concentric radii | Partial | Panel and control tokens are shared. Nested corners are not derived from padding. |
| Tabular numerals | N/a | The page has no changing numeric data. The decorative videos have no time display. |
| Visible focus | Done | Links and FAQ disclosures use visible focus outlines. |
| Optical alignment | Partial | Terminal mark and arrow spacing were checked in desktop and mobile screenshots. |
| 44px touch targets | Partial | Primary links have a 44px minimum height. |
| Optimistic state and rollback | N/a | The terminal preview has local-only state and no save request. |
| Stable loading layout | Done | The media panels reserve their space and have static fallbacks. |
| Hover intent | Done | Hover styles are limited to hover-capable pointers and shader playback is limited to mouse hover. |
| Action-specific labels | Done | Quickstart links name their destination. |
| Shared spring | N/a | The page uses a shared CSS timing token for small control transitions and does not use spring animations. |
| Zoom transitions | N/a | No thumbnail opens into a detail view. |
| Velocity-aware drag | N/a | No custom drag interaction. |
| Velocity-aware sheet dismissal | N/a | No sheets. |
| Staggered entrances | Done | Feature cards have a one-time entrance as they enter view, with 0, 25, and 60 ms offsets. |
| Progressive blur | N/a | The footer fades from video into the page surface. It does not use blur. |
| Haptic feedback | N/a | The screenshot is static. |
| Reduced motion | Done | Chromium verified that the shader canvas stays absent and the decorative footage stays paused with reduced motion enabled. |
