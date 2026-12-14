
import asyncio, json, os, sys, re
sys.path.insert(0, '/workspace/hr-training/kit'); import shot
from PIL import Image, ImageChops
OUT='/workspace/ch259-evidence/v15/regress'; os.makedirs(OUT+'/shots', exist_ok=True); os.makedirs(OUT+'/px', exist_ok=True)
HEAD='http://127.0.0.1:5259'; MAIN='http://127.0.0.1:5260'
AXE=shot.find_axe()
USER={"id":"u1","username":"alice_qa","role":"user"}
BANNED={**USER,"bannedAt":"2026-12-01T00:00:00.000Z"}
CARD={"id":"c1","slug":"aurora-knight","name":"极光骑士","rarity":"rare","imageUrl":None,"seriesSlug":"starter","seriesTitle":"启程","parallelName":None,"isParallel":False}
def me(u): return {"id":u["id"],"email":"qa@cardhub.test","username":u["username"],"role":"user","passwordChangeRecommended":False,"bannedAt":u.get("bannedAt")}
def fx_for(u):
    fx={"notifications.unreadCount":{"count":0},"cards.search":{"results":[CARD]},"cards.bySlug":CARD}
    fx["auth.me"]=me(u) if u else {"__err":True}
    return fx
VPS={1440:dict(viewport={'width':1440,'height':900}),375:dict(viewport={'width':375,'height':812},device_scale_factor=2,is_mobile=True,has_touch=True)}
LOC={'zh':'zh-CN','en':'en-US'}
CHANGE={'zh':'更换','en':'Change'}
TITLE={'zh':'发布交易意向','en':'Publish a listing'}
STATES={'loggedin':USER,'banned':BANNED,'anon':None}
async def new_page(b, base, w, lang, state='loggedin', theme='light', path='/trade/new', log=None, touch=None):
    print('open',base[-4:],w,lang,state,theme,flush=True)
    u=STATES[state]; kw=dict(VPS[w], bypass_csp=True, reduced_motion='reduce')
    ctx=await b.new_context(**kw)
    init="localStorage.setItem('cardhub:locale','"+LOC[lang]+"');localStorage.setItem('cardhub:theme','"+theme+"');"
    if u: init+="localStorage.setItem('cardhub:session',"+json.dumps(json.dumps({"token":"fake.jwt.token","user":u}))+");"
    await ctx.add_init_script(init)
    fx=fx_for(u)
    rec={'unmocked':[],'writes':[]}
    async def handle(route,*_):
        from urllib.parse import urlparse, unquote
        req=route.request
        if req.method not in ('GET','HEAD'): rec['writes'].append(req.method+' '+req.url)
        procs=unquote(urlparse(req.url).path.split('/trpc/')[1]).split(',')
        body=[]; st=200
        for pr in procs:
            v=fx.get(pr)
            if v is None: rec['unmocked'].append(pr); v={"__err":True}
            if v.get('__err'): body.append({"error":{"message":"x","code":-32001,"data":{"code":"UNAUTHORIZED","httpStatus":401}}}); st=401 if len(procs)==1 else 200
            else: body.append({"result":{"data":v}})
        await route.fulfill(status=st,content_type='application/json',body=json.dumps(body))
    await ctx.route('**/trpc/**',handle)
    async def other(route,*_):
        req=route.request
        if req.method not in ('GET','HEAD','OPTIONS'): rec['writes'].append(req.method+' '+req.url)
        await route.continue_()
    pg=await ctx.new_page()
    await pg.goto(base+path); await pg.wait_for_selector('main', state='attached', timeout=20000); await pg.wait_for_timeout(1500)
    return ctx,pg,rec
ACTIVE="()=>{const a=document.activeElement;return {tag:a.tagName,id:a.id,text:(a.textContent||'').trim().slice(0,20),fv:a.matches(':focus-visible'),pointer:a.hasAttribute('data-pointer'),shadow:getComputedStyle(a).boxShadow}}"
def ring(shadow):
    if not shadow or shadow=='none': return False
    for layer in re.split(r',\s*(?![^()]*\))', shadow):
        nums=[float(x) for x in re.findall(r'(-?\d+(?:\.\d+)?)px', layer)]
        if len(nums)>=4 and nums[3]>0 and 'rgba(0, 0, 0, 0)' not in layer.split(' ')[0]: return True
    return False
