
import asyncio, json, sys
D='/workspace/ch259-evidence/v15b/regress'
exec(open(D+'/part1.py').read().split('R={}')[0])
SH=OUT+'/shots'
BASE='http://127.0.0.1:5259'
CARDS={'aurora-knight':dict(CARD),'frost-mage':{**CARD,'id':'c2','slug':'frost-mage','name':'霜法师'},'broken-card':{**CARD,'id':'c3','slug':'broken-card'}}
T={'zh':{'404':'找不到这张卡牌，请重新选择','500':'卡牌加载失败，服务暂时没有响应','retry':'重试','retrying':'重试中…','change':'更换','pick':'请选择一张卡牌','btn':'发布意向'},
   'en':{'404':"Couldn't find that card. Pick another one.",'500':"Couldn't load this card. The service isn't responding.",'retry':'Retry','retrying':'Retrying…','change':'Change','pick':'Pick a card','btn':'Publish'}}
class Env:
    def __init__(s):
        s.mode={'aurora-knight':'ok','frost-mage':'ok','missing-card':'404','broken-card':'500'}
        s.gates={}; s.after={}; s.count={}; s.writes=[]; s.unmocked=[]
async def mk(b,w,lang,env):
    ctx=await b.new_context(**VPS[w], bypass_csp=True, reduced_motion='reduce')
    init="localStorage.setItem('cardhub:locale','"+LOC[lang]+"');localStorage.setItem('cardhub:theme','light');localStorage.setItem('cardhub:session',"+json.dumps(json.dumps({"token":"fake.jwt.token","user":USER}))+");"
    await ctx.add_init_script(init)
    async def handle(route,*_):
        from urllib.parse import urlparse, unquote, parse_qs
        req=route.request
        u=urlparse(req.url); procs=unquote(u.path.split('/trpc/')[1]).split(',')
        if req.method not in ('GET','HEAD'):
            env.writes.append(req.method+' '+','.join(procs))
            await route.fulfill(status=500,content_type='application/json',body=json.dumps([{"error":{"message":"blocked","code":-32603,"data":{"code":"INTERNAL_SERVER_ERROR","httpStatus":500}}}])); return
        inp=json.loads(parse_qs(u.query).get('input',['{}'])[0] or '{}')
        body=[]; st=200
        for i,pr in enumerate(procs):
            if pr=='cards.bySlug':
                slug=(inp.get(str(i)) or {}).get('slug'); env.count[slug]=env.count.get(slug,0)+1
                mode=env.mode.get(slug,'404')
                if mode=='hang':
                    await env.gates[slug].wait(); mode=env.after[slug]
                if mode=='ok': body.append({"result":{"data":CARDS.get(slug,CARD)}})
                elif mode=='404': body.append({"error":{"message":"not found","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404}}}); st=404
                else: body.append({"error":{"message":"boom","code":-32603,"data":{"code":"INTERNAL_SERVER_ERROR","httpStatus":500}}}); st=500
                continue
            v={"notifications.unreadCount":{"count":0},"cards.search":{"results":list(CARDS.values())[:2]},"auth.me":me(USER)}.get(pr)
            if v is None: env.unmocked.append(pr); body.append({"error":{"message":"x","code":-32001,"data":{"code":"UNAUTHORIZED","httpStatus":401}}}); continue
            body.append({"result":{"data":v}})
        await route.fulfill(status=st if len(procs)==1 else 200,content_type='application/json',body=json.dumps(body))
    await ctx.route('**/trpc/**',handle)
    pg=await ctx.new_page(); return ctx,pg
async def open_page(b,w,lang,env,slug='aurora-knight'):
    ctx,pg=await mk(b,w,lang,env)
    await pg.goto(BASE+('/trade/new?cardSlug='+slug if slug else '/trade/new')); await pg.wait_for_selector('main',state='attached'); await pg.wait_for_timeout(1200)
    await pg.evaluate("""()=>{window.__log=[];const rec=(t)=>window.__log.push({t,a:document.body.innerText.includes('极光骑士'),g:document.querySelectorAll('[role=group] button').length});new MutationObserver(()=>rec('m')).observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true});const loop=()=>{rec('f');requestAnimationFrame(loop)};requestAnimationFrame(loop)}""")
    return ctx,pg
SNAP="""()=>{const a=document.activeElement;const alerts=[...document.querySelectorAll('[role=alert]')].map(e=>e.textContent.trim());const rb=[...document.querySelectorAll('button')].find(b=>['重试','重试中…','Retry','Retrying…'].includes(b.textContent.trim()));return {url:location.search,group:document.querySelectorAll('[role=group] button').length,name:(document.querySelector('#trade-card-selected')||{}).textContent||null,input:!!document.querySelector('#trade-card'),active:a.id||a.tagName+':'+(a.textContent||'').trim().slice(0,12),alerts,retry:rb?{text:rb.textContent.trim(),aria_disabled:rb.getAttribute('aria-disabled'),aria_busy:rb.getAttribute('aria-busy'),disabled:rb.disabled,h:rb.getBoundingClientRect().height}:null,skeleton:document.querySelectorAll('[aria-busy=true]:not(button)').length,status:document.querySelectorAll('[role=status]').length,price:(document.querySelector('#trade-price')||{}).value,overflow:document.documentElement.scrollWidth>innerWidth,aria_invalid:(document.querySelector('#trade-card')||{getAttribute(){return null}}).getAttribute('aria-invalid'),desc:(document.querySelector('#trade-card')||{getAttribute(){return null}}).getAttribute('aria-describedby')}}"""
async def push(pg, slug, key, idx):
    await pg.evaluate("([slug,key,idx])=>{window.__log.length=0;const st={usr:null,key,idx};history.pushState(st,'','/trade/new'+(slug?'?cardSlug='+slug:''));dispatchEvent(new PopStateEvent('popstate',{state:st}))}",[slug,key,idx])
async def axe(pg):
    await pg.add_script_tag(path=AXE)
    return sorted(await pg.evaluate("async()=>(await axe.run(document)).violations.map(v=>v.id+':'+v.nodes.length)"))
async def axname(cdp, selector):
    doc=await cdp.send('DOM.getDocument',{'depth':0})
    q=await cdp.send('DOM.querySelector',{'nodeId':doc['root']['nodeId'],'selector':selector})
    t=await cdp.send('Accessibility.getPartialAXTree',{'nodeId':q['nodeId'],'fetchRelatives':False})
    n=t['nodes'][0]; return {'role':n.get('role',{}).get('value'),'name':n.get('name',{}).get('value'),'description':n.get('description',{}).get('value')}
CONTRAST="""()=>{const c=document.createElement('canvas');c.width=c.height=1;const x=c.getContext('2d',{willReadFrequently:true});const rgb=(col)=>{x.clearRect(0,0,1,1);x.fillStyle='#000';x.fillStyle=col;x.fillRect(0,0,1,1);const d=x.getImageData(0,0,1,1).data;return [d[0],d[1],d[2]]};const lum=([r,g,b])=>{const f=v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)};return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b)};const ratio=(a,b)=>{const l1=lum(a),l2=lum(b);return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05)};const span=document.querySelector('[role=alert]');const bar=span.parentElement;const fg=rgb(getComputedStyle(span).color);const barbg=rgb(getComputedStyle(bar).backgroundColor);const page=[0xf6,0xf6,0xf6];return {fg,barbg,vs_bar:ratio(fg,barbg),vs_page:ratio(fg,page)}}"""
R={}
async def main():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b=await p.chromium.launch()
        R['s15']=[];R['s17']=[];R['s20']=[];R['s21']=[];R['s22']=[];R['s22m']=[];R['kbd']=[]
        for (w,lang) in ((1440,'zh'),(1440,'en'),(375,'zh'),(375,'en')):
            t=T[lang]; env=Env()
            # 259-15 (item 22) direct entry
            ctx,pg=await open_page(b,w,lang,env)
            a0=await pg.evaluate(SNAP)
            await pg.get_by_role('button',name=t['change'],exact=True).click(); await pg.wait_for_timeout(300); a1=await pg.evaluate(SNAP)
            await pg.wait_for_timeout(1000); a2=await pg.evaluate(SNAP)
            await pg.fill('#trade-card','霜'); await pg.wait_for_selector('[role=option]'); await pg.locator('[role=option]',has_text='霜法师').first.click(); await pg.wait_for_timeout(400); a3=await pg.evaluate(SNAP)
            R['s15'].append(dict(w=w,lang=lang,start=a0,after300=a1,after1s=a2,repick=a3,ok=(a0['group']==1 and a1['input'] and a1['group']==0 and a1['active']=='trade-card' and a2['input'] and a2['active']=='trade-card' and a3['group']==1 and a3['name']=='霜法师')))
            await ctx.close()
            # 259-17/18/19: A ok -> B 404 -> back -> forward
            ctx,pg=await open_page(b,w,lang,env)
            await pg.fill('#trade-price','12')
            await push(pg,'missing-card','kB',1); await pg.wait_for_timeout(1200)
            s404=await pg.evaluate(SNAP); log=await pg.evaluate("window.__log"); await pg.screenshot(path=f'{SH}/v13-404_{w}_{lang}.png')
            ax404=await axe(pg)
            cdp=await ctx.new_cdp_session(pg); await cdp.send('Accessibility.enable'); await cdp.send('DOM.enable')
            axc=await axname(cdp,'#trade-card'); axa=await pg.evaluate("(()=>{const e=document.querySelector('#trade-card-prefill-error');return e?{role:e.getAttribute('role'),id:e.id}:null})()")
            # submit blocked
            await pg.fill('#trade-contact','微信 abc123'); await pg.click('button[type=submit]'); await pg.wait_for_timeout(500)
            sub=await pg.evaluate(SNAP); pick_text=await pg.evaluate("document.body.innerText.includes('"+t['pick']+"')"); btn_disabled=await pg.evaluate("document.querySelector('button[type=submit]').disabled")
            # usable: pick a card from 404 state then go back to compare later
            await pg.go_back(); await pg.wait_for_timeout(1000); sback=await pg.evaluate(SNAP)
            await pg.evaluate("window.__log.length=0;history.forward()")
            await pg.wait_for_timeout(1000); sfwd=await pg.evaluate(SNAP); logf=await pg.evaluate("window.__log")
            await pg.go_back(); await pg.wait_for_timeout(800)
            await pg.get_by_role('button',name=t['change'],exact=True).click(); await pg.wait_for_timeout(300); b1=await pg.evaluate(SNAP); await pg.wait_for_timeout(1000); b2=await pg.evaluate(SNAP)
            def noA(lg):
                # from the first DOM commit after navigation on, no mutation batch and no frame may show the previous card
                i=next((k for k,x in enumerate(lg) if x['t']=='m'),None)
                return i is not None and not any(x['a'] for x in lg[i:])
            ok17=(noA(log) and len(log)>0 and s404['group']==0 and s404['alerts']==[t['404']] and s404['retry'] is None and s404['price']=='12' and s404['input'] and axa=={'role':'alert','id':'trade-card-prefill-error'} and 'trade-card-prefill-error' in (s404['desc'] or '') and s404['aria_invalid'] in (None,'false') and ax404==[] and not s404['overflow'] and t['404'] in (axc['description'] or '') and env.writes==[] and pick_text and sub['active']=='trade-card' and not btn_disabled)
            ok18=(sback['group']==1 and sback['name']=='极光骑士' and t['404'] not in sback['alerts'] and b1['input'] and b1['group']==0 and b1['active']=='trade-card' and b2['input'] and b2['active']=='trade-card')
            ok19=(noA(logf) and len(logf)>0 and sfwd['group']==0 and sfwd['alerts']==[t['404']] )
            R['s17'].append(dict(w=w,lang=lang,ok17=bool(ok17),ok18=bool(ok18),ok19=bool(ok19),s404=s404,frames=len(log),frames_with_A=0 if not any(x['t']=='m' for x in log) else sum(1 for x in log[next(k for k,x in enumerate(log) if x['t']=='m'):] if x['a']),submit=sub,pick_text=pick_text,btn_disabled=btn_disabled,axe404=ax404,ax_desc=axc,alert=axa,back=sback,fwd=sfwd,fwd_frames=len(logf),fwd_frames_with_A=0 if not any(x['t']=='m' for x in logf) else sum(1 for x in logf[next(k for k,x in enumerate(logf) if x['t']=='m'):] if x['a']),change_after_back=[b1['active'],b2['active'],b2['input']],writes=env.writes,unmocked=env.unmocked))
            await ctx.close()
            # 259-20/21/22: 500
            env=Env()
            ctx,pg=await open_page(b,w,lang,env)
            await pg.fill('#trade-price','12')
            await push(pg,'broken-card','kC',1); await pg.wait_for_timeout(1200)
            s500=await pg.evaluate(SNAP); log=await pg.evaluate("window.__log"); await pg.screenshot(path=f'{SH}/v13-500_{w}_{lang}.png')
            ax500=await axe(pg); con=await pg.evaluate(CONTRAST)
            await pg.fill('#trade-contact','微信 abc123'); await pg.click('button[type=submit]'); await pg.wait_for_timeout(500); sub500=await pg.evaluate(SNAP)
            # 259-21 retry still failing
            env.gates['broken-card']=asyncio.Event(); env.mode['broken-card']='hang'; env.after['broken-card']='500'
            await pg.evaluate("window.__oldAlert=document.querySelector('[role=alert]')")
            await pg.get_by_role('button',name=t['retry'],exact=True).click(); await pg.wait_for_timeout(500)
            sr=await pg.evaluate(SNAP); await pg.screenshot(path=f'{SH}/v13-retrying_{w}_{lang}.png'); axr=await axe(pg)
            env.gates['broken-card'].set(); await pg.wait_for_timeout(800)
            sf=await pg.evaluate(SNAP); fresh=await pg.evaluate("({oldConnected:window.__oldAlert.isConnected,count:document.querySelectorAll('[role=alert]').length,btnFocused:document.activeElement.tagName==='BUTTON'&&['重试','Retry'].includes(document.activeElement.textContent.trim())})")
            ok20=(noA(log) and s500['group']==0 and s500['alerts']==[t['500']] and s500['retry'] is not None and s500['retry']['text']==t['retry'] and s500['retry']['h']>=24 and s500['input'] and s500['price']=='12' and ax500==[] and not s500['overflow'] and con['vs_page']>=4.5 and env.writes==[] and sub500['active']=='trade-card')
            ok21=(sr['retry'] is not None and sr['retry']['text']==t['retrying'] and sr['retry']['aria_disabled']=='true' and sr['retry']['aria_busy']=='true' and not sr['retry']['disabled'] and sr['input'] and sr['alerts']==[t['500']] and sr['skeleton']==0 and sr['status']==0 and axr==[] and sf['retry']['text']==t['retry'] and fresh['btnFocused'] and (not fresh['oldConnected']) and fresh['count']==1)
            R['s20'].append(dict(w=w,lang=lang,ok=bool(ok20),s500=s500,contrast=con,axe=ax500,submit=sub500,frames=len(log),frames_with_A=0 if not any(x['t']=='m' for x in log) else sum(1 for x in log[next(k for k,x in enumerate(log) if x['t']=='m'):] if x['a']),writes=env.writes))
            R['s21'].append(dict(w=w,lang=lang,ok=bool(ok21),retrying=sr,axe=axr,after_fail=sf,fresh=fresh))
            # keyboard Enter / Space on retry
            n0=env.count.get('broken-card',0)
            env.mode['broken-card']='500'
            await pg.evaluate("document.querySelector('#trade-card').blur()")
            await pg.focus('button:has-text("'+t['retry']+'")'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(700); n1=env.count.get('broken-card',0)
            await pg.keyboard.press('Space'); await pg.wait_for_timeout(700); n2=env.count.get('broken-card',0)
            R['kbd'].append(dict(w=w,lang=lang,enter=n1-n0,space=n2-n1,ok=(n1-n0)==1 and (n2-n1)==1))
            # 259-22 success
            env.mode['broken-card']='ok'
            await pg.get_by_role('button',name=t['retry'],exact=True).click(); await pg.wait_for_timeout(900)
            ss=await pg.evaluate(SNAP); await pg.screenshot(path=f'{SH}/v13-recovered_{w}_{lang}.png')
            await pg.get_by_role('button',name=t['change'],exact=True).click(); await pg.wait_for_timeout(300); sc1=await pg.evaluate(SNAP); await pg.wait_for_timeout(1000); sc2=await pg.evaluate(SNAP)
            R['s22'].append(dict(w=w,lang=lang,ok=bool(ss['group']==1 and ss['name']=='极光骑士' and ss['alerts']==[] and ss['retry'] is None and ss['active']=='BUTTON:'+t['change'] and sc1['input'] and sc1['active']=='trade-card' and sc2['input'] and sc2['group']==0 and sc2['active']=='trade-card'),after_retry=ss,after_change=sc1,after_1s=sc2))
            await ctx.close()
            # 259-22 manual pick then late success
            env=Env()
            ctx,pg=await open_page(b,w,lang,env,slug='broken-card')
            await pg.wait_for_timeout(600)
            env.gates['broken-card']=asyncio.Event(); env.mode['broken-card']='hang'; env.after['broken-card']='ok'
            await pg.get_by_role('button',name=t['retry'],exact=True).click(); await pg.wait_for_timeout(300)
            await pg.fill('#trade-card','霜'); await pg.wait_for_selector('[role=option]'); await pg.locator('[role=option]',has_text='霜法师').first.click(); await pg.wait_for_timeout(300)
            env.gates['broken-card'].set(); await pg.wait_for_timeout(900); sm=await pg.evaluate(SNAP)
            R['s22m'].append(dict(w=w,lang=lang,ok=bool(sm['group']==1 and sm['name']=='霜法师' and sm['alerts']==[] and sm['retry'] is None),snap=sm))
            await ctx.close()
        await b.close()
asyncio.run(main())
json.dump(R,open(D+'/part5.json','w'),ensure_ascii=False,indent=1)
for k in ('s15','s20','s21','s22','s22m','kbd'): print(k,[x['ok'] for x in R[k]])
for x in R['s17']: print('s17',x['w'],x['lang'],x['ok17'],x['ok18'],x['ok19'],'frames',x['frames'],x['frames_with_A'],x['fwd_frames'],x['fwd_frames_with_A'])
