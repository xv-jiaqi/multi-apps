
import asyncio, json, sys
D='/workspace/ch259-evidence/v15b/regress'
exec(open(D+'/part1.py').read().split('R={}')[0])
SH=OUT+'/shots'
BASE=sys.argv[1]; TAG=sys.argv[2]
CARDS={'aurora-knight':dict(CARD),'frost-mage':{**CARD,'id':'c2','slug':'frost-mage','name':'霜法师'}}
async def mk(b,w,lang):
    ctx=await b.new_context(**VPS[w], bypass_csp=True, reduced_motion='reduce')
    init="localStorage.setItem('cardhub:locale','"+LOC[lang]+"');localStorage.setItem('cardhub:theme','light');localStorage.setItem('cardhub:session',"+json.dumps(json.dumps({"token":"fake.jwt.token","user":USER}))+");"
    await ctx.add_init_script(init)
    rec={'unmocked':[],'writes':[]}
    async def handle(route,*_):
        from urllib.parse import urlparse, unquote, parse_qs
        req=route.request
        if req.method not in ('GET','HEAD'): rec['writes'].append(req.method+' '+req.url)
        u=urlparse(req.url); procs=unquote(u.path.split('/trpc/')[1]).split(',')
        inp=json.loads(parse_qs(u.query).get('input',['{}'])[0] or '{}')
        body=[]
        for i,pr in enumerate(procs):
            if pr=='cards.bySlug':
                slug=(inp.get(str(i)) or {}).get('slug')
                v=CARDS.get(slug)
                if v is None: rec['unmocked'].append(pr+':'+str(slug)); body.append({"error":{"message":"x","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404}}}); continue
            else:
                v={"notifications.unreadCount":{"count":0},"cards.search":{"results":list(CARDS.values())},"auth.me":me(USER)}.get(pr)
            if v is None: rec['unmocked'].append(pr); body.append({"error":{"message":"x","code":-32001,"data":{"code":"UNAUTHORIZED","httpStatus":401}}}); continue
            body.append({"result":{"data":v}})
        await route.fulfill(status=200,content_type='application/json',body=json.dumps(body))
    await ctx.route('**/trpc/**',handle)
    pg=await ctx.new_page()
    return ctx,pg,rec
SNAP="()=>({url:location.search,group:document.querySelectorAll('[role=group] button').length,name:(document.querySelector('#trade-card-selected')||{}).textContent||null,input:!!document.querySelector('#trade-card'),active:document.activeElement.id||document.activeElement.tagName,fv:document.activeElement.matches(':focus-visible'),key:(history.state||{}).key,idx:(history.state||{}).idx})"
async def push(pg, slug, key, idx):
    await pg.evaluate("([slug,key,idx])=>{const st={usr:null,key,idx};history.pushState(st,'','/trade/new?cardSlug='+slug);dispatchEvent(new PopStateEvent('popstate',{state:st}))}",[slug,key,idx])
async def click_change(pg, mode):
    btn=pg.locator('[role=group] button')
    if mode=='mouse': await btn.click()
    else: await btn.tap()
async def settle(pg): await pg.wait_for_timeout(400)
async def scenario(b,w,lang,mode,first_change,tag):
    ctx,pg,rec=await mk(b,w,lang)
    await pg.goto(BASE+'/trade/new?cardSlug=aurora-knight'); await pg.wait_for_selector('main',state='attached'); await pg.wait_for_timeout(1500)
    steps={}
    steps['A0']=await pg.evaluate(SNAP)
    if first_change:
        await click_change(pg,mode); await settle(pg); steps['A0-change']=await pg.evaluate(SNAP)
    await push(pg,'frost-mage','kB',1); await pg.wait_for_timeout(1000); steps['B']=await pg.evaluate(SNAP)
    await pg.go_back(); await pg.wait_for_timeout(1000); steps['A-back']=await pg.evaluate(SNAP)
    if steps['A-back']['group']==1:
        await click_change(pg,mode); await settle(pg); steps['A-back-change-300']=await pg.evaluate(SNAP)
        await pg.wait_for_timeout(1000); steps['A-back-change-1s']=await pg.evaluate(SNAP)
        await pg.screenshot(path=f'{SH}/{tag}-hist-back_{w}_{lang}.png')
    await pg.go_forward(); await pg.wait_for_timeout(1000); steps['B-fwd']=await pg.evaluate(SNAP)
    if steps['B-fwd']['group']==1:
        await click_change(pg,mode); await settle(pg); steps['B-fwd-change-300']=await pg.evaluate(SNAP)
        await pg.wait_for_timeout(1000); steps['B-fwd-change-1s']=await pg.evaluate(SNAP)
        await pg.screenshot(path=f'{SH}/{tag}-hist-fwd_{w}_{lang}.png')
    ok_back=steps.get('A-back-change-1s',{}).get('input') is True and steps['A-back-change-1s']['group']==0 and steps['A-back-change-1s']['active']=='trade-card' and steps['A-back-change-1s']['fv']
    ok_fwd=steps.get('B-fwd-change-1s',{}).get('input') is True and steps['B-fwd-change-1s']['group']==0 and steps['B-fwd-change-1s']['active']=='trade-card' and steps['B-fwd-change-1s']['fv']
    r=dict(w=w,lang=lang,mode=mode,first_change=first_change,ok_back=bool(ok_back),ok_fwd=bool(ok_fwd),steps=steps,unmocked=rec['unmocked'],writes=rec['writes'])
    await ctx.close(); return r
async def main():
    from playwright.async_api import async_playwright
    out=[]
    async with async_playwright() as p:
        b=await p.chromium.launch()
        for (w,lang,mode) in ((1440,'zh','mouse'),(1440,'en','mouse'),(375,'zh','touch'),(375,'en','touch')):
            for fc in (False,True):
                out.append(await scenario(b,w,lang,mode,fc,TAG))
        await b.close()
    json.dump(out,open(f'{D}/part4-{TAG}.json','w'),ensure_ascii=False,indent=1)
    for r in out:
        print(r['w'],r['lang'],r['mode'],'first_change' if r['first_change'] else 'plain','back_ok',r['ok_back'],'fwd_ok',r['ok_fwd'],'unmocked',r['unmocked'],'writes',r['writes'])
    return out
out=asyncio.run(main())
if len(sys.argv)>3:
    for r in out[:2]: print(json.dumps(r['steps'],ensure_ascii=False))
