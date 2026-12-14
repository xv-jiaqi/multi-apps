
import asyncio, json, sys
D='/workspace/ch259-evidence/v15b/regress'
exec(open(D+'/part5.py').read().split(chr(10)+'R={}'+chr(10))[0])
SAMPLER = """
window.__samples=[]; window.__marks=[];
(function(){
  const mark=(k)=>window.__marks.push({k,t:performance.now(),u:location.pathname+location.search});
  const ps=history.pushState.bind(history);
  history.pushState=function(...a){const r=ps(...a);mark('push');return r;};
  addEventListener('popstate',()=>mark('pop'),true);
  function loop(){
    try{
      const g=document.querySelector('[role=group][aria-labelledby=trade-card-label]');
      window.__samples.push({t:performance.now(),sel:g?((document.querySelector('#trade-card-selected')||{}).textContent||''):null,
        skel:!!document.querySelector('[aria-busy=true] .animate-pulse'),nf:!!document.querySelector('#trade-card-prefill-error'),
        lf:[...document.querySelectorAll('[role=alert]')].some(e=>/卡牌加载失败|Couldn/.test(e.textContent)),combo:!!document.querySelector('#trade-card')});
      if(window.__samples.length>6000)window.__samples.splice(0,3000);
    }catch(e){}
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
"""
async def pick(pg, name='霜'):
    await pg.evaluate("document.querySelector('#trade-card').focus({preventScroll:true})")
    await pg.keyboard.type('霜'); await pg.wait_for_selector('[role=option]'); await pg.wait_for_timeout(300)
    await pg.locator('[role=option]', has_text='霜法师').click(); await pg.wait_for_timeout(400)
async def state(pg):
    return await pg.evaluate("()=>{const g=document.querySelector('[role=group][aria-labelledby=trade-card-label]');const b=g&&g.querySelector('button');return {desc:b?(document.getElementById(b.getAttribute('aria-describedby'))||{}).textContent:null,combo:!!document.querySelector('#trade-card'),alerts:[...document.querySelectorAll('[role=alert]')].map(e=>e.textContent.trim()),skel:!!document.querySelector('[aria-busy=true] .animate-pulse'),contact:(document.querySelector('input[name=contact],#trade-contact,textarea')||{}).value}}")
async def window_frames(pg, since_kind, ok):
    # frames sampled after the last mark of since_kind; ok(sample) must hold for every frame after it
    return await pg.evaluate("""([kind])=>{const m=[...window.__marks].reverse().find(x=>x.k===kind);const t0=m?m.t:0;return window.__samples.filter(s=>s.t>=t0)}""",[since_kind])
async def scenario(b,w,lang,name,cond,slug0,body):
    env=Env(); ctx,pg=await open_page(b,w,lang,env,slug0)
    await pg.add_script_tag(content=SAMPLER)
    res=await body(pg,env,w,lang)
    res.update(name=name,w=w,lang=lang,writes=env.writes,unmocked=env.unmocked)
    await ctx.close(); return res
async def go_push(pg, slug, n):
    await pg.evaluate("([slug,n])=>{const st={usr:null,key:'k'+n,idx:(history.state&&history.state.idx||0)+1};history.pushState(st,'','/trade/new'+(slug?'?cardSlug='+slug:''));dispatchEvent(new PopStateEvent('popstate',{state:st}))}",[slug,n])
async def hold(pg, ms=1200): await pg.wait_for_timeout(ms)
async def contact_fill(pg, text):
    box=pg.get_by_role('textbox', name=__import__('re').compile('联系方式|Contact'))
    await box.fill(text); return box
async def contact_val(pg):
    box=pg.get_by_role('textbox', name=__import__('re').compile('联系方式|Contact'))
    return await box.input_value()
async def s25(pg,env,w,lang):
    out={}
    await pick(pg); box=await contact_fill(pg,'微信 abc123'); await pg.fill('#trade-price','12')
    for variant,slug in (('B-ok','aurora-knight'),('B-404','missing-card'),('B-500','broken-card')):
        await go_push(pg,slug,variant); await hold(pg,900)
        mid=await state(pg)
        await pg.evaluate("window.__samples.length=0")
        await pg.go_back(); await hold(pg,1200)
        after=await state(pg); frames=await pg.evaluate("(()=>{const m=[...window.__marks].reverse().find(x=>x.k==='pop');const t0=m?m.t:1e12;return window.__samples.filter(x=>x.t>=t0)})()")
        bad=[f for f in frames if f['combo'] or f['skel'] or f['nf'] or f['lf'] or (f['sel'] is not None and '霜法师' not in f['sel'])]
        await pg.screenshot(path=SH+'/s25_%s_%s_%d_%s.png'%(variant,'back',w,lang))
        await pg.go_forward(); await hold(pg,900)
        fwd=await state(pg)
        await pg.screenshot(path=SH+'/s25_%s_%s_%d_%s.png'%(variant,'forward',w,lang))
        await pg.go_back(); await hold(pg,600)
        out[variant]=dict(mid=mid,back=after,contact=await contact_val(pg),price=await pg.input_value('#trade-price'),frames=len(frames),bad_frames=len(bad),bad=bad[:3],fwd_has_X=('霜法师' in json.dumps(fwd,ensure_ascii=False)),fwd=fwd)
    return out
