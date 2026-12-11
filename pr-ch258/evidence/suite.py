
import json, sys, re, time, os
from playwright.sync_api import sync_playwright
OUT='/workspace/xz-ch258/v11'
AXE=open('/workspace/axe-local/node_modules/axe-core/axe.min.js').read()
LOC={'zh':'zh-CN','en':'en-US'}
SESSION={'token':'fake-token','user':{'id':'u1','username':'reviewer','role':'USER'}}
CARD={'id':'c1','slug':'aurora-knight','name':'Aurora Knight','description':'A test card.','rarity':'rare','imageUrl':None,'seriesSlug':'aurora','seriesTitle':'Aurora','attributes':{'ATK':'1800','DEF':'1200'}}
COMMENT={'id':'cm1','content':'Nice card','user':{'id':'u2','username':'alice'},'createdAt':'2026-12-01T00:00:00Z','safetyStatus':'pass','replyCount':0,'replies':[],'repliesNextCursor':None}
TOPIC={'id':'t1','slug':'hello','title':'Hello topic','body':'First post body','author':{'id':'u2','username':'alice'},'createdAt':'2026-12-01T00:00:00Z','replyCount':0,'replies':[],'replyNextCursor':None,'safetyStatus':'pass'}
DATA={'cards.bySlug':CARD,'comments.listForCard':[COMMENT],'listings.byCard':[],'cards.search':{'results':[],'total':0},'forum.topics.bySlug':TOPIC,'auth.me':SESSION['user'],'series.list':{'items':[],'total':0,'page':1,'pageSize':10}}
PAGES={'login':('/pages/auth/login/index',False),'register':('/pages/auth/register/index',False),'forum-new':('/pages/forum/new/index',True),'forum-reply':('/pages/forum/detail/index?slug=hello',True),'card':('/pages/cards/detail/index?slug=aurora-knight',True),'trade':('/pages/trade/publish/index',True),'trade-card':('/pages/trade/publish/index?cardSlug=aurora-knight',True),'search':('/pages/search/index/index',False)}
FOCUS_JS=r'''()=>{const el=document.activeElement; if(!el||el===document.body) return null;
 const host=el.closest('taro-input-core,taro-textarea-core'); const cs=getComputedStyle(el); const r=el.getBoundingClientRect();
 const o={tag:el.tagName.toLowerCase(), id:el.id||null, ph:el.placeholder||null, isInput:!!host, disabled:!!el.disabled, innerOutline:cs.outlineStyle, innerRect:[r.x,r.y,r.width,r.height].map(v=>+v.toFixed(1))};
 if(host){const hc=getComputedStyle(host); const hr=host.getBoundingClientRect(); o.host=host.tagName.toLowerCase(); o.hostOutline=hc.outlineStyle+' '+hc.outlineWidth; o.hostRect=[hr.x,hr.y,hr.width,hr.height].map(v=>+v.toFixed(1)); o.radius=hc.borderTopLeftRadius;}
 const sv=document.querySelector('.trade-page'); if(sv){const s=sv.getBoundingClientRect(); o.sv=[s.x,s.y,s.width,s.height].map(v=>+v.toFixed(1));}
 const ft=document.querySelector('.trade-form__footer'); if(ft){const f=ft.getBoundingClientRect(); o.footer=[f.x,f.y,f.width,f.height].map(v=>+v.toFixed(1)); o.footerPos=getComputedStyle(ft).position;}
 return o;}'''
