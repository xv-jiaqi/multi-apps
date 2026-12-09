import json, os, sys, urllib.parse
sys.path.insert(0,'/workspace/hr-training/kit'); import shot
from playwright.sync_api import sync_playwright
BASE='http://localhost:4353'; OUT='/workspace/ch253-shots/miniapp'; os.makedirs(OUT,exist_ok=True); AXE=shot.find_axe()
ME={'id':'u1','username':'alice','role':'user'}
CARD={'slug':'aurora-knight','name':'极光骑士','imageUrl':None,'seriesSlug':'aurora','seriesTitle':'极光','rarity':'rare','description':None,'attributes':{}}
def topic(status='pass'):
    b=status=='blocked'
    return {'id':'11111111-1111-4111-8111-111111111111','slug':'topic-1','title':'' if b else '话题 1','excerpt':'' if b else '摘要','body':'' if b else '正文','pinned':False,'editedAt':None,
      'createdAt':'2026-11-20T08:00:00.000Z','updatedAt':'2026-11-20T08:00:00.000Z','author':{'id':'u1','username':'alice'},'replyCount':0,'safetyStatus':status,
      'editableUntil':'2026-11-20T08:15:00.000Z','serverNow':'2026-11-25T00:00:00.000Z','replies':[],'replyNextCursor':None}
OTHER_COMMENT={'id':'00000000-0000-4000-8000-0000000000a1','content':'别人的评论','user':{'id':'u2','username':'bob'},'createdAt':'2026-11-25T00:00:00.000Z','replies':[],'replyCount':0,'repliesNextCursor':None,'safetyStatus':'pass'}
BLOCKED={'__err':1,'status':400,'body':{'error':{'message':'内容未通过审核，请修改后再试','code':-32600,'data':{'code':'BAD_REQUEST','httpStatus':400,'appCode':'CONTENT_BLOCKED'}}}}
EMPTY={'items':[],'nextCursor':None}
CASES=[
 ('forum-new-blocked','/pages/forum/new/index',{'forum.topics.create':BLOCKED},None,'forum-new'),
 ('forum-reply-blocked','/pages/forum/detail/index?slug=topic-1',{'forum.topics.bySlug':topic(),'forum.replies.create':BLOCKED,'forum.replies.list':EMPTY},None,'reply'),
 ('card-comment-blocked','/pages/cards/detail/index?slug=aurora-knight',{'cards.bySlug':CARD,'comments.listForCard':[OTHER_COMMENT],'comments.create':BLOCKED,'listings.byCard':[]},None,'comment'),
 ('report-blocked','/pages/cards/detail/index?slug=aurora-knight',{'cards.bySlug':CARD,'comments.listForCard':[OTHER_COMMENT],'reports.create':BLOCKED,'listings.byCard':[]},None,'report'),
 ('trade-publish-blocked','/pages/trade/publish/index?cardSlug=aurora-knight',{'cards.bySlug':CARD,'cards.search':{'results':[CARD],'total':1},'listings.publish':BLOCKED},None,'trade'),
 ('author-blocked-topic','/pages/forum/detail/index?slug=topic-1',{'forum.topics.bySlug':topic('blocked'),'forum.replies.list':EMPTY},None,None),
 ('author-blocked-topic-loading','/pages/forum/detail/index?slug=topic-1',{},'forum.topics.bySlug',None),
 ('forum-list-empty','/pages/forum/list/index',{'forum.topics.list':EMPTY},None,None),
]
def mk(fx,hold,log,unm):
    def handle(route):
        req=route.request; url=req.url
        if url.startswith(BASE) and '/trpc/' not in url: return route.continue_()
        if '/trpc/' not in url: return route.abort()
        proc=urllib.parse.urlparse(url).path.split('/trpc/')[1]
        log.append(req.method+' '+proc)
        if hold and proc==hold: return
        if proc=='auth.me': return route.fulfill(status=200,content_type='application/json',body=json.dumps({'result':{'data':ME}}))
        v=fx.get(proc)
        if v is None: unm.append(proc); v={'result':{'data':None}}; return route.fulfill(status=200,content_type='application/json',body=json.dumps(v))
        if isinstance(v,dict) and v.get('__err'): return route.fulfill(status=v['status'],content_type='application/json',body=json.dumps(v['body']))
        route.fulfill(status=200,content_type='application/json',body=json.dumps({'result':{'data':v}}))
    return handle
