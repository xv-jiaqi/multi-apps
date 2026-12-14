
import sys, json, io, base64, os
from lib4 import *
from PIL import Image, ImageChops
port = int(sys.argv[1]); label = sys.argv[2]; runs = int(sys.argv[3]) if len(sys.argv) > 3 else 5
rate = int(sys.argv[4]) if len(sys.argv) > 4 else 6
out_dir = 'runs/%s' % label
os.makedirs(out_dir, exist_ok=True)
SAMPLER = """
window.__t0 = []; window.__samples = [];
(function(){
  const mark = (kind) => window.__t0.push({kind, t: performance.now(), u: location.pathname + location.search});
  const ps = history.pushState.bind(history), rs = history.replaceState.bind(history);
  history.pushState = function(...a){ const r = ps(...a); mark('pushState'); return r; };
  history.replaceState = function(...a){ const r = rs(...a); mark('replaceState'); return r; };
  addEventListener('popstate', () => mark('popstate'), true);
  function loop(ts){
    try {
      const g = document.querySelector('[role=group][aria-labelledby=trade-card-label]');
      const sel = g ? ((document.querySelector('#trade-card-selected')||{}).textContent||'') : null;
      const lf = [...document.querySelectorAll('[role=alert]')].map(e=>e.textContent.trim()).find(x=>/卡牌加载失败|Couldn/.test(x)) || null;
      window.__samples.push({t: performance.now(), u: location.pathname + location.search, sel,
        skel: !!document.querySelector('[aria-busy=true] .animate-pulse'),
        nf: !!document.querySelector('#trade-card-prefill-error'), lf: !!lf,
        combo: !!document.querySelector('#trade-card'), inp: (document.querySelector('#trade-card')||{}).value ?? null});
      if (window.__samples.length > 4000) window.__samples.splice(0, 2000);
    } catch (e) {}
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
"""
def d(a, b):
    x = ImageChops.difference(a, b).convert('L').point(lambda v: 255 if v > 30 else 0)
    return sum(x.histogram()[255:])
def state_of(s):
    if s['sel']: return 'card:' + s['sel']
    if s['skel']: return 'skel'
    if s['nf']: return '404'
    if s['lf']: return '500'
    if s['combo']: return 'search'
    return 'other'
