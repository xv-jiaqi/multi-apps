
import asyncio, json, os, sys
exec(open('/workspace/ch259-evidence/v16/shoot.py').read().split('R={}')[0])
OUTB='/workspace/ch259-evidence/v16b'; SHB=OUTB+'/shots'; os.makedirs(SHB, exist_ok=True)
STATUS="()=>[...document.querySelectorAll('[role=status]')].map(e=>({text:e.textContent,busy:!!e.closest('[aria-busy=true]')}))"
def pick(st): return [x['text'] for x in st if not x['busy']]
async def header_lang(pg):
    vis=pg.locator('header button[aria-label*="切换到英文"]:visible, header button[aria-label*="Switch to Chinese"]:visible')
    if await vis.count()==0:
        await pg.locator('header button[aria-label="打开导航菜单"], header button[aria-label="Open navigation menu"]').first.click(); await pg.wait_for_timeout(300)
        vis=pg.locator('button[aria-label*="切换到英文"]:visible, button[aria-label*="Switch to Chinese"]:visible')
    await vis.first.click(); await pg.wait_for_timeout(400)
    if await pg.locator('[role=dialog]').count(): await pg.keyboard.press('Escape'); await pg.wait_for_timeout(200)
REC="""()=>{window.__sw=[];const s=[...document.querySelectorAll('[role=status]')].find(e=>!e.closest('[aria-busy=true]'));window.__obs=new MutationObserver(()=>window.__sw.push(s.textContent));window.__obs.observe(s,{subtree:true,childList:true,characterData:true})}"""
async def step(pg, label, out, shotname=None):
    st=pick(await pg.evaluate(STATUS)); lang=await pg.evaluate("document.documentElement.lang")
    act=await pg.evaluate("()=>{const a=document.activeElement;return a.id||(a.tagName+':'+(a.textContent||'').trim().slice(0,16))}")
    out.append(dict(step=label,status=st,htmlLang=lang,active=act))
    if shotname: await pg.screenshot(path=f'{SHB}/{shotname}.png')
R=[]
async def main():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b=await p.chromium.launch()
        for w in (1440,375):
            for lang, via in (('zh','header'),('en','footer')):
                ctx,pg=await page_for(b,HEAD,w,lang)
                out=[]; tag=f'{w}_{lang}'
                first = 'zh' if lang=='zh' else 'en'
                card_label = '卡牌' if lang=='zh' else 'Card'
                change = '更换' if lang=='zh' else 'Change'
                await pg.evaluate(REC)
                await step(pg,'stable',out,f'empty_{tag}')
                await pg.focus('#trade-card'); await pg.keyboard.type('极光'); await pg.wait_for_selector('[role=option]'); await pg.keyboard.press('ArrowDown'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(400)
                await step(pg,'picked X',out,f'picked_{tag}')
                if via=='header': await header_lang(pg)
                else:
                    await pg.locator('footer button',has_text='English').or_(pg.locator('footer button',has_text='中文')).first.click(); await pg.wait_for_timeout(400)
                await step(pg,'after language switch',out,f'after-switch_{tag}')
                new_change = 'Change' if lang=='zh' else '更换'
                new_card = 'Card' if lang=='zh' else '卡牌'
                await pg.get_by_role('button',name=new_change,exact=True).click(); await pg.wait_for_timeout(300)
                await step(pg,'after Change',out)
                await pg.locator('#trade-card').click(); await pg.keyboard.type('霜'); await pg.wait_for_selector('[role=option]')
                await pg.locator('[role=option]',has_text='霜法师').first.click(); await pg.wait_for_timeout(400)
                await step(pg,'picked Y in new language',out,f'repicked_{tag}')
                # switch back
                await pg.evaluate(REC.replace('window.__sw=[];',''))
                if via=='header': await header_lang(pg)
                else:
                    await pg.locator('footer button',has_text='English').or_(pg.locator('footer button',has_text='中文')).first.click(); await pg.wait_for_timeout(400)
                await step(pg,'after switching back',out,f'after-switch-back_{tag}')
                sw=await pg.evaluate("window.__sw")
                exp_x = '已选择 极光骑士' if lang=='zh' else 'Selected 极光骑士'
                exp_y = 'Selected 霜法师' if lang=='zh' else '已选择 霜法师'
                d={s['step']:s for s in out}
                ok=(d['stable']['status']==[''] and d['picked X']['status']==[exp_x] and d['after language switch']['status']==[''] and d['after Change']['status']==[''] and d['picked Y in new language']['status']==[exp_y] and d['after switching back']['status']==[''] and d['picked X']['htmlLang']==LOC[lang] and d['after language switch']['htmlLang']!=LOC[lang] and d['after switching back']['htmlLang']==LOC[lang])
                R.append(dict(w=w,start=lang,via=via,steps=out,mutations=sw,ok=ok))
                await ctx.close()
        await b.close()
    json.dump(dict(cases=R,writes=WRITES,unmocked=sorted(UNMOCKED)),open(OUTB+'/lang-switch.json','w'),ensure_ascii=False,indent=1)
    for x in R: print(x['w'],x['start'],x['via'],'ok' if x['ok'] else 'FAIL',[(s['step'],s['status'],s['htmlLang']) for s in x['steps']],'mut',x['mutations'])
    print('writes',WRITES,'unmocked',sorted(UNMOCKED))
asyncio.run(main())