async def s25b(pg,env,w,lang):
    # A prefilled -> Change -> hand-pick Y -> B -> back to A
    await pg.get_by_role('button',name=T[lang]['change']).click(); await pg.wait_for_selector('#trade-card'); await pick(pg)
    await go_push(pg,'missing-card','B'); await hold(pg,900)
    await pg.evaluate("window.__samples.length=0")
    await pg.go_back(); await hold(pg,1500)
    after=await state(pg); frames=await pg.evaluate("(()=>{const m=[...window.__marks].reverse().find(x=>x.k==='pop');const t0=m?m.t:1e12;return window.__samples.filter(x=>x.t>=t0)})()")
    bad=[f for f in frames if f['combo'] or f['skel'] or f['nf'] or (f['sel'] is not None and '霜法师' not in f['sel'])]
    await pg.screenshot(path=SH+'/s25b_%d_%s.png'%(w,lang))
    return dict(back=after,frames=len(frames),bad_frames=len(bad),bad=bad[:3],stays_Y=(after['desc']=='霜法师'))
async def s25c(pg,env,w,lang):
    # hand-pick X, Change (no pick), B, back -> empty search box
    await pick(pg); await pg.get_by_role('button',name=T[lang]['change']).click(); await pg.wait_for_selector('#trade-card')
    await go_push(pg,'missing-card','B'); await hold(pg,900)
    await pg.go_back(); await hold(pg,1200)
    after=await state(pg); await pg.screenshot(path=SH+'/s25c_%d_%s.png'%(w,lang))
    return dict(back=after,empty_search=(after['combo'] and after['desc'] is None))
async def s26(pg,env,w,lang):
    await go_push(pg,'aurora-knight','A'); await hold(pg,900)
    shown=await state(pg)
    await pg.evaluate("window.__samples.length=0")
    await pg.go_back(); await hold(pg,1000)
    back=await state(pg); frames=await pg.evaluate("(()=>{const m=[...window.__marks].reverse().find(x=>x.k==='pop');const t0=m?m.t:1e12;return window.__samples.filter(x=>x.t>=t0)})()")
    bad=[f for f in frames if f['sel'] is not None or f['skel']]
    r26=dict(bad=bad[:3])
    await pg.screenshot(path=SH+'/s26_back_%d_%s.png'%(w,lang))
    await pg.go_forward(); await hold(pg,900)
    fwd=await state(pg)
    await pg.get_by_role('button',name=T[lang]['change']).click(); await hold(pg,1200)
    after_change=await state(pg)
    return dict(bad=bad[:3],shown=shown,back=back,bad_frames=len(bad),fwd=fwd,after_change=after_change,
                ok=(shown['desc']=='极光骑士' and back['combo'] and back['desc'] is None and fwd['desc']=='极光骑士' and after_change['combo'] and after_change['desc'] is None and not bad))
async def s28(pg,env,w,lang):
    # window submit is covered by unit test; here: submit button with picked card still publishes validation normally after returning
    await pick(pg); await contact_fill(pg,'微信 abc123')
    await go_push(pg,'missing-card','B'); await hold(pg,600); await pg.go_back(); await hold(pg,900)
    await pg.locator('form button[type=submit]').click(); await hold(pg,800)
    return dict(state=await state(pg),writes=list(env.writes))
R={}
async def main():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b=await p.chromium.launch()
        for w in (1440,375):
            for lang in ('zh','en'):
                k='%d_%s'%(w,lang)
                R[k]={}
                R[k]['s25']=await scenario(b,w,lang,'s25',None,None,s25)
                R[k]['s25b']=await scenario(b,w,lang,'s25b',None,'aurora-knight',s25b)
                R[k]['s25c']=await scenario(b,w,lang,'s25c',None,None,s25c)
                R[k]['s26']=await scenario(b,w,lang,'s26',None,None,s26)
                R[k]['s28']=await scenario(b,w,lang,'s28',None,None,s28)
        json.dump(R,open(OUT+'/part6.json','w'),ensure_ascii=False,indent=1)
        await b.close()
asyncio.run(main())
ok=True
for k,v in R.items():
    s=v['s25']
    for var in ('B-ok','B-404','B-500'):
        x=s[var]; good=(x['back']['desc']=='霜法师' and not x['back']['combo'] and x['contact']=='微信 abc123' and x['price']=='12' and x['bad_frames']==0 and not x['fwd_has_X'])
        print(k,'259-25',var,good,'frames',x['frames'],'bad',x['bad_frames']); ok&=good
    x=v['s25b']; g=x['stays_Y'] and x['bad_frames']==0; print(k,'259-25 prefill->Y',g,'frames',x['frames']); ok&=g
    x=v['s25c']; g=x['empty_search']; print(k,'259-25 Change->empty',g); ok&=g
    x=v['s26']; print(k,'259-26',x['ok']); ok&=x['ok']
    x=v['s28']; print(k,'writes',x['writes'],'alerts',x['state']['alerts'])
print('ALL',ok)
