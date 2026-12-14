
import asyncio, json, sys, re
D='/workspace/ch259-evidence/v15b/regress'
exec(open(D+'/part5.py').read().split(chr(10)+'R={}'+chr(10))[0])
R={}
async def s27(b,w,lang):
    env=Env(); env.mode['slow-card']='hang'; env.after['slow-card']='ok'; env.gates['slow-card']=asyncio.Event()
    ctx,pg=await mk(b,w,lang,env)
    await pg.goto(BASE+'/trade/new?cardSlug=slow-card'); await pg.wait_for_selector('main',state='attached'); await pg.wait_for_timeout(1000)
    busy=await pg.evaluate("()=>{const c=document.querySelector('[aria-busy=true]');const s=c&&c.querySelector('[role=status]');return {container:!!c,status:s?s.textContent:null,srOnly:s?s.className:null}}")
    cdp=await ctx.new_cdp_session(pg); await cdp.send('Accessibility.enable'); await cdp.send('DOM.enable')
    ax=await axname(cdp,'[aria-busy=true] [role=status]')
    ax['aria_snapshot']=await pg.locator('[aria-busy=true]').aria_snapshot()
    await pg.screenshot(path=SH+'/s27_loading_%d_%s.png'%(w,lang))
    env.gates['slow-card'].set(); await pg.wait_for_timeout(1200)
    after=await pg.evaluate("()=>({busy:!!document.querySelector('[aria-busy=true]'),status:!!document.querySelector('[role=status]'),group:!!document.querySelector('[role=group][aria-labelledby=trade-card-label]')})")
    await ctx.close()
    exp={'zh':'加载中…','en':'Loading…'}[lang]
    return dict(w=w,lang=lang,busy=busy,ax=ax,after=after,ok=(busy['container'] and busy['status']==exp and ax['role']=='status' and ('status' in ax['aria_snapshot'] and exp in ax['aria_snapshot']) and not after['busy'] and not after['status'] and after['group']))
async def s28(b,w,lang):
    env=Env(); ctx,pg=await open_page(b,w,lang,env,'aurora-knight')
    await pg.fill('#trade-price','12')
    box=pg.get_by_role('textbox', name=re.compile('联系方式|Contact')); await box.fill('微信 abc123')
    cdp=await ctx.new_cdp_session(pg); await cdp.send('Emulation.setCPUThrottlingRate',{'rate':6})
    await pg.evaluate("""()=>{window.__atSubmit=null;const st={usr:null,key:'kW',idx:(history.state&&history.state.idx||0)+1};history.pushState(st,'','/trade/new?cardSlug=missing-card');dispatchEvent(new PopStateEvent('popstate',{state:st}));
      setTimeout(()=>{const f=document.querySelector('form');window.__atSubmit={busy:!!document.querySelector('[aria-busy=true]'),group:!!document.querySelector('[role=group][aria-labelledby=trade-card-label]'),combo:!!document.querySelector('#trade-card'),text:document.body.innerText.includes('极光骑士')};f.requestSubmit()},0)}""")
    await pg.wait_for_timeout(200)
    at=await pg.evaluate("window.__atSubmit")
    await cdp.send('Emulation.setCPUThrottlingRate',{'rate':1}); await pg.wait_for_timeout(1500)
    st=await pg.evaluate("()=>({pick:document.body.innerText.includes('"+T[lang]['pick']+"'),alerts:[...document.querySelectorAll('[role=alert]')].map(e=>e.textContent.trim()),price:document.querySelector('#trade-price').value,contact:null})")
    contact=await box.input_value()
    writes_in_window=list(env.writes)
    # after the window, Publish validates as usual
    await pg.locator('form button[type=submit]').click(); await pg.wait_for_timeout(600)
    st2=await pg.evaluate("()=>({pick:document.body.innerText.includes('"+T[lang]['pick']+"'),alerts:[...document.querySelectorAll('[role=alert]')].map(e=>e.textContent.trim()),active:document.activeElement.id})")
    await pg.screenshot(path=SH+'/s28_after_%d_%s.png'%(w,lang))
    await ctx.close()
    return dict(w=w,lang=lang,at_submit=at,after_window=st,price=st['price'],contact=contact,writes_during_window=writes_in_window,writes_total=list(env.writes),after_click=st2,
                ok=(at is not None and not at['text'] and len(writes_in_window)==0 and (not st['pick']) and st['price']=='12' and contact=='微信 abc123' and st2['pick'] and st2['active']=='trade-card' and len(env.writes)==0))
async def main():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b=await p.chromium.launch()
        R['s27']=[]; R['s28']=[]
        for w in (1440,375):
            for lang in ('zh','en'):
                R['s27'].append(await s27(b,w,lang)); R['s28'].append(await s28(b,w,lang))
        json.dump(R,open(OUT+'/part7.json','w'),ensure_ascii=False,indent=1)
        await b.close()
asyncio.run(main())
print('s27',[x['ok'] for x in R['s27']]); print('s28',[x['ok'] for x in R['s28']])
for x in R['s28']: print(x['w'],x['lang'],x['at_submit'],x['writes_during_window'],x['after_window']['alerts'],x['after_click']['alerts'])