def act(p,kind):
    if kind=='forum-new':
        p.locator('input').first.fill('新话题：测试拦截文案'); p.locator('textarea').first.fill('这段正文会被判成 risky，提交后表单内容应当保留。')
        p.locator('button.primary-button').first.click()
    elif kind=='reply':
        p.locator('textarea').first.fill('这条回帖会被判成 risky，文字仍在。'); p.locator('button.primary-button').first.click()
    elif kind=='comment':
        p.locator('textarea').first.fill('这条评论会被判成 risky。'); p.locator('button.primary-button').first.click()
    elif kind=='report':
        p.locator('.report-entry__trigger').first.click(); p.wait_for_timeout(400)
        p.evaluate("()=>document.querySelector('.report-entry__form button.primary-button').click()")
    elif kind=='trade':
        p.locator('input:not([type=hidden])').last.fill('wx: alice'); p.wait_for_timeout(200)
        p.evaluate("()=>{const b=[...document.querySelectorAll('button')].filter(b=>/^(发布意向|Post)/.test(b.innerText.trim())&&!b.closest('.trade-page__header')).pop(); if(b) b.click(); return !!b}")
    p.wait_for_timeout(900)
res=[]
only=sys.argv[1].split(',') if len(sys.argv)>1 else None
with sync_playwright() as pw:
    b=pw.chromium.launch()
    for name,path,fx,hold,kind in CASES:
        if only and name not in only: continue
        for w in (1440,375):
            for lang in ('zh','en'):
                loc={'zh':'zh-CN','en':'en-US'}[lang]
                ctx=b.new_context(viewport={'width':w,'height':812 if w<500 else 900},locale=loc)
                ctx.add_init_script("localStorage.setItem('cardhub:locale', JSON.stringify({data:'"+loc+"'}));localStorage.setItem('cardhub:session', JSON.stringify({data: JSON.stringify({token:'tok', user:"+json.dumps(ME)+"})}));")
                log=[]; unm=[]; ctx.route('**/*',mk(fx,hold,log,unm))
                p=ctx.new_page(); p.goto(BASE+'/#'+path,wait_until='domcontentloaded'); p.wait_for_timeout(2500)
                if kind: act(p,kind)
                p.evaluate("()=>document.querySelector('[role=alert]')?.scrollIntoView({block:'center'})"); p.wait_for_timeout(300)
                f=f'{name}_{w}_{lang}.png'
                r={'file':f,'name':name,'w':w,'lang':lang,
                   'alerts':p.evaluate("()=>[...document.querySelectorAll('[role=alert]')].map(a=>a.textContent.trim()).filter(Boolean)"),
                   'blockedBox':p.evaluate("()=>[...document.querySelectorAll('.forum-blocked')].map(a=>a.textContent.trim()+'|role='+(a.getAttribute('role')||''))"),
                   'fields':p.evaluate("()=>[...document.querySelectorAll('textarea,input:not([type=hidden])')].map(t=>t.value).filter(Boolean)"),
                   'htmlLang':p.evaluate("()=>document.documentElement.lang"),
                   'scroll_ok':p.evaluate("()=>document.documentElement.scrollWidth<=window.innerWidth"),
                   'writes':[l for l in log if l.startswith('POST')],'unmocked':sorted(set(unm))}
                p.screenshot(path=os.path.join(OUT,f),full_page=True)
                p.add_script_tag(path=AXE)
                r['axe']=p.evaluate("async()=>(await axe.run(document,{runOnly:['wcag2a','wcag2aa','wcag21aa','wcag22aa']})).violations.map(x=>x.id+' '+x.nodes.length)")
                res.append(r); print(json.dumps(r,ensure_ascii=False),flush=True); ctx.close()
    b.close()
json.dump(res,open(OUT+'/results.json' if not only else OUT+'/results-partial.json','w'),ensure_ascii=False,indent=1)