results = []
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx, rec = make_ctx4(b, 1440, 'zh')
    ctx.add_init_script(SAMPLER)
    rec.modes['bad-card'] = 'NOT_FOUND'; rec.delay['bad-card'] = 0.8
    rec.modes['broken-card'] = 'INTERNAL_SERVER_ERROR'; rec.delay['broken-card'] = 0.8
    rec.delay['frost-mage'] = 0.8
    pg = ctx.new_page(); cdp = ctx.new_cdp_session(pg)
    base = 'http://127.0.0.1:%d' % port
    pg.goto(base + '/trade/new?cardSlug=aurora-knight'); grp(pg).wait_for(); pg.wait_for_timeout(800)
    bb = pg.locator('#trade-card-label').bounding_box()
    clip = {'x': int(bb['x']-5), 'y': int(bb['y']-2), 'width': 700, 'height': 130, 'scale': 1}
    def shot():
        r = cdp.send('Page.captureScreenshot', {'format': 'png', 'optimizeForSpeed': True, 'clip': clip})
        return Image.open(io.BytesIO(base64.b64decode(r['data']))).convert('RGB')
    def reset_to_A():
        pg.goto(base + '/trade/new?cardSlug=aurora-knight'); grp(pg).wait_for(); pg.wait_for_timeout(600)
    def measure(name, k, action, prev_states, settle_ms=2200, nshots=4):
        cdp.send('Emulation.setCPUThrottlingRate', {'rate': rate})
        n0 = pg.evaluate('window.__samples.length'); m0 = pg.evaluate('window.__t0.length')
        action()
        imgs = []
        for i in range(nshots):
            imgs.append((shot(), pg.evaluate('location.pathname+location.search')))
        pg.wait_for_timeout(settle_ms)
        cdp.send('Emulation.setCPUThrottlingRate', {'rate': 1})
        marks = pg.evaluate('window.__t0').__getitem__(slice(m0, None))
        samples = pg.evaluate('window.__samples').__getitem__(slice(n0, None))
        t0 = marks[0]['t'] if marks else None
        new_url = marks[0]['u'] if marks else None
        after = [s for s in samples if t0 is not None and s['t'] >= t0]
        seq = []
        for s in after:
            st = state_of(s)
            if not seq or seq[-1][0] != st: seq.append([st, round(s['t'] - t0, 1), 1])
            else: seq[-1][2] += 1
        stale = [s for s in after if state_of(s) in prev_states and s['u'] == new_url]
        old_card = [s for s in after if s['sel'] and s['u'] == new_url and state_of(s) in prev_states]
        saved = []
        for i, (im, u) in enumerate(imgs):
            fn = '%s/%s_%d_%d.png' % (out_dir, name, k, i); im.save(fn); saved.append([fn, u])
        r = dict(scenario=name, run=k, t0=t0, url=new_url, marks=[m['kind'] for m in marks], frames_after=len(after),
                 stale_frames=len(stale), old_card_frames=len(old_card), seq=seq, shots=saved)
        inp_old = [x for x in after if x.get('inp') and '极光骑士' in x['inp'] and x['u'] == new_url]
        r['input_old_name_frames'] = len(inp_old)
        r['input_values'] = sorted({x.get('inp') for x in after if x.get('combo')}, key=str)
        results.append(r)
        P(label, name, k, 'frames', len(after), 'stale', len(stale), 'oldcard', len(old_card), 'inpold', len(inp_old), seq[:5])
    def pick_frost():
        pg.locator('#trade-card').click(); pg.keyboard.type('霜')
        pg.locator('[role=option]', has_text='霜法师').wait_for(); pg.wait_for_timeout(300)
        pg.locator('[role=option]', has_text='霜法师').click(); pg.wait_for_timeout(500)
    def reset_to_none():
        pg.goto(base + '/trade/new'); pg.locator('#trade-card').wait_for(); pg.wait_for_timeout(600)
    ALL = {'404','500','search','skel','card:极光骑士'}
    for k in range(runs):
        reset_to_none(); pick_frost()
        measure('push404_from_picked', k, lambda: pg.evaluate(PUSH, 'bad-card'), {'card:霜法师'})
        measure('back_404_to_picked_none', k, lambda: pg.go_back(wait_until='commit'), ALL)
        measure('forward_picked_to_404', k, lambda: pg.go_forward(wait_until='commit'), {'card:霜法师'})
        reset_to_none(); pick_frost()
        measure('push500_from_picked', k, lambda: pg.evaluate(PUSH, 'broken-card'), {'card:霜法师'})
        measure('back_500_to_picked_none', k, lambda: pg.go_back(wait_until='commit'), ALL)
        reset_to_none(); pick_frost()
        measure('push_okB_from_picked', k, lambda: pg.evaluate(PUSH, 'aurora-knight'), {'card:霜法师'})
        measure('back_okB_to_picked_none', k, lambda: pg.go_back(wait_until='commit'), ALL)
        reset_to_A()
        pg.get_by_role('button', name='更换').click(); pg.locator('#trade-card').wait_for(); pick_frost()
        measure('push404_from_prefill_then_picked', k, lambda: pg.evaluate(PUSH, 'bad-card'), {'card:霜法师'})
        measure('back_404_to_A_picked_Y', k, lambda: pg.go_back(wait_until='commit'), ALL)
    def reset_none_then_A():
        reset_to_none()
        pg.evaluate(PUSH, 'aurora-knight'); grp(pg).wait_for(); pg.wait_for_timeout(600)
    for k in range(runs):
        reset_none_then_A()
        measure('back_A_to_none_input', k, lambda: pg.go_back(wait_until='commit'), {'card:极光骑士'})
        pg.goto(base + '/trade/new?cardSlug=aurora-knight'); grp(pg).wait_for(); pg.wait_for_timeout(600)
        measure('push_none_from_A_input', k, lambda: pg.evaluate(PUSH, None), {'card:极光骑士'})
    for k in range(runs):
        reset_to_A()
        measure('push404', k, lambda: pg.evaluate(PUSH, 'bad-card'), {'card:极光骑士'})
        measure('back_404_to_A', k, lambda: pg.go_back(wait_until='commit'), {'404'})
        measure('forward_A_to_404', k, lambda: pg.go_forward(wait_until='commit'), {'card:极光骑士'})
        reset_to_A()
        measure('push500', k, lambda: pg.evaluate(PUSH, 'broken-card'), {'card:极光骑士'})
        measure('back_500_to_A', k, lambda: pg.go_back(wait_until='commit'), {'500'})
        measure('forward_A_to_500', k, lambda: pg.go_forward(wait_until='commit'), {'card:极光骑士'})
        reset_to_A()
        measure('push_ok_B', k, lambda: pg.evaluate(PUSH, 'frost-mage'), {'card:极光骑士'})
        measure('back_B_to_A', k, lambda: pg.go_back(wait_until='commit'), {'card:霜法师'})
        reset_to_A()
        measure('push_none', k, lambda: pg.evaluate(PUSH, None), {'card:极光骑士'})
    P('unmocked', rec.unmocked, 'writes', rec.writes)
    ctx.close(); b.close()
json.dump(results, open('%s/results.json' % out_dir, 'w'), ensure_ascii=False, indent=1)
agg = {}
for r in results:
    a = agg.setdefault(r['scenario'], [0, 0, 0, 0])
    a[0] += 1; a[1] += 1 if r['old_card_frames'] or r['stale_frames'] else 0; a[2] += r['stale_frames']; a[3] += r['frames_after']
P('SUMMARY', label, 'rate', rate)
for k, v in agg.items(): P('  %-18s runs=%d runs_with_stale=%d stale_frames=%d total_frames=%d' % (k, *v))
