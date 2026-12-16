CH-259 v1.6 stacked PR evidence, head 1cc2297d3db5b9eb00f4092965bb0ae46f458445 (base: #353 bf78737d).
Local pnpm dev:web (vite, head on :5261, #353 bf78737d on :5262), Playwright Chromium, all tRPC faked in-page (logs/shoot.py, logs/radio.py); writes [] / unmocked [].
shots/anon-h1_*            259-33 signed-out visible h1 (1440/375 x zh/en)
shots/empty_* picked-kbd_* picked-pointer_* prefill_* loading_* error500_*   empty / success / loading / error states
shots/radio-ring-sell_* radio-ring-buy_*   259-32 focus ring on the label (Tab, then ArrowRight)
shots/radio-shift-tab-top_*_v16 / _v15     11-5: group scrolled under the sticky header, Shift+Tab in; v16 label top 80 >= 69, v1.5 34 (hidden)
shots/lang-switched-back-zh_*              259-31 after header button EN -> zh (signed out)
logs/results.json  anon h1 metrics + axe, status texts / AX tree / mutation sequence, lang switch (3 states x header/footer x 1440/375), pixel diff v16 vs v1.5 (20 states, all identical)
logs/radio.json    259-32 / 11-5 measurements, v16 and v1.5
logs/m*.txt        mutation runs of trade-publish.test.tsx (each removes one guard; the named test fails)
