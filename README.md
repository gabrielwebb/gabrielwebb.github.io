# gabrielwebb.github.io

Developer site for Gabriel Webb's apps: home page, plus a support page and privacy policy for each app.

Edit pages in `_src/`, then run `python3 build.py` and commit the generated HTML. The contact address is set once in `build.py`. GitHub Pages ignores `_src/` because the folder name starts with an underscore.

`coffee/` is a small offline web app (Coffee Journal), not a generated page: edit `coffee/index.html`, `app.js`, `app.css` and `sw.js` directly, and bump `VERSION` in `sw.js` whenever any of them change. Only its privacy note, `_src/coffee/privacy.html`, goes through `build.py`.
