#!/usr/bin/env python3
"""Builds the site: wraps each page in _src/ with the shared header and footer.

Each source file starts with a small header, then the page body:

    title: Daybook Support
    description: One sentence for search results.
    nav: apps            (optional: which top-nav item is current)
    ---
    <body html>

Run `python3 build.py` after editing anything in _src/, then commit the output.
GitHub Pages (Jekyll) ignores folders that start with "_", so _src/ is never published.
"""
from pathlib import Path

ROOT = Path(__file__).parent
SRC = ROOT / "_src"
CONTACT_EMAIL = "ifelsewhen@gmail.com"

LAYOUT = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<meta name="description" content="{description}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ede6d6" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0e0f12" media="(prefers-color-scheme: dark)">
<link rel="icon" href="{base}assets/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="{base}assets/apple-touch-icon.png">
<link rel="preload" href="{base}assets/fonts/SpaceGrotesk-Variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="{base}assets/site.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-head">
  <div class="wrap">
    <a class="wordmark" href="{base}" aria-label="Gabriel Webb, home"><svg class="mark" viewBox="30 30 340 340" aria-hidden="true"><path class="stroke" d="M200 210 H330" fill="none" stroke-width="46" stroke-linecap="round"/><path class="stroke" d="M329.5 211.3 A130 130 0 1 1 291.9 108.1" fill="none" stroke-width="46" stroke-linecap="round"/><path class="arrow" d="M323 139 L319 73 L257 135 Z" stroke-width="10" stroke-linejoin="round"/></svg><span class="name">Gabriel Webb</span></a>
    <nav class="site-nav" aria-label="Site">
      <a href="{base}#apps">Apps</a>
      <a href="{base}#about" class="hide-sm">About</a>
      <a href="{base}#contact">Contact</a>{support}
    </nav>
  </div>
</header>
<main id="main">
{body}
</main>
<footer class="site-foot">
  <div class="wrap">
    <div class="foot">
      <div class="sig"><svg class="mark" viewBox="30 30 340 340" aria-hidden="true"><path class="stroke" d="M200 210 H330" fill="none" stroke-width="46" stroke-linecap="round"/><path class="stroke" d="M329.5 211.3 A130 130 0 1 1 291.9 108.1" fill="none" stroke-width="46" stroke-linecap="round"/><path class="arrow" d="M323 139 L319 73 L257 135 Z" stroke-width="10" stroke-linejoin="round"/></svg><span>Gabriel Webb</span></div>
      <nav aria-label="Apps"><strong>Apps</strong>
        <a href="{base}daybook/">Daybook</a>
        <a href="{base}spare-pages/">Spare Pages</a>
        <a href="{base}fifty-two-deep/">Fifty-Two Deep</a>
        <a href="{base}studio-duo/">Pocket Rig Studio</a>
        <a href="{base}deskside/">Deskside</a>
        <a href="{base}coffee/">Coffee Journal</a>
      </nav>
      <nav aria-label="Site links"><strong>Site</strong>
        <a href="{base}#about">About</a>
        <a href="{base}#contact">Contact</a>
        <a href="{base}privacy.html">Website privacy</a>
      </nav>
      <p class="legal">© 2026 Gabriel Webb</p>
    </div>
  </div>
</footer>
</body>
</html>
"""


# A plain link, never Ko-fi's widget: the site runs no outside code (see _src/privacy.html).
# Not on Pocket Rig Studio or Fifty-Two Deep, which take no tips, nor on the privacy pages or the Coffee Journal app.
SUPPORT = '\n      <a class="support" href="https://ko-fi.com/gabrielwebb">Support me</a>'
SUPPORT_PAGES = {"index.html", "daybook/index.html", "spare-pages/index.html", "deskside/index.html"}


def build() -> None:
    for src in sorted(SRC.rglob("*.html")):
        rel = src.relative_to(SRC)
        head, body = src.read_text().split("\n---\n", 1)
        meta = dict(line.split(": ", 1) for line in head.strip().splitlines())
        # Pages at the top level other than the home page need "./", or "#apps" would point at themselves.
        base = "../" * (len(rel.parts) - 1) or ("" if rel.name == "index.html" else "./")
        html = LAYOUT.format(title=meta["title"], description=meta["description"], base=base,
                             support=SUPPORT if rel.as_posix() in SUPPORT_PAGES else "",
                             body=body.strip().replace("{base}", base))
        html = html.replace("CONTACT_EMAIL", CONTACT_EMAIL)
        out = ROOT / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(html)
        print("built", rel)


if __name__ == "__main__":
    build()
