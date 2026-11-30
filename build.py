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
<meta name="theme-color" content="#f3f0e8" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#131210" media="(prefers-color-scheme: dark)">
<link rel="icon" href="{base}assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="{base}assets/site.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-head">
  <div class="wrap">
    <a class="wordmark" href="{base}"><span class="monogram" aria-hidden="true">GW</span><span class="name">Gabriel Webb</span></a>
    <nav class="site-nav" aria-label="Site">
      <a href="{base}#apps">Apps</a>
      <a href="{base}#about" class="hide-sm">About</a>
      <a href="{base}#contact">Contact</a>
    </nav>
  </div>
</header>
<main id="main">
{body}
</main>
<footer class="site-foot">
  <div class="wrap">
    <span>© 2026 Gabriel Webb · Made by one person, on nights and weekends.</span>
    <nav aria-label="Footer">
      <a href="{base}daybook/">Daybook</a>
      <a href="{base}ribbon/">Ribbon</a>
      <a href="{base}studio-duo/">Studio.Duo</a>
      <a href="{base}deskside/">Deskside</a>
      <a href="{base}privacy.html">Website privacy</a>
    </nav>
  </div>
</footer>
</body>
</html>
"""


def build() -> None:
    for src in sorted(SRC.rglob("*.html")):
        rel = src.relative_to(SRC)
        head, body = src.read_text().split("\n---\n", 1)
        meta = dict(line.split(": ", 1) for line in head.strip().splitlines())
        base = "../" * (len(rel.parts) - 1)
        html = LAYOUT.format(title=meta["title"], description=meta["description"], base=base,
                             body=body.strip().replace("{base}", base))
        html = html.replace("CONTACT_EMAIL", CONTACT_EMAIL)
        out = ROOT / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(html)
        print("built", rel)


if __name__ == "__main__":
    build()
