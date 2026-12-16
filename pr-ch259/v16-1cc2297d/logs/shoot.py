
import asyncio, json, os, sys
sys.path.insert(0, '/workspace/hr-training/kit'); import shot
from PIL import Image, ImageChops
OUT='/workspace/ch259-evidence/v16'; SH=OUT+'/shots'; os.makedirs(SH, exist_ok=True); os.makedirs(OUT+'/px', exist_ok=True)
HEAD='http://127.0.0.1:5261'; V15='http://127.0.0.1:5262'
AXE=shot.find_axe()
USER={"id":"u1","username":"alice_qa","role":"user"}
BANNED={**USER,"bannedAt":"2026-12-01T00:00:00.000Z"}
CARD={"id":"c1","slug":"aurora-knight","name":"极光骑士","rarity":"rare","imageUrl":None,"seriesSlug":"starter","seriesTitle":"启程","parallelName":None,"isParallel":False}
FROST={**CARD,"id":"c2","slug":"frost-mage","name":"霜法师"}
CARDS={'aurora-knight':CARD,'frost-mage':FROST}
def me(u): return {"id":u["id"],"email":"qa@cardhub.test","username":u["username"],"role":"user","passwordChangeRecommended":False,"bannedAt":u.get("bannedAt")}
VPS={1440:dict(viewport={'width':1440,'height':900}),375:dict(viewport={'width':375,'height':812},device_scale_factor=2,is_mobile=True,has_touch=True)}
LOC={'zh':'zh-CN','en':'en-US'}
T={'zh':dict(title='发布交易意向',change='更换',sel='已选择 ',card='卡牌',kind='意向类型',sell='想出（卖）',buy='想求（买）',menu=None),
   'en':dict(title='Publish a listing',change='Change',sel='Selected ',card='Card',kind='Listing type',sell='Selling',buy='Buying',menu=None)}
STATES={'loggedin':USER,'banned':BANNED,'anon':None}
WRITES=[]; UNMOCKED=set()
async def page_for(b, base, w, lang, state='loggedin', path='/trade/new'):
    u=STATES[state]
    ctx=await b.new_context(**VPS[w], bypass_csp=True, reduced_motion='reduce')
    init="localStorage.setItem('cardhub:locale','"+LOC[lang]+"');localStorage.setItem('cardhub:theme','light');"
    if u: init+="localStorage.setItem('cardhub:session',"+json.dumps(json.dumps({"token":"fake.jwt.token","user":u}))+");"
    await ctx.add_init_script(init)
    async def handle(route,*_):
        from urllib.parse import urlparse, unquote, parse_qs
        req=route.request; uu=urlparse(req.url)
        procs=unquote(uu.path.split('/trpc/')[1]).split(',')
        if req.method not in ('GET','HEAD'):
            WRITES.append(req.method+' '+','.join(procs))
            await route.fulfill(status=500,content_type='application/json',body='[]'); return
        inp=json.loads(parse_qs(uu.query).get('input',['{}'])[0] or '{}')
        body=[]; st=200
        for i,pr in enumerate(procs):
            if pr=='cards.bySlug':
                slug=(inp.get(str(i)) or {}).get('slug')
                if slug=='slow-card':
                    await asyncio.sleep(3600)
                if slug in CARDS: body.append({"result":{"data":CARDS[slug]}})
                else: body.append({"error":{"message":"boom","code":-32603,"data":{"code":"INTERNAL_SERVER_ERROR","httpStatus":500}}}); st=500
                continue
            v={"notifications.unreadCount":{"count":0},"cards.search":{"results":[CARD,FROST]},"auth.me":me(u) if u else None}.get(pr)
            if v is None:
                UNMOCKED.add(pr); body.append({"error":{"message":"x","code":-32001,"data":{"code":"UNAUTHORIZED","httpStatus":401}}}); continue
            body.append({"result":{"data":v}})
        try: await route.fulfill(status=st if len(procs)==1 else 200,content_type='application/json',body=json.dumps(body))
        except Exception: pass
    await ctx.route('**/trpc/**',handle)
    pg=await ctx.new_page()
    await pg.goto(base+path); await pg.wait_for_selector('main',state='attached'); await pg.wait_for_timeout(1200)
    return ctx,pg
STATUS="()=>[...document.querySelectorAll('[role=status]')].map(e=>({text:e.textContent,cls:e.className,inBusy:!!e.closest('[aria-busy=true]')}))"
ACTIVE="()=>{const a=document.activeElement;return a.id||(a.tagName+':'+(a.textContent||'').trim().slice(0,16))}"
async def axe(pg):
    await pg.add_script_tag(path=AXE)
    return sorted(await pg.evaluate("async()=>(await axe.run(document)).violations.map(v=>v.id+':'+v.nodes.length)"))
