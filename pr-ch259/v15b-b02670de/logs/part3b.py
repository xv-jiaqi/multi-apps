
import asyncio, json
D='/workspace/ch259-evidence/v15b/regress'
exec(open(D+'/part1.py').read().split('R={}')[0])
SH=OUT+'/shots'
R={}
async def run(b, base, tag):
    res=[]
    for (w,lang,mode) in ((1440,'zh','mouse'),(1440,'en','mouse'),(375,'zh','touch'),(375,'en','touch')):
        ctx,pg,rec=await new_page(b,base,w,lang,path='/trade/new?cardSlug=aurora-knight')
        await pg.wait_for_timeout(1500)
        pre=await pg.evaluate(ACTIVE); has_group=await pg.locator('[role=group] button').count()
        btn=pg.locator('[role=group] button')
        if mode=='mouse': await btn.click()
        else: await btn.tap()
        await pg.wait_for_timeout(300)
        S="()=>({group:document.querySelectorAll('[role=group] button').length,input:!!document.querySelector('#trade-card')})"
        s300=await pg.evaluate(S); a300=await pg.evaluate(ACTIVE)
        await pg.wait_for_timeout(1000)
        s1=await pg.evaluate(S); a1=await pg.evaluate(ACTIVE)
        await pg.screenshot(path=f'{SH}/{tag}-change-1s_{w}_{lang}.png')
        picked=None
        if s1['input']:
            if mode=='mouse': await pg.click('#trade-card')
            else: await pg.tap('#trade-card')
            await pg.keyboard.type('极光'); await pg.wait_for_selector('[role=option]')
            opt=pg.locator('[role=option]').first
            if mode=='mouse': await opt.click()
            else: await opt.tap()
            await pg.wait_for_timeout(500)
            picked=await pg.evaluate(ACTIVE); picked['group']=await pg.locator('[role=group] button').count()
        ok=(pre['tag']=='BODY' and has_group==1 and s300['group']==0 and s300['input'] and a300['id']=='trade-card' and s1['group']==0 and s1['input'] and a1['id']=='trade-card' and a1['fv'] and picked is not None and picked['tag']=='BUTTON' and picked['text']==CHANGE[lang] and picked['group']==1)
        res.append(dict(w=w,lang=lang,mode=mode,prefill_active=pre['tag'],after300=dict(s=s300,active=a300['id']),after1s=dict(s=s1,active=a1['id'],fv=a1['fv']),repick=picked,ok=ok,unmocked=rec['unmocked'],writes=rec['writes']))
        await ctx.close()
    return res
async def main():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b=await p.chromium.launch()
        R['after']=await run(b,HEAD,'after')
        await b.close()
asyncio.run(main())
json.dump(R,open(D+'/part3-v2.json','w'),ensure_ascii=False,indent=1)
for k in ('after',):
    print(k,[x['ok'] for x in R[k]])
    for x in R[k]: print(' ',json.dumps({a:x[a] for a in ('w','lang','mode','after300','after1s','repick','unmocked','writes')},ensure_ascii=False))
