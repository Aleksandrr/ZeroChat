#!/usr/bin/env python3
"""Contrast verification for the --color-warning token (plan 005, B2).

Checks WCAG 2.2 AA (4.5:1 normal text / 3:1 large text & UI icons) for:
  - text-warning on background (light + dark)
  - text-warning on bg-warning/10 tint (notice boxes)
  - text-warning on bg-warning/15 tint (badges)
  - text-warning on bg-warning/20 tint (call overlay chips)
  - destructive pairs (unchanged tokens, sanity)
  - video-surface tokens (plan 005, F): fixed bright accents on the
    always-black call screens — independent of the theme
"""

def hsl_to_rgb(h, s, l):
    s /= 100.0
    l /= 100.0
    c = (1 - abs(2 * l - 1)) * s
    x = c * (1 - abs((h / 60.0) % 2 - 1))
    m = l - c / 2
    if 0 <= h < 60:    r, g, b = c, x, 0
    elif 60 <= h < 120:  r, g, b = x, c, 0
    elif 120 <= h < 180: r, g, b = 0, c, x
    elif 180 <= h < 240: r, g, b = 0, x, c
    elif 240 <= h < 300: r, g, b = x, 0, c
    else:                r, g, b = c, 0, x
    return ((r + m) * 255, (g + m) * 255, (b + m) * 255)

def rel_lum(rgb):
    def chan(v):
        v /= 255.0
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = (chan(v) for v in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b

def contrast(fg, bg):
    l1, l2 = sorted((rel_lum(fg), rel_lum(bg)), reverse=True)
    return (l1 + 0.05) / (l2 + 0.05)

def blend(fg, alpha, bg):
    return tuple(f * alpha + b * (1 - alpha) for f, b in zip(fg, bg))

# Tokens (hsl), matching index.css
WARNING_LIGHT = hsl_to_rgb(32, 95, 32)    # amber-800-like (AA on white)
WARNING_DARK = hsl_to_rgb(43, 96, 56)     # amber-400-like
BG_LIGHT = hsl_to_rgb(0, 0, 100)
BG_DARK = hsl_to_rgb(240, 10, 3.9)
DESTRUCTIVE_LIGHT = hsl_to_rgb(0, 72, 46)  # darkened for AA small text
DESTRUCTIVE_DARK = hsl_to_rgb(0, 72, 62)   # lightened for AA small text

# Video-surface tokens (plan 005, F): fixed in both themes — call screens
# are always black. Speaking = highlight/E2EE badge text; muted = MicOff
# icon (3:1 UI minimum); warning = no-E2EE badge text.
VIDEO_BLACK = hsl_to_rgb(0, 0, 0)
VIDEO_SPEAKING = hsl_to_rgb(142, 72, 45)
VIDEO_MUTED = hsl_to_rgb(0, 84, 68)
VIDEO_WARNING = hsl_to_rgb(43, 96, 62)

checks = [
    ("light: text-warning on background", WARNING_LIGHT, BG_LIGHT),
    ("dark:  text-warning on background", WARNING_DARK, BG_DARK),
    ("light: text-warning on bg-warning/10", WARNING_LIGHT, blend(WARNING_LIGHT, 0.10, BG_LIGHT)),
    ("dark:  text-warning on bg-warning/10", WARNING_DARK, blend(WARNING_DARK, 0.10, BG_DARK)),
    ("light: text-warning on bg-warning/15", WARNING_LIGHT, blend(WARNING_LIGHT, 0.15, BG_LIGHT)),
    ("dark:  text-warning on bg-warning/15", WARNING_DARK, blend(WARNING_DARK, 0.15, BG_DARK)),
    ("light: text-warning on bg-warning/20", WARNING_LIGHT, blend(WARNING_LIGHT, 0.20, BG_LIGHT)),
    ("dark:  text-warning on bg-warning/20", WARNING_DARK, blend(WARNING_DARK, 0.20, BG_DARK)),
    ("light: destructive on background", DESTRUCTIVE_LIGHT, BG_LIGHT),
    ("dark:  destructive on background", DESTRUCTIVE_DARK, BG_DARK),
    ("light: destructive on bg-destructive/10", DESTRUCTIVE_LIGHT, blend(DESTRUCTIVE_LIGHT, 0.10, BG_LIGHT)),
    ("dark:  destructive on bg-destructive/10", DESTRUCTIVE_DARK, blend(DESTRUCTIVE_DARK, 0.10, BG_DARK)),
    # Video surface (fixed accents, always-black background)
    ("video: speaking on black", VIDEO_SPEAKING, VIDEO_BLACK),
    ("video: speaking on bg-speaking/10 (E2EE badge)", VIDEO_SPEAKING, blend(VIDEO_SPEAKING, 0.10, VIDEO_BLACK)),
    ("video: muted on black/60 (MicOff icon, 3:1)", VIDEO_MUTED, blend(VIDEO_BLACK, 0.60, VIDEO_BLACK)),
    ("video: warning on black (no-E2EE badge)", VIDEO_WARNING, VIDEO_BLACK),
]

fails = 0
for name, fg, bg in checks:
    ratio = contrast(fg, bg)
    status = "PASS" if ratio >= 4.5 else ("LARGE-ONLY" if ratio >= 3 else "FAIL")
    if ratio < 4.5:
        fails += 1
    print(f"{status:10} {ratio:5.2f}:1  {name}")

print(f"\n{'ALL AA OK' if fails == 0 else f'{fails} pairs below 4.5:1'}")