async def pick_kbd(pg):
    await pg.evaluate("document.querySelector('#trade-card').focus({preventScroll:true})")
    await pg.keyboard.type('极光'); await pg.wait_for_selector('[role=option]'); await pg.wait_for_timeout(300)
    if not await pg.evaluate("document.activeElement.getAttribute('aria-activedescendant')"): await pg.keyboard.press('ArrowDown')
    await pg.keyboard.press('Enter'); await pg.wait_for_timeout(400)
async def tab_to_picker(pg):
    for i in range(60):
        if await pg.evaluate("document.activeElement.id==='trade-card'"): return i
        await pg.keyboard.press('Tab')
    return -1
R={}
async def main():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b=await p.chromium.launch()
        # 259-2/3/4: h1 + axe + pixel (head vs main)
        R['h1']=[]; R['axe']=[]; R['px']=[]; R['h1style']=None
        for state in STATES:
            for w in (1440,375):
                for lang in ('zh','en'):
                    for theme in ('light','dark'):
                        imgs={}
                        for tag,base in (('head',HEAD),('main',MAIN)):
                            ctx,pg,rec=await new_page(b,base,w,lang,state,theme)
                            dark=await pg.evaluate("document.documentElement.classList.contains('dark')")
                            f=f"{OUT}/px/{tag}_{state}_{w}_{lang}_{theme}.png"
                            await pg.screenshot(path=f, full_page=True); imgs[tag]=f
                            if tag=='head' and theme=='light':
                                hs=await pg.evaluate("()=>[...document.querySelectorAll('h1')].map(h=>({text:h.textContent,cls:h.className}))")
                                lang_attr=await pg.evaluate("document.documentElement.lang")
                                R['h1'].append(dict(state=state,w=w,lang=lang,h1=hs,n=len(hs),h3=await pg.evaluate("document.querySelectorAll('h2,h3,h4').length"),lang_attr=lang_attr,ok=(len(hs)==1 and hs[0]['text']==TITLE[lang]),unmocked=rec['unmocked'],writes=rec['writes']))
                                if state=='loggedin' and w==1440 and lang=='zh':
                                    R['h1style']=await pg.evaluate("()=>{const c=getComputedStyle(document.querySelector('h1'));return [c.fontSize,c.lineHeight,c.fontWeight,c.letterSpacing,c.color]}")
                            if theme=='light':
                                await pg.add_script_tag(path=AXE)
                                ax=await pg.evaluate("async()=>(await axe.run(document)).violations.map(v=>v.id+':'+v.nodes.length)")
                                R['axe'].append(dict(tag=tag,state=state,w=w,lang=lang,violations=sorted(ax)))
                            R.setdefault('dark_ok',[]).append((tag,state,w,lang,theme,dark)) if (theme=='dark' and not dark) else None
                            await ctx.close()
                        a=Image.open(imgs['head']).convert('RGB'); m=Image.open(imgs['main']).convert('RGB')
                        same_size=a.size==m.size
                        bbox=ImageChops.difference(a,m).getbbox() if same_size else 'size-differs'
                        R['px'].append(dict(state=state,w=w,lang=lang,theme=theme,size=a.size,main_size=m.size,identical=(same_size and bbox is None),bbox=bbox))
        json.dump(R,open(OUT+'/part1.json','w'),ensure_ascii=False,indent=1)
        await b.close()
asyncio.run(main())
n=len(R['px']); idn=sum(1 for x in R['px'] if x['identical'])
print('pixel identical',idn,'/',n); [print('DIFF',x) for x in R['px'] if not x['identical']]
print('h1style',R['h1style']); print('h1 bad',[x for x in R['h1'] if not x['ok'] or x['h3'] or x['unmocked'] or x['writes']])
print('dark not applied',R.get('dark_ok'))
from collections import defaultdict
d=defaultdict(dict)
for a in R['axe']: d[(a['state'],a['w'],a['lang'])][a['tag']]=a['violations']
for k,v in d.items(): print(k,'HEAD',v['head'],'MAIN',v['main'])
