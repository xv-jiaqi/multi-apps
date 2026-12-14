
import asyncio, json
exec(open('/workspace/ch259-evidence/v15/regress/part1.py').read().split('R={}')[0])
SH=OUT+'/shots'
R={}
async def axname(cdp, pg, selector):
    doc=await cdp.send('DOM.getDocument',{'depth':0})
    q=await cdp.send('DOM.querySelector',{'nodeId':doc['root']['nodeId'],'selector':selector})
    t=await cdp.send('Accessibility.getPartialAXTree',{'nodeId':q['nodeId'],'fetchRelatives':False})
    n=t['nodes'][0]
    return {'role':n.get('role',{}).get('value'),'name':n.get('name',{}).get('value'),'description':n.get('description',{}).get('value')}
async def main():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b=await p.chromium.launch()
        # 259-5 keyboard
        R['kbd']=[]
        for w in (1440,375):
            for lang in ('zh','en'):
                ctx,pg,rec=await new_page(b,HEAD,w,lang)
                steps=await tab_to_picker(pg)
                await pg.keyboard.type('极光'); await pg.wait_for_selector('[role=option]'); await pg.wait_for_timeout(300)
                if not await pg.evaluate("document.activeElement.getAttribute('aria-activedescendant')"): await pg.keyboard.press('ArrowDown')
                await pg.keyboard.press('Enter'); await pg.wait_for_timeout(500)
                a=await pg.evaluate(ACTIVE)
                await pg.screenshot(path=f'{SH}/kbd-focus_{w}_{lang}.png')
                R['kbd'].append(dict(w=w,lang=lang,tabs=steps,active=a,ring=ring(a['shadow']),ok=(a['tag']=='BUTTON' and a['text']==CHANGE[lang] and a['fv'] and ring(a['shadow']) and not a['pointer']),unmocked=rec['unmocked'],writes=rec['writes']))
                await ctx.close()
        # 259-6 mouse, 259-7 touch
        R['ptr']=[]
        for (w,lang,mode) in ((1440,'zh','mouse'),(1440,'en','mouse'),(375,'zh','touch'),(375,'en','touch')):
            ctx,pg,rec=await new_page(b,HEAD,w,lang)
            if mode=='mouse': await pg.click('#trade-card')
            else: await pg.tap('#trade-card')
            await pg.keyboard.type('极光'); await pg.wait_for_selector('[role=option]')
            opt=pg.locator('[role=option]').first
            if mode=='mouse': await opt.click()
            else: await opt.tap()
            await pg.wait_for_timeout(500)
            a=await pg.evaluate(ACTIVE)
            await pg.screenshot(path=f'{SH}/pointer-focus_{w}_{lang}.png')
            await pg.keyboard.press('Shift'); await pg.wait_for_timeout(200)
            a2=await pg.evaluate(ACTIVE)
            await pg.screenshot(path=f'{SH}/pointer-then-key_{w}_{lang}.png')
            R['ptr'].append(dict(w=w,lang=lang,mode=mode,after_pick=a,ring_after_pick=ring(a['shadow']),after_shift=a2,ring_after_shift=ring(a2['shadow']),ok=(a['tag']=='BUTTON' and a['text']==CHANGE[lang] and not ring(a['shadow']) and ring(a2['shadow'])),unmocked=rec['unmocked'],writes=rec['writes']))
            await ctx.close()
        # 259-8 loop + 259-12 + 259-11
        R['loop']=[]; R['ch250']=[]; R['ax']=[]
        for lang in ('zh','en'):
            ctx,pg,rec=await new_page(b,HEAD,1440,lang)
            cdp=await ctx.new_cdp_session(pg); await cdp.send('Accessibility.enable'); await cdp.send('DOM.enable')
            await pg.click('button[type=submit]'); await pg.wait_for_timeout(500)
            err1=await pg.evaluate("(()=>{const e=document.getElementById('trade-card-error');return e?e.textContent:null})()")
            foc=await pg.evaluate(ACTIVE)
            await pg.evaluate("document.querySelector('#trade-card').focus({preventScroll:true})")
            live_before=await pg.evaluate("document.querySelectorAll('[aria-live],[role=status],[role=alert]').length")
            await pick_kbd(pg)
            err2=await pg.evaluate("document.getElementById('trade-card-error')")
            grp=await pg.evaluate("(()=>{const g=document.querySelector('[role=group]');return {name:g.getAttribute('aria-labelledby'),desc:g.getAttribute('aria-describedby'),inner:[...g.querySelectorAll('[aria-describedby]')].map(e=>e.tagName+'>'+e.getAttribute('aria-describedby'))}})()")
            live_after=await pg.evaluate("document.querySelectorAll('[aria-live],[role=status],[role=alert]').length")
            a=await pg.evaluate(ACTIVE)
            btn=await axname(cdp,pg,'[role=group] button'); gp=await axname(cdp,pg,'[role=group]')
            R['ax'].append(dict(lang=lang,button=btn,group=gp,live_before=live_before,live_after=live_after,aria_snapshot=await pg.locator('[role=group]').aria_snapshot()))
            await pg.click('[role=group] button'); await pg.wait_for_timeout(300)
            b1=await pg.evaluate(ACTIVE); err3=await pg.evaluate("document.getElementById('trade-card-error')")
            await pick_kbd(pg); b2=await pg.evaluate(ACTIVE)
            R['loop'].append(dict(lang=lang,after_change_click=b1,after_repick=b2,ok=(b1['id']=='trade-card' and b1['fv'] and b2['tag']=='BUTTON' and b2['text']==CHANGE[lang])))
            R['ch250'].append(dict(lang=lang,error_before=err1,focus_after_submit=foc['id'],error_after_pick=err2,group=grp,error_after_change=err3,ok=(bool(err1) and foc['id']=='trade-card' and err2 is None and grp['desc'] is None and not any('trade-card-error' in x for x in grp['inner']) and err3 is None)))
            await ctx.close()
        # 259-9 prefill
        R['prefill']=[]
        for lang in ('zh','en'):
            for w in (1440,375):
                ctx,pg,rec=await new_page(b,HEAD,w,lang,path='/trade/new?cardSlug=aurora-knight')
                await pg.wait_for_timeout(1500)
                a=await pg.evaluate(ACTIVE); has=await pg.locator('[role=group] button').count()
                R['prefill'].append(dict(lang=lang,w=w,active=a['tag'],group_button=has,ok=(a['tag']=='BODY' and has==1)))
                await ctx.close()
        # 259-10 scroll margin
        R['scroll']=[]
        for w in (1440,375):
            for lang in ('zh','en'):
                ctx,pg,rec=await new_page(b,HEAD,w,lang)
                m=await pg.evaluate("(()=>({doc:document.documentElement.scrollHeight,top:document.querySelector('#trade-card').getBoundingClientRect().top+scrollY,vh:innerHeight}))()")
                need=m['top']-40
                vh=m['vh']
                if need > m['doc']-vh:
                    vh=max(300,int(m['doc']-need)); await pg.set_viewport_size({'width':w,'height':vh}); await pg.wait_for_timeout(300)
                await pg.evaluate("(()=>{const t=document.querySelector('#trade-card').getBoundingClientRect().top;scrollBy(0,t-40)})()")
                await pg.wait_for_timeout(200)
                before=await pg.evaluate("(()=>({y:scrollY,inputTop:document.querySelector('#trade-card').getBoundingClientRect().top,doc:document.documentElement.scrollHeight,vh:innerHeight}))()")
                await pick_kbd(pg)
                after=await pg.evaluate("""(()=>{const b=document.querySelector('[role=group] button');const r=b.getBoundingClientRect();const h=document.querySelector('header');const hb=h?h.getBoundingClientRect().bottom:0;const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {y:scrollY,btnTop:r.top,btnBottom:r.bottom,headerBottom:hb,hitSelf:hit===b||b.contains(hit),active:document.activeElement===b,doc:document.documentElement.scrollHeight}})()""")
                await pg.screenshot(path=f'{SH}/scroll-margin_{w}_{lang}.png')
                R['scroll'].append(dict(w=w,lang=lang,before=before,after=after,ok=(after['btnTop']>=after['headerBottom']+4 and after['hitSelf'] and after['active'])))
                await ctx.close()
        # h1 screenshots
        for w in (1440,375):
            for lang in ('zh','en'):
                ctx,pg,rec=await new_page(b,HEAD,w,lang)
                await pg.screenshot(path=f'{SH}/h1_{w}_{lang}.png')
                R.setdefault('h1shot',[]).append(dict(w=w,lang=lang,h1=await pg.evaluate("(()=>{const h=document.querySelector('h1');const r=h.getBoundingClientRect();return {text:h.textContent,h:r.height,w:r.width,lines:Math.round(r.height/parseFloat(getComputedStyle(h).lineHeight))}})()")))
                await ctx.close()
        await b.close()
asyncio.run(main())
json.dump(R,open(OUT+'/part2.json','w'),ensure_ascii=False,indent=1)
for k in ('kbd','ptr','loop','ch250','prefill','scroll'):
    print(k, [x['ok'] for x in R[k]])
for x in R['kbd']+R['ptr']: print(x.get('mode','kbd'),x['w'],x['lang'],json.dumps(x.get('active') or x.get('after_pick'),ensure_ascii=False))
for x in R['scroll']: print(json.dumps(x,ensure_ascii=False))
for x in R['ax']: print(json.dumps({k:x[k] for k in ('lang','button','group','live_before','live_after')},ensure_ascii=False))
print(R['h1shot'])