async def ax_status(pg):
    cdp=await pg.context.new_cdp_session(pg); await cdp.send('Accessibility.enable')
    tree=await cdp.send('Accessibility.getFullAXTree')
    out=[]
    ids={n['nodeId']:n for n in tree['nodes']}
    for n in tree['nodes']:
        if n.get('role',{}).get('value')=='status':
            texts=[]
            def walk(x):
                for c in x.get('childIds',[]):
                    cn=ids.get(c)
                    if cn:
                        if cn.get('role',{}).get('value') in ('StaticText','text'): texts.append(cn.get('name',{}).get('value'))
                        walk(cn)
            walk(n)
            props={p['name']:p['value'].get('value') for p in n.get('properties',[])}
            out.append({'role':'status','live':props.get('live'),'text':''.join(t or '' for t in texts)})
    return out
async def pick_kbd(pg, lang, query):
    await pg.focus('#trade-card'); await pg.keyboard.type(query); await pg.wait_for_selector('[role=option]'); await pg.keyboard.press('ArrowDown'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(400)
async def pick_ptr(pg, name, query):
    await pg.locator('#trade-card').click(); await pg.keyboard.type(query); await pg.wait_for_selector('[role=option]')
    await pg.locator('[role=option]',has_text=name).first.click(); await pg.wait_for_timeout(400)
R={}
async def main():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b=await p.chromium.launch()
        R['anon']=[];R['status']=[];R['radio']=[];R['lang']=[];R['px']=[];R['axe']=[]
        for w in (1440,375):
            for lang in ('zh','en'):
                t=T[lang]
                # 259-33 signed-out h1
                ctx,pg=await page_for(b,HEAD,w,lang,'anon')
                m=await pg.evaluate("""()=>{const hs=[...document.querySelectorAll('h1')];const h=hs[0];const cs=getComputedStyle(h);const r=h.getBoundingClientRect();const bc=document.querySelector('nav[aria-label]');const box=document.querySelector('p.border-dashed');return {count:hs.length,text:h.textContent,cls:h.className,font:cs.fontSize,weight:cs.fontWeight,lh:cs.lineHeight,height:r.height,top:r.top,bcBottom:bc?bc.getBoundingClientRect().bottom:null,boxTop:box?box.getBoundingClientRect().top:null,allHeadings:[...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(e=>e.tagName+':'+e.textContent.trim().slice(0,20))}}""")
                await pg.screenshot(path=f'{SH}/anon-h1_{w}_{lang}.png')
                ax=await axe(pg)
                m.update(w=w,lang=lang,axe=ax,ok=(m['count']==1 and m['text']==t['title'] and 'sr-only' not in m['cls'] and m['font']=='24px' and m['weight']=='600' and m['height']<=33 and m['bcBottom']<=m['top'] and m['top']<m['boxTop'] and not any(a.startswith('page-has-heading-one') for a in ax)))
                R['anon'].append(m); await ctx.close()
                # 259-34 announcements (keyboard + pointer), empty / picked shots, AX status
                ctx,pg=await page_for(b,HEAD,w,lang)
                s0=await pg.evaluate(STATUS); await pg.screenshot(path=f'{SH}/empty_{w}_{lang}.png')
                await pg.evaluate("()=>{window.__sw=[];const s=[...document.querySelectorAll('[role=status]')].find(e=>!e.closest('[aria-busy=true]'));new MutationObserver(()=>window.__sw.push(s.textContent)).observe(s,{subtree:true,childList:true,characterData:true})}")
                await pick_kbd(pg,lang,'极光')
                s1=await pg.evaluate(STATUS); a1=await pg.evaluate(ACTIVE); ax1=await ax_status(pg)
                await pg.screenshot(path=f'{SH}/picked-kbd_{w}_{lang}.png')
                axp=await axe(pg)
                await pg.get_by_role('button',name=t['change'],exact=True).click(); await pg.wait_for_timeout(300); s2=await pg.evaluate(STATUS)
                await pick_ptr(pg,'霜法师','霜'); s3=await pg.evaluate(STATUS); a3=await pg.evaluate(ACTIVE)
                await pg.screenshot(path=f'{SH}/picked-pointer_{w}_{lang}.png')
                await pg.get_by_role('button',name=t['change'],exact=True).click(); await pg.wait_for_timeout(300)
                await pick_ptr(pg,'霜法师','霜'); s4=await pg.evaluate(STATUS); sw=await pg.evaluate("window.__sw")
                pick=lambda s:[x['text'] for x in s if not x['inBusy']]
                R['status'].append(dict(w=w,lang=lang,empty=s0,kbd=pick(s1),kbd_active=a1,ax_after_kbd=ax1,axe_picked=axp,after_change=pick(s2),pointer=pick(s3),pointer_active=a3,same_again=pick(s4),mutations=sw,
                    ok=(pick(s0)==[''] and pick(s1)==[t['sel']+'极光骑士'] and a1.endswith(t['change']) and pick(s2)==[''] and pick(s3)==[t['sel']+'霜法师'] and pick(s4)==[t['sel']+'霜法师'] and all('sr-only' in x['cls'] for x in s1 if not x['inBusy']))))
                await ctx.close()
                # prefill / loading / 500: status stays empty
                for name,path in (('prefill','/trade/new?cardSlug=aurora-knight'),('loading','/trade/new?cardSlug=slow-card'),('error500','/trade/new?cardSlug=broken-card')):
                    ctx,pg=await page_for(b,HEAD,w,lang,path=path)
                    st=await pg.evaluate(STATUS); await pg.screenshot(path=f'{SH}/{name}_{w}_{lang}.png')
                    R['status'].append(dict(w=w,lang=lang,state=name,statuses=st,ok=all(x['text']=='' for x in st if not x['inBusy'])))
                    await ctx.close()
                # pixel compare with v1.5 (#353 bf78737d): empty, prefill, loading, error500, picked (pointer)
                for name,path in (('empty','/trade/new'),('prefill','/trade/new?cardSlug=aurora-knight'),('loading','/trade/new?cardSlug=slow-card'),('error500','/trade/new?cardSlug=broken-card'),('picked','/trade/new')):
                    files=[]
                    for tag,base in (('v16',HEAD),('v15',V15)):
                        ctx,pg=await page_for(b,base,w,lang,path=path)
                        if name=='picked': await pick_ptr(pg,'霜法师','霜'); await pg.locator('h1').click(); await pg.wait_for_timeout(200)
                        f=f'{OUT}/px/{name}_{w}_{lang}_{tag}.png'; await pg.screenshot(path=f,full_page=True); files.append(f); await ctx.close()
                    a,bb=Image.open(files[0]).convert('RGB'),Image.open(files[1]).convert('RGB')
                    R['px'].append(dict(w=w,lang=lang,state=name,size=[a.size,bb.size],diff_bbox=(ImageChops.difference(a,bb).getbbox() if a.size==bb.size else 'size-differs')))
            # 259-31 language switch, three states, header and footer button
            for state in ('loggedin','anon','banned'):
                for via in ('header','footer'):
                    ctx,pg=await page_for(b,HEAD,w,'zh',state)
                    seq=[]
                    for _ in range(2):
                        if via=='footer':
                            btn=pg.locator('footer button',has_text='English').or_(pg.locator('footer button',has_text='中文'))
                            await btn.first.click()
                        else:
                            vis=pg.locator('header button[aria-label*="切换到英文"]:visible, header button[aria-label*="Switch to Chinese"]:visible, [role=dialog] button[aria-label*="切换到英文"]:visible, [role=dialog] button[aria-label*="Switch to Chinese"]:visible')
                            if await vis.count()==0:
                                await pg.locator('header button[aria-label="打开导航菜单"], header button[aria-label="Open navigation menu"]').first.click(); await pg.wait_for_timeout(300)
                                vis=pg.locator('button[aria-label*="切换到英文"]:visible, button[aria-label*="Switch to Chinese"]:visible')
                            await vis.first.click()
                            pass
                        await pg.wait_for_timeout(300)
                        seq.append(await pg.evaluate("()=>({lang:document.documentElement.lang,h1:document.querySelector('h1')?.textContent,url:location.pathname})"))
                    R['lang'].append(dict(w=w,state=state,via=via,seq=seq,ok=(seq[0]['lang']=='en-US' and seq[0]['h1']=='Publish a listing' and seq[1]['lang']=='zh-CN' and seq[1]['h1']=='发布交易意向' and all(s['url']=='/trade/new' for s in seq))))
                    if state=='anon' and via=='header': await pg.screenshot(path=f'{SH}/lang-switched-back-zh_{w}.png')
                    await ctx.close()
        await b.close()
    R['writes']=WRITES; R['unmocked']=sorted(UNMOCKED)
    json.dump(R,open(OUT+'/results.json','w'),ensure_ascii=False,indent=1)
    for k in ('anon','status','lang'):
        print(k, sum(1 for x in R[k] if x['ok']),'/',len(R[k]), [ (x.get('w'),x.get('lang'),x.get('state'),x.get('via')) for x in R[k] if not x['ok']])
    print('px', [(x['w'],x['lang'],x['state'],x['diff_bbox']) for x in R['px']])
    print('writes',WRITES,'unmocked',R['unmocked'])
asyncio.run(main())
