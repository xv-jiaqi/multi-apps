
import asyncio, json, sys
D='/workspace/ch259-evidence/v15b/regress'
exec(open(D+'/part5.py').read().split(chr(10)+'R={}'+chr(10))[0])
PROBE = r"""
window.__p = {log: [], armed: null, done: false, popT: null};
(function(){
  const snap = () => {
    const sel = document.querySelector('#trade-card-selected');
    const inp = document.querySelector('#trade-card');
    return {url: location.pathname + location.search, card: sel ? sel.textContent : null,
      combo: !!inp, input: inp ? inp.value : null,
      skel: !!document.querySelector('[aria-busy=true] .animate-pulse')};
  };
  window.__snap = snap;
  addEventListener('popstate', () => { window.__p.popT = performance.now(); window.__p.log.push({ev:'popstate', t: performance.now(), ...snap()}); }, true);
  new MutationObserver(() => {
    const P = window.__p;
    P.log.push({ev:'mutation', t: performance.now(), ...snap()});
    if (!P.armed || P.done) return;
    P.done = true;
    const at = snap();
    let clicked;
    if (P.armed === 'publish') { document.querySelector('form').requestSubmit(); clicked = 'submit'; }
    else {
      const b = [...document.querySelectorAll('button')].find(x => /^(更换|Change)$/.test(x.textContent.trim()));
      clicked = b ? 'change' : 'no-change-button';
      if (b) b.click();
    }
    P.log.push({ev:'click', which: P.armed, clicked, t: performance.now(), sincePop: P.popT === null ? null : performance.now() - P.popT, ...at});
  }).observe(document.documentElement, {subtree: true, childList: true, attributes: true, characterData: true});
  function loop(){ window.__p.log.push({ev:'raf', t: performance.now(), ...snap()}); if (window.__p.log.length > 3000) window.__p.log.splice(0, 1500); requestAnimationFrame(loop); }
  requestAnimationFrame(loop);
})();
"""
async def setup(b):
    env = Env()
    ctx, pg = await open_page(b, 1440, 'zh', env, None)
    cdp = await ctx.new_cdp_session(pg)
    await pg.add_script_tag(content=PROBE)
    await pg.evaluate("document.querySelector('#trade-card').focus({preventScroll:true})")
    await pg.keyboard.type('霜'); await pg.wait_for_selector('[role=option]'); await pg.wait_for_timeout(300)
    await pg.locator('[role=option]', has_text='霜法师').click(); await pg.wait_for_timeout(400)
    await pg.fill('#trade-price', '12')
    await pg.get_by_role('textbox', name=__import__('re').compile('联系方式')).fill('微信 abc123')
    await pg.evaluate("()=>{const st={usr:null,key:'kB',idx:(history.state&&history.state.idx||0)+1};history.pushState(st,'','/trade/new?cardSlug=missing-card');dispatchEvent(new PopStateEvent('popstate',{state:st}))}")
    await pg.wait_for_timeout(1200)
    return env, ctx, pg, cdp
async def run(b, which, rate):
    env, ctx, pg, cdp = await setup(b)
    await cdp.send('Emulation.setCPUThrottlingRate', {'rate': rate})
    await pg.evaluate("(w)=>{window.__p.armed=w; window.__p.log.length=0}", which)
    await pg.go_back(wait_until='commit')
    await pg.wait_for_timeout(2500)
    await cdp.send('Emulation.setCPUThrottlingRate', {'rate': 1})
    log = await pg.evaluate("window.__p.log")
    res = dict(which=which, rate=rate, writes=list(env.writes))
    click = [e for e in log if e['ev'] == 'click']
    res['click'] = click
    # compress raf timeline
    seq = []
    for e in log:
        if e['ev'] != 'raf': continue
        st = (e['url'], e['card'], e['combo'], e['input'], e['skel'])
        if not seq or seq[-1][0] != st: seq.append([st, round(e['t'],1), 1])
        else: seq[-1][2] += 1
    res['raf'] = seq
    res['events'] = [e for e in log if e['ev'] != 'raf']
    if which == 'change':
        res['after'] = await pg.evaluate("window.__snap()")
        await pg.go_forward(); await pg.wait_for_timeout(1200)
        res['forward'] = await pg.evaluate("window.__snap()")
        await pg.go_back(); await pg.wait_for_timeout(1200)
        res['back_again'] = await pg.evaluate("window.__snap()")
    await ctx.close()
    return res
async def main():
    from playwright.async_api import async_playwright
    out = []
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for which in ('publish', 'change'):
            for rate in (6, 1):
                for i in range(2):
                    r = await run(b, which, rate)
                    out.append(r)
                    print(which, rate, 'writes', r['writes'], 'click', json.dumps(r['click'], ensure_ascii=False))
                    print('   raf', r['raf'][:6])
                    print('   events', json.dumps(r['events'], ensure_ascii=False)[:600])
                    if which == 'change': print('   after', r['after'], 'fwd', r['forward'], 'back', r['back_again'])
        await b.close()
    json.dump(out, open(D + '/probe2-%s.json' % sys.argv[1], 'w'), ensure_ascii=False, indent=1)
asyncio.run(main())