def make(b, port, vw, lang, login, hold=False, log=None):
    ctx=b.new_context(viewport={'width':vw,'height':812 if vw==375 else 900}, device_scale_factor=2, locale=LOC[lang])
    init="localStorage.setItem('cardhub:locale', %s);"%json.dumps(json.dumps({'data':LOC[lang]}))
    if login: init+="localStorage.setItem('cardhub:session', %s);"%json.dumps(json.dumps({'data':json.dumps(SESSION)}))
    ctx.add_init_script(init)
    ext=[]
    def router(route, req):
        url=req.url; host=re.match(r'https?://([^/]+)',url).group(1)
        h={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'}
        if host in ('127.0.0.1:4999','localhost:4000'):
            if req.method=='OPTIONS': return route.fulfill(status=204,headers=h)
            proc=url.split('/trpc/')[1].split('?')[0]
            if req.method!='GET':
                ext.append('faked '+req.method+' '+proc)
                if hold: return  # never answered: the submit stays pending
                return route.fulfill(status=500,headers=h,content_type='application/json',body=json.dumps({'error':{'message':'blocked by harness','code':-32603,'data':{'code':'INTERNAL_SERVER_ERROR','httpStatus':500}}}))
            if proc in DATA: return route.fulfill(status=200,headers=h,content_type='application/json',body=json.dumps({'result':{'data':DATA[proc]}}))
            return route.fulfill(status=404,headers=h,content_type='application/json',body=json.dumps({'error':{'message':'no fake','code':-32004,'data':{'code':'NOT_FOUND','httpStatus':404}}}))
        if host=='127.0.0.1:'+port:
            if req.method not in ('GET','HEAD'): ext.append('LOCALWRITE '+req.method+' '+url)
            return route.continue_()
        ext.append('blocked '+req.method+' '+url[:80]); return route.abort()
    ctx.route('**/*',router)
    return ctx, ext
def goto(ctx, port, key, wait=2500):
    pg=ctx.new_page(); pg.errs=[]; pg.on('pageerror',lambda e: pg.errs.append(str(e)[:150]))
    pg.goto('http://127.0.0.1:'+port+'/#'+PAGES[key][0], wait_until='domcontentloaded', timeout=15000); pg.wait_for_timeout(wait); return pg
def walk(pg, key='Tab', maxn=80, stop_after_idle=14):
    steps=[]; idle=0
    for n in range(maxn):
        pg.keyboard.press(key); pg.wait_for_timeout(120)
        f=pg.evaluate(FOCUS_JS)
        if f and f['isInput']:
            f['n']=n; steps.append(f); idle=0
        else: idle+=1
        if idle>=stop_after_idle and steps: break
    return steps
def shot(pg, path, rect, pad=8):
    x,y,w,h=rect
    try: pg.screenshot(path=path, clip={'x':max(0,x-pad),'y':max(0,y-pad),'width':w+2*pad,'height':h+2*pad})
    except Exception as e: print('shot fail', path, e)
def run(tag, port, vw, lang):
    out={'tag':tag,'vw':vw,'lang':lang}; S=f'{OUT}/shots/{tag}-{vw}-{lang}'
    os.makedirs(S, exist_ok=True)
    with sync_playwright() as p:
        b=p.chromium.launch()
        # ---- 258-1 focus ring + 258-3 trade walk + shots
        ring={}; 
        for key in ['login','register','forum-new','forum-reply','card','trade','search']:
            ctx,ext=make(b,port,vw,lang,PAGES[key][1]); pg=goto(ctx,port,key)
            if key=='card':
                pg.get_by_role('button', name=re.compile(r'^(举报|Report)')).first.click(timeout=5000); pg.wait_for_timeout(600)
            pg.evaluate('document.activeElement&&document.activeElement.blur();window.scrollTo(0,0)')
            fw=walk(pg)
            ring[key]={'count':len(fw),'steps':[{k:s.get(k) for k in ('ph','id','tag','hostOutline','innerOutline','hostRect','innerRect','sv','radius')} for s in fw],'errs':pg.errs}
            if key=='trade':
                out['trade_walk_forward']=fw
                bw=walk(pg,'Shift+Tab'); out['trade_walk_back']=bw
            ctx.close()
        out['ring']=ring
        # ---- shots per page states (default / focus / error)
        ctx,ext=make(b,port,vw,lang,False); pg=goto(ctx,port,'login')
        pg.screenshot(path=f'{S}/login-default.png')
        pg.locator('taro-input-core').first.click(); pg.wait_for_timeout(250)
        r=pg.evaluate(FOCUS_JS); shot(pg, f'{S}/login-field-focus.png', r['hostRect'])
        pg.screenshot(path=f'{S}/login-focus-full.png')
        pg.get_by_role('button').filter(has_text=re.compile('登录|Log ?in|Sign ?in',re.I)).last.click(); pg.wait_for_timeout(500)
        pg.screenshot(path=f'{S}/login-error.png')
        # 258-4 Field label for login/register
        field={}
        for key in ['login','register']:
            c2,_=make(b,port,vw,lang,False); g=goto(c2,port,key)
            labels=g.evaluate("()=>[...document.querySelectorAll('label.ui-mini-field__label')].map(l=>l.textContent)")
            rows=[]
            for t in labels:
                loc=g.get_by_label(t, exact=True); n=loc.count()
                tg=loc.first.evaluate('e=>e.tagName') if n else None
                g.evaluate('document.activeElement&&document.activeElement.blur()')
                g.locator('label.ui-mini-field__label', has_text=t).first.click(); g.wait_for_timeout(150)
                fo=g.evaluate(FOCUS_JS)
                rows.append({'label':t,'matches':n,'tag':tg,'clickLabelFocusesInput':bool(fo and fo['isInput']),'focusedPlaceholder':fo and fo['ph'],'describedby':loc.first.get_attribute('aria-describedby') if n else None})
            field[key]=rows; c2.close()
        c3,_=make(b,port,vw,lang,True); g=goto(c3,port,'forum-new')
        labels=g.evaluate("()=>[...document.querySelectorAll('label.ui-mini-field__label')].map(l=>l.textContent)")
        rows=[]
        for t in labels:
            loc=g.get_by_label(t, exact=True); n=loc.count()
            g.evaluate('document.activeElement&&document.activeElement.blur()')
            g.locator('label.ui-mini-field__label', has_text=t).first.click(); g.wait_for_timeout(150); fo=g.evaluate(FOCUS_JS)
            rows.append({'label':t,'matches':n,'clickLabelFocusesInput':bool(fo and fo['isInput']),'tag':loc.first.evaluate('e=>e.tagName') if n else None})
        field['forum-new']=rows; out['field']=field; c3.close(); ctx.close()
        # ---- trade shots: textarea focus, last input bottom, default
        ctx,ext=make(b,port,vw,lang,True); pg=goto(ctx,port,'trade')
        pg.screenshot(path=f'{S}/trade-default.png')
        pg.evaluate('document.activeElement&&document.activeElement.blur();window.scrollTo(0,0)')
        fw=walk(pg)
        last_input=[s for s in fw if s['host']=='taro-input-core'][-1] if fw else None
        if fw:
            pg.screenshot(path=f'{S}/trade-last-focus-full.png')
        ta=pg.locator('taro-textarea-core').first; ta.scroll_into_view_if_needed(); ta.click(position={'x':20,'y':10}); pg.wait_for_timeout(200)
        pg.keyboard.insert_text('\n'.join(f'line {n}' for n in range(1,31))); pg.wait_for_timeout(300)
        r=pg.evaluate(FOCUS_JS); shot(pg, f'{S}/trade-textarea-focus-long.png', r['hostRect'])
        ctx.close()
        # ---- forum reply / card comment shots
        for key,name in [('forum-reply','forum-reply-textarea'),('card','card-comment-textarea')]:
            ctx,ext=make(b,port,vw,lang,True); pg=goto(ctx,port,key)
            ta=pg.locator('taro-textarea-core').first; ta.scroll_into_view_if_needed(); pg.wait_for_timeout(200)
            bb=ta.bounding_box(); shot(pg, f'{S}/{name}-default.png', [bb['x'],bb['y'],bb['width'],bb['height']])
            ta.click(position={'x':bb['width']/2,'y':bb['height']/2}); pg.wait_for_timeout(250)
            r=pg.evaluate(FOCUS_JS)
            if r is None:
                print('CLICK-NO-FOCUS', tag if False else name)
                pg.evaluate("document.querySelector('taro-textarea-core textarea').focus()"); r=pg.evaluate(FOCUS_JS)
            shot(pg, f'{S}/{name}-focus.png', r['hostRect'])
            ctx.close()
        # ---- 258-6 disabled while submitting
        ctx,ext=make(b,port,vw,lang,True,hold=True); pg=goto(ctx,port,'trade-card',3000)
        pg.locator('taro-input-core input[type=text], taro-input-core input').nth(-1).fill('wechat: alice123') if False else None
        hosts=pg.locator('taro-input-core')
        n=hosts.count()
        # contact is the last Input
        pg.locator('taro-input-core').nth(n-1).locator('input').fill('wechat: alice123')
        pg.get_by_role('button').filter(has_text=re.compile('发布|Publish|Post|Submit|提交',re.I)).last.click(); pg.wait_for_timeout(1500)
        dis=pg.evaluate("()=>[...document.querySelectorAll('taro-input-core input, taro-textarea-core textarea')].map(e=>({disabled:e.disabled}))")
        pg.evaluate('document.activeElement&&document.activeElement.blur();window.scrollTo(0,0)')
        dw=walk(pg, maxn=40, stop_after_idle=40)
        out['disabled']={'controls':len(dis),'disabledCount':sum(1 for d in dis if d['disabled']),'inputsReached':len(dw),'faked':ext[:3],'btnText':pg.evaluate("()=>[...document.querySelectorAll('button,taro-view-core')].map(e=>e.textContent).filter(t=>/发布中|Publishing|提交中|Submitting|\\.\\.\\./.test(t)).slice(0,3)")}
        pg.screenshot(path=f'{S}/trade-disabled.png')
        ctx.close()
        # ---- 258-5 axe
        axe={}
        for key in ['login','register','forum-new','forum-reply','card','trade','search']:
            ctx,ext=make(b,port,vw,lang,PAGES[key][1]); pg=goto(ctx,port,key)
            pg.add_script_tag(content=AXE)
            res=pg.evaluate("()=>axe.run(document,{rules:{'target-size':{enabled:true}}}).then(r=>r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.length,t:v.nodes.slice(0,2).map(x=>x.target.join(' ')).join(' | ')})))")
            axe[key]=res; ctx.close()
        out['axe']=axe
        b.close()
    json.dump(out, open(f'{OUT}/suite-{tag}-{vw}-{lang}.json','w'), ensure_ascii=False, indent=1)
    print('DONE', tag, vw, lang)
if __name__=='__main__': run(sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4])
