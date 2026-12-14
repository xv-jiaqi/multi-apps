
import asyncio, json, sys
D='/workspace/ch259-evidence/v15b/regress'
exec(open(D+'/part5.py').read().split(chr(10)+'R={}'+chr(10))[0])
SAMPLER = r"""
window.__S = []; window.__M = [];
(function(){
  addEventListener('popstate', () => window.__M.push({k:'pop', t: performance.now(), u: location.pathname+location.search}), true);
  const ps = history.pushState.bind(history);
  history.pushState = function(...a){ const r = ps(...a); window.__M.push({k:'push', t: performance.now(), u: location.pathname+location.search}); return r; };
  if (window.navigation) window.navigation.addEventListener('currententrychange', () => window.__M.push({k:'entry', t: performance.now(), u: location.pathname+location.search}));
  function loop(){
    const inp = document.querySelector('#trade-card');
    const sel = document.querySelector('#trade-card-selected');
    window.__S.push({t: performance.now(), u: location.pathname+location.search, input: inp ? inp.value : null, card: sel ? sel.textContent : null,
      skel: !!document.querySelector('[aria-busy=true] .animate-pulse')});
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
"""
async def pick(pg, text, name):
    await pg.evaluate("document.querySelector('#trade-card').focus({preventScroll:true})")
    await pg.keyboard.type(text); await pg.wait_for_selector('[role=option]'); await pg.wait_for_timeout(300)
    await pg.locator('[role=option]', has_text=name).click(); await pg.wait_for_timeout(400)
async def push(pg, slug, key):
    await pg.evaluate("([slug,key])=>{const st={usr:null,key,idx:(history.state&&history.state.idx||0)+1};history.pushState(st,'','/trade/new'+(slug?'?cardSlug='+slug:''));dispatchEvent(new PopStateEvent('popstate',{state:st}))}", [slug, key])
    await pg.wait_for_timeout(1300)
def summarize(samples, marks, old):
    # frames after the URL changed to the target (first mark), until the end
    t0 = marks[0]['t'] if marks else None
    after = [s for s in samples if t0 is not None and s['t'] >= t0]
    seq = []
    for s in after:
        st = ('input=%r' % s['input']) if s['input'] is not None else ('card=%r' % s['card'] if s['card'] else ('skel' if s['skel'] else 'none'))
        st = s['u'] + ' ' + st
        if not seq or seq[-1][0] != st: seq.append([st, round(s['t'] - t0, 1), 1])
        else: seq[-1][2] += 1
    bad = [s for s in after if s['input'] and old in s['input']]
    return dict(frames=len(after), frames_with_old_name_in_input=len(bad), seq=seq[:8], marks=[(m['k'], m['u']) for m in marks])
async def scenario(b, base, rate, name):
    env = Env()
    ctx, pg = await mk(b, 1440, 'zh', env)
    cdp = await ctx.new_cdp_session(pg)
    await ctx.add_init_script(SAMPLER)
    if name == 'A_prefill_push_none':
        await pg.goto(base + '/trade/new?cardSlug=aurora-knight'); await pg.wait_for_selector('main'); await pg.wait_for_timeout(1300)
        start = pg.url
        await cdp.send('Emulation.setCPUThrottlingRate', {'rate': rate})
        await pg.evaluate("window.__S.length=0; window.__M.length=0")
        await push(pg, None, 'kN')
    elif name == 'none_then_A_prefill_back':
        await pg.goto(base + '/trade/new'); await pg.wait_for_selector('main'); await pg.wait_for_timeout(1300)
        await push(pg, 'aurora-knight', 'kA')
        await pg.wait_for_selector('#trade-card-selected')
        start = pg.url
        await cdp.send('Emulation.setCPUThrottlingRate', {'rate': rate})
        await pg.evaluate("window.__S.length=0; window.__M.length=0")
        await pg.go_back(wait_until='commit'); await pg.wait_for_timeout(1500)
    elif name == 'none_pick_then_A_prefill_back':
        await pg.goto(base + '/trade/new'); await pg.wait_for_selector('main'); await pg.wait_for_timeout(1300)
        await pick(pg, '霜', '霜法师')
        await push(pg, 'aurora-knight', 'kA')
        start = pg.url
        await cdp.send('Emulation.setCPUThrottlingRate', {'rate': rate})
        await pg.evaluate("window.__S.length=0; window.__M.length=0")
        await pg.go_back(wait_until='commit'); await pg.wait_for_timeout(1500)
    elif name == 'A_prefill_push_B404':
        await pg.goto(base + '/trade/new?cardSlug=aurora-knight'); await pg.wait_for_selector('main'); await pg.wait_for_timeout(1300)
        start = pg.url
        await cdp.send('Emulation.setCPUThrottlingRate', {'rate': rate})
        await pg.evaluate("window.__S.length=0; window.__M.length=0")
        await push(pg, 'missing-card', 'kB')
    await cdp.send('Emulation.setCPUThrottlingRate', {'rate': 1})
    samples = await pg.evaluate("window.__S"); marks = await pg.evaluate("window.__M")
    res = dict(scenario=name, rate=rate, start=start.replace(base, ''), **summarize(samples, marks, '极光骑士'))
    await pg.screenshot(path='/workspace/ch259-evidence/v15b/repro_%s_%s_%d.png' % (base[-4:], name, rate))
    await ctx.close()
    return res
async def main():
    from playwright.async_api import async_playwright
    out = []
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for port, label in ((5398, 'd620faa9'), (5396, '28b40329')):
            for rate in (6, 1):
                for name in ('A_prefill_push_none', 'none_then_A_prefill_back', 'none_pick_then_A_prefill_back', 'A_prefill_push_B404'):
                    for i in range(3):
                        r = await scenario(b, 'http://127.0.0.1:%d' % port, rate, name)
                        r['build'] = label; r['run'] = i
                        out.append(r)
                        print(label, rate, name, i, 'frames', r['frames'], 'old-name-in-input', r['frames_with_old_name_in_input'], r['seq'][:4], r['marks'][:3])
        await b.close()
    json.dump(out, open(D + '/repro560.json', 'w'), ensure_ascii=False, indent=1)
asyncio.run(main())
