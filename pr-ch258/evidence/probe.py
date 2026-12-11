
import json, sys, re, time, os
from playwright.sync_api import sync_playwright
OUT='/workspace/xz-ch258/v11'
BASE='http://127.0.0.1:'+os.environ.get('PORT','8771')
LOC={'zh':'zh-CN','en':'en-US'}
SESSION={'token':'fake-token','user':{'id':'u1','username':'reviewer','role':'USER'}}
S2='taro-input-core:focus-within,taro-textarea-core:focus-within{outline:auto}taro-input-core .weui-input:focus-visible,taro-textarea-core .taro-textarea:focus-visible{outline:0}'
S4='taro-input-core .weui-input,taro-textarea-core .taro-textarea{scroll-margin-block:.8rem}'
S3A='taro-textarea-core{display:flex;flex-direction:column}taro-textarea-core .taro-textarea{flex:1 1 auto}'
S3B='taro-textarea-core{display:flex;flex-direction:column}taro-textarea-core .taro-textarea{flex:1 1 0}'
GRID='taro-textarea-core{display:grid}'
ROW='taro-textarea-core{display:flex}'
VARIANTS={'base':'','s3_auto':S3A,'s3_zero':S3B,'s2s4':S2+S4,'v1_full':S2+S3A+S4,'v11_zero':S2+S3B+S4,'alt_grid':S2+GRID+S4,'alt_row':S2+ROW+S4,'grid_only':GRID}
CARD={'id':'c1','slug':'aurora-knight','name':'Aurora Knight','description':'A test card.','rarity':'rare','imageUrl':None,'seriesSlug':'aurora','seriesTitle':'Aurora','attributes':{'ATK':'1800','DEF':'1200'}}
COMMENT={'id':'cm1','content':'Nice card','user':{'id':'u2','username':'alice'},'createdAt':'2026-12-01T00:00:00Z','safetyStatus':'pass','replyCount':0,'replies':[],'repliesNextCursor':None}
TOPIC={'id':'t1','slug':'hello','title':'Hello topic','body':'First post body','author':{'id':'u2','username':'alice'},'createdAt':'2026-12-01T00:00:00Z','replyCount':0,'replies':[],'replyNextCursor':None,'safetyStatus':'pass'}
DATA={'cards.bySlug':CARD,'comments.listForCard':[COMMENT],'listings.byCard':[],'cards.search':{'results':[],'total':0},'forum.topics.bySlug':TOPIC,'auth.me':SESSION['user'],'series.list':{'items':[],'total':0,'page':1,'pageSize':10}}
PAGES={'cards':'/pages/cards/detail/index?slug=aurora-knight','report':'/pages/cards/detail/index?slug=aurora-knight','forum-new':'/pages/forum/new/index','forum-reply':'/pages/forum/detail/index?slug=hello','trade':'/pages/trade/publish/index'}
MEASURE=r'''() => [...document.querySelectorAll('taro-textarea-core')].map((h,i)=>{const t=h.querySelector('textarea'); const hc=getComputedStyle(h), tc=getComputedStyle(t);
 const hr=h.getBoundingClientRect(), tr=t.getBoundingClientRect();
 const content=h.clientHeight-parseFloat(hc.paddingTop)-parseFloat(hc.paddingBottom);
 return {i, cls:String(h.className).slice(0,60), hostDisplay:hc.display, hostH:+hr.height.toFixed(1), hostMinH:hc.minHeight, pad:hc.paddingTop, border:hc.borderTopWidth, content:+content.toFixed(1), innerH:+tr.height.toFixed(1), diff:+(tr.height-content).toFixed(1),
  innerInline:{h:t.style.height, ov:t.style.overflow, minH:t.style.minHeight}, innerOverflowY:tc.overflowY, flex:tc.flex, rows:t.rows}})'''
