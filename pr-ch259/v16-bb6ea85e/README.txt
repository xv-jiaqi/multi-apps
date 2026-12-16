CH-259 v1.6 stacked PR #357 evidence, head bb6ea85ecba85c055ce4c1a7619254b4b65a4390.
Language switch clears the pick status; the next pick announces in the new language.
Local vite dev server + Playwright Chromium, tRPC faked in-page; writes [], unmocked [].
shots/*_<w>_<startlang>.png: startlang zh = zh->en via header button; en = en->zh via footer button.
  empty_* stable, picked_* after picking X, after-switch_* after switching language (status empty),
  repicked_* after Change + picking Y in the new language, after-switch-back_* after switching back (status empty).
logs/lang-switch.json: status texts (skeleton status excluded), html lang, status mutation sequence, 4/4 ok.
logs/mutation-lang-clear-removed.txt: without the language-switch clear, the new unit test fails.
