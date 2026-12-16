
import asyncio, json, sys
exec(open('/workspace/ch259-evidence/v16/shoot.py').read().split('R={}')[0])
RAD="""()=>{const a=document.activeElement;const l=a.closest('label');const cs=l?getComputedStyle(l):null;const hdr=document.querySelector('header');return {active:a.tagName+':'+(a.getAttribute('type')||'')+':'+(a.value||''),checked:a.checked,label:l?l.textContent:null,shadow:cs?cs.boxShadow:null,ring:!!(cs&&/0px 0px 0px 4px/.test(cs.boxShadow)),labelH:l?l.getBoundingClientRect().height:null,labelTop:l?l.getBoundingClientRect().top:null,headerBottom:hdr?hdr.getBoundingClientRect().bottom:null,inputScrollMt:getComputedStyle(a).scrollMarginTop,hit:l?(document.elementFromPoint(l.getBoundingClientRect().left+4,l.getBoundingClientRect().top+4)?.closest('label')===l):null}}"""
OUTR=[]
async def m():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b=await p.chromium.launch()
        for base,tag in ((HEAD,'v16'),(V15,'v15')):
            for w in (1440,375):
                for lang in ('zh','en'):
                    t=T[lang]
                    ctx,pg=await page_for(b,base,w,lang)
                    trade=pg.locator('main nav a').last
                    await trade.focus(); await pg.keyboard.press('Tab'); await pg.wait_for_timeout(150)
                    r1=await pg.evaluate(RAD)
                    if tag=='v16': await pg.screenshot(path=f'{SH}/radio-ring-sell_{w}_{lang}.png')
                    await pg.keyboard.press('ArrowRight'); await pg.wait_for_timeout(150); r2=await pg.evaluate(RAD)
                    if tag=='v16': await pg.screenshot(path=f'{SH}/radio-ring-buy_{w}_{lang}.png')
                    await pg.keyboard.press('Tab'); r3=await pg.evaluate(ACTIVE)
                    await pg.keyboard.press('Shift+Tab'); r3b=await pg.evaluate(RAD)
                    await pg.keyboard.press('Shift+Tab'); r3c=await pg.evaluate(ACTIVE)
                    await pg.keyboard.press('ArrowLeft')
                    # 2.4.11: group scrolled to 10px from the viewport top (under the sticky header), then Shift+Tab in
                    await pg.evaluate("()=>{const f=document.querySelector('fieldset');window.scrollBy(0,f.getBoundingClientRect().top-10)}")
                    await pg.focus('#trade-card'); await pg.keyboard.press('Shift+Tab'); await pg.wait_for_timeout(250)
                    r4=await pg.evaluate(RAD)
                    await pg.screenshot(path=f'{SH}/radio-shift-tab-top_{w}_{lang}_{tag}.png')
                    ok=(r1['checked'] and r1['label']==t['sell'] and r1['ring'] and r2['checked'] and r2['label']==t['buy'] and r2['ring'] and r1['labelH']>=24 and r3=='trade-card' and r3b['label']==t['buy'] and r4['labelTop']>=r4['headerBottom']+4 and r4['hit'] and r4['ring'])
                    OUTR.append(dict(tag=tag,w=w,lang=lang,tab=r1,arrow=r2,tab_out=r3,back_in=r3b['label'],before_group=r3c,shift_tab_top=r4,ok=ok))
                    await ctx.close()
        await b.close()
    json.dump(OUTR,open(OUT+'/radio.json','w'),ensure_ascii=False,indent=1)
    for x in OUTR: print(x['tag'],x['w'],x['lang'],'ok' if x['ok'] else 'FAIL','tab',x['tab']['active'],x['tab']['ring'],'arrow',x['arrow']['label'],x['arrow']['ring'],'out',x['tab_out'],'before',x['before_group'],'top',x['shift_tab_top']['labelTop'],'hb',x['shift_tab_top']['headerBottom'],'hit',x['shift_tab_top']['hit'],'mt',x['shift_tab_top']['inputScrollMt'])
asyncio.run(m())