def main(variant, page, vw, lang):
    css=VARIANTS[variant]; leaked=[]; ext=[]; log={'variant':variant,'page':page,'vw':vw,'lang':lang,'stages':[]}
    def st(s): log['stages'].append([s, round(time.time(),2)]); print('STAGE', s, flush=True)
    with sync_playwright() as p:
        b=p.chromium.launch()
        ctx=b.new_context(viewport={'width':vw,'height':812 if vw==375 else 900}, device_scale_factor=2, locale=LOC[lang])
        init="localStorage.setItem('cardhub:locale', %s);"%json.dumps(json.dumps({'data':LOC[lang]}))
        init+="localStorage.setItem('cardhub:session', %s);"%json.dumps(json.dumps({'data':json.dumps(SESSION)}))
        ctx.add_init_script(init)
        def router(route, req):
            url=req.url; host=re.match(r'https?://([^/]+)',url).group(1)
            h={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'}
            if host=='127.0.0.1:4999':
                if req.method=='OPTIONS': return route.fulfill(status=204,headers=h)
                proc=url.split('/trpc/')[1].split('?')[0]
                if req.method!='GET':
                    leaked.append('faked '+req.method+' '+proc)
                    return route.fulfill(status=500,headers=h,content_type='application/json',body=json.dumps({'error':{'message':'blocked by harness','code':-32603,'data':{'code':'INTERNAL_SERVER_ERROR','httpStatus':500}}}))
                if proc in DATA: return route.fulfill(status=200,headers=h,content_type='application/json',body=json.dumps({'result':{'data':DATA[proc]}}))
                return route.fulfill(status=404,headers=h,content_type='application/json',body=json.dumps({'error':{'message':'no fake','code':-32004,'data':{'code':'NOT_FOUND','httpStatus':404}}}))
            if host=='127.0.0.1:'+os.environ.get('PORT','8771'):
                if req.method not in ('GET','HEAD'): ext.append('LOCALWRITE '+req.method+' '+url)
                if css and re.search(r'/css/app\.[^/]*\.css$',url):
                    r=route.fetch(); return route.fulfill(response=r, body=r.text()+'\n/*CH258-INJECT*/'+css)
                return route.continue_()
            ext.append(req.method+' '+url[:80]); return route.abort()
        ctx.route('**/*',router)
        pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)[:150]))
        st('goto'); pg.goto(BASE+'/#'+PAGES[page], wait_until='domcontentloaded', timeout=15000); st('dcl')
        pg.wait_for_timeout(3000); st('waited')
        t0=time.time(); pg.evaluate('1'); log['evalMs']=round((time.time()-t0)*1000); st('responsive')
        if page=='report':
            pg.get_by_role('button', name=re.compile(r'^(举报|Report)')).first.click(timeout=5000); pg.wait_for_timeout(800); st('report-open')
        sel={'cards':'.comment-form__input','report':'.report-entry__textarea','forum-new':'.forum-form__input','forum-reply':'.forum-form__input','trade':'.trade-form__textarea'}[page]
        hosts=pg.locator('taro-textarea-core'+sel) if False else pg.locator('taro-textarea-core').filter(has=pg.locator('textarea'))
        all_m=pg.evaluate(MEASURE); log['all']=all_m
        targets=[m['i'] for m in all_m if sel.strip('.') in m['cls']]
        log['targets']=targets; res=[]
        for i in targets:
            hloc=pg.locator('taro-textarea-core').nth(i)
            hloc.scroll_into_view_if_needed(timeout=5000); pg.wait_for_timeout(200)
            pg.evaluate('document.activeElement && document.activeElement.blur()')
            m0=pg.evaluate(MEASURE)[i]
            bb=hloc.bounding_box()
            ISF='(i)=>document.activeElement===document.querySelectorAll("taro-textarea-core")[i].querySelector("textarea")'
            padb=float(m0['pad'].replace('px',''))+float(m0['border'].replace('px',''))
            pg.mouse.click(bb['x']+bb['width']/2, bb['y']+bb['height']-4); pg.wait_for_timeout(200)
            focusedPad=pg.evaluate(ISF, i)
            pg.evaluate('document.activeElement && document.activeElement.blur()')
            pg.mouse.click(bb['x']+bb['width']/2, bb['y']+bb['height']-padb-4); pg.wait_for_timeout(200)
            focused=pg.evaluate(ISF, i)
            if not focused: pg.evaluate('(i)=>document.querySelectorAll("taro-textarea-core")[i].querySelector("textarea").focus()', i)
            tag=f'{variant}-{page}{i}-{vw}-{lang}'
            clip={'x':max(0,bb['x']-8),'y':max(0,bb['y']-8),'width':bb['width']+16,'height':bb['height']+16}
            try: pg.screenshot(path=f'{OUT}/shots/{tag}-focus.png', clip=clip)
            except Exception as e: pass
            text='\n'.join(f'第{n}行 line {n} 测试文字' for n in range(1,31))
            pg.keyboard.insert_text(text); pg.wait_for_timeout(400)
            t1=time.time(); pg.evaluate('1'); typeMs=round((time.time()-t1)*1000)
            after=pg.evaluate('(i)=>{const h=document.querySelectorAll("taro-textarea-core")[i];const t=h.querySelector("textarea");return {hostH:+h.getBoundingClientRect().height.toFixed(1), sh:t.scrollHeight, ch:t.clientHeight, st:t.scrollTop, len:t.value.length, inline:{h:t.style.height,ov:t.style.overflow,minH:t.style.minHeight}, ovY:getComputedStyle(t).overflowY}}', i)
            bb2=hloc.bounding_box()
            try: pg.screenshot(path=f'{OUT}/shots/{tag}-long.png', clip={'x':max(0,bb2['x']-8),'y':max(0,bb2['y']-8),'width':bb2['width']+16,'height':bb2['height']+16})
            except Exception: pass
            pg.evaluate('(i)=>{document.querySelectorAll("taro-textarea-core")[i].querySelector("textarea").scrollTop=0}', i)
            pg.mouse.move(bb2['x']+bb2['width']/2, bb2['y']+bb2['height']/2); pg.mouse.wheel(0,120); pg.wait_for_timeout(400)
            wheelTop=pg.evaluate('(i)=>document.querySelectorAll("taro-textarea-core")[i].querySelector("textarea").scrollTop', i)
            res.append({'i':i,'before':m0,'clickBottomFocus':focused,'clickPadFocus':focusedPad,'typeEvalMs':typeMs,'after':after,'wheelScrollTop':wheelTop})
            pg.evaluate('document.activeElement && document.activeElement.blur()')
        log['textareas']=res; log['errors']=errs; log['leakedWrites']=[x for x in ext if x.startswith('LOCALWRITE')]; log['fakedWrites']=leaked; log['externalBlocked']=[x for x in ext if not x.startswith('LOCALWRITE')]
        st('done'); b.close()
    json.dump(log, open(f'{OUT}/run-{variant}-{page}-{vw}-{lang}.json','w'), ensure_ascii=False, indent=1)
    print('RESULT', json.dumps({'res':[{k:r[k] for k in ('i','clickBottomFocus','clickPadFocus','wheelScrollTop')} | {'diff':r['before']['diff'],'disp':r['before']['hostDisplay'],'hostH':r['before']['hostH'],'hostAfter':r['after']['hostH'],'ov':r['after']['ovY'],'sh':r['after']['sh'],'ch':r['after']['ch'],'st':r['after']['st'],'inl':r['after']['inline']} for r in log['textareas']],'errs':log['errors'][:2],'ext':log['externalBlocked'][:3],'leak':log['leakedWrites']}, ensure_ascii=False))
if __name__=='__main__': main(sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4])
