import asyncio, json, os, sys
from urllib.parse import urlparse, unquote
sys.path.insert(0, '/workspace/hr-training/kit'); import shot
BASE=sys.argv[1]; OUT=sys.argv[2]; ONLY=sys.argv[3].split(',') if len(sys.argv)>3 else None
os.makedirs(OUT, exist_ok=True); AXE=shot.find_axe()
NOW='2026-12-24T06:00:00.000Z'; EDIT_UNTIL='2026-12-24T06:04:00.000Z'
AUTHOR={"id":"author-1","username":"author_qa","role":"user"}
OTHER={"id":"other-1","username":"reader_qa","role":"user"}
ADMIN={"id":"admin-1","username":"admin_qa","role":"admin"}
BANNED={**AUTHOR,"bannedAt":"2026-12-01T00:00:00.000Z"}
TID="11111111-1111-4111-8111-111111111111"
RB="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
def me(u): return {"id":u["id"],"email":"qa@cardhub.test","username":u["username"],"role":u["role"],"passwordChangeRecommended":False,"bannedAt":u.get("bannedAt")}
def reply(i, user, name, body, status='pass', reason=None, minute=1):
    r={"id":i,"body":body,"createdAt":"2026-12-24T05:%02d:00.000Z"%minute,"author":{"id":user,"username":name},"safetyStatus":status}
    if status=='blocked': r["blockedReason"]=reason
    return r
def topic(status, replies=None, reason='__absent__', title='宝可梦 SV 卡组构筑讨论：皮卡丘 ex 怎么配', body='想听听大家对皮卡丘 ex 卡组的看法。'):
    blocked = status=='blocked'
    replies = replies or []
    t={"id":TID,"slug":"topic-ch266demo","title":'' if blocked else title,"excerpt":'' if blocked else body,"body":'' if blocked else body,
       "pinned":False,"editedAt":None,"createdAt":"2026-12-24T05:58:00.000Z","updatedAt":"2026-12-24T05:58:00.000Z",
       "author":{"id":"author-1","username":"author_qa"},"replyCount":0 if blocked else len(replies),"safetyStatus":status,
       "editableUntil":EDIT_UNTIL,"serverNow":NOW,"replies":[] if blocked else replies,"replyNextCursor":None}
    if blocked and reason!='__absent__': t["blockedReason"]=reason
    return t
def listItem(i,status,title):
    t=topic(status,title=title); t.update({"id":"2222222%d-1111-4111-8111-111111111111"%i,"slug":"topic-demo%d"%i})
    for k in ["body","editableUntil","serverNow","replies","replyNextCursor"]: t.pop(k,None)
    return t
EMPTY_PAGE={"items":[],"nextCursor":None}
def err(code,http):
    return {"__err":True,"status":http,"body":{"error":{"message":"话题不存在" if code=="NOT_FOUND" else "x","code":-32004 if code=="NOT_FOUND" else -32603,"data":{"code":code,"httpStatus":http}}}}
def base_fx(user):
    fx={"notifications.unreadCount":{"count":0},"collection.progress":{"items":[]},"collection.list":EMPTY_PAGE,
        "listings.mine":EMPTY_PAGE,"users.myComments":EMPTY_PAGE,"users.myTopics":EMPTY_PAGE,
        "forum.topics.list":{"items":[listItem(2,'pass','已公开的话题：皮卡丘卡组')],"nextCursor":None},"forum.replies.list":EMPTY_PAGE}
    fx["auth.me"]=me(user) if user else err("UNAUTHORIZED",401)
    if user: fx["users.me"]={"id":user["id"],"email":"qa@cardhub.test","username":user["username"],"role":user["role"],"createdAt":"2026-11-01T00:00:00.000Z","listingCount":0,"listingTotalCount":0,"topicCount":2,"replyCount":0,"commentCount":0}
    return fx
R1=reply("cccccccc-cccc-4ccc-8ccc-cccccccccc01","other-1","reader_qa","第一层：先看法线皮卡丘的站位。",minute=1)
R3=reply("cccccccc-cccc-4ccc-8ccc-cccccccccc03","other-1","reader_qa","第三层：能量配比我用 8 雷。",minute=3)
R4=reply("cccccccc-cccc-4ccc-8ccc-cccccccccc04","author-1","author_qa","谢谢，我回去试试。",minute=4)
def replies_with(reason):
    return [R1, reply(RB,"author-1","author_qa","",'blocked',reason,2), R3, R4]
PASS_TITLE='已公开的话题：皮卡丘卡组'
# name, path, user, overrides, hold, action
CASES=[]
for key,reason in [('text','text'),('image','image'),('both','text_and_image'),('none',None),('absent','__absent__')]:
    CASES.append(('t-blocked-detail-'+key,'/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('blocked',reason=reason)},None,None))
    CASES.append(('t-blocked-edit-'+key,'/forum/topic-ch266demo/edit',AUTHOR,{"forum.topics.bySlug":topic('blocked',reason=reason)},None,None))
CASES += [
 ('t-blocked-confirm','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('blocked',reason='text')},None,'confirm'),
 ('t-blocked-confirm-cancel','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('blocked',reason='text')},None,'confirm-cancel'),
 ('t-blocked-delete-failed','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('blocked',reason='text'),"forum.topics.delete":err("INTERNAL_SERVER_ERROR",500)},None,'confirm-delete'),
 ('t-blocked-delete-success','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('blocked',reason='text'),"forum.topics.delete":{"ok":True}},None,'confirm-delete'),
 ('t-blocked-banned','/forum/topic-ch266demo',BANNED,{"forum.topics.bySlug":topic('blocked',reason='image')},None,None),
 ('t-blocked-edit-confirm','/forum/topic-ch266demo/edit',AUTHOR,{"forum.topics.bySlug":topic('blocked',reason='text_and_image')},None,'confirm'),
 ('r-placeholder-image','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('pass',replies_with('image'))},None,None),
 ('r-placeholder-text','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('pass',replies_with('text'))},None,None),
 ('r-placeholder-none','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('pass',replies_with(None))},None,None),
 ('r-placeholder-hash','/forum/topic-ch266demo#reply-'+RB,AUTHOR,{"forum.topics.bySlug":topic('pass',replies_with('image'))},None,None),
 ('r-placeholder-confirm','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('pass',replies_with('image'))},None,'reply-confirm'),
 ('r-placeholder-deleted','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('pass',replies_with('image')),"forum.replies.delete":{"ok":True}},None,'reply-delete'),
 ('s-loading','/forum/topic-ch266demo',AUTHOR,{},'forum.topics.bySlug',None),
 ('s-notfound-other','/forum/topic-ch266demo',OTHER,{"forum.topics.bySlug":err("NOT_FOUND",404)},None,None),
 ('s-notfound-anon','/forum/topic-ch266demo',None,{"forum.topics.bySlug":err("NOT_FOUND",404)},None,None),
 ('s-notfound-admin','/forum/topic-ch266demo',ADMIN,{"forum.topics.bySlug":err("NOT_FOUND",404)},None,None),
 ('s-error-500','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":err("INTERNAL_SERVER_ERROR",500)},None,None),
 ('p-pass-detail','/forum/topic-ch266demo',AUTHOR,{"forum.topics.bySlug":topic('pass',[R1,R3,R4],title=PASS_TITLE)},None,None),
 ('p-pass-me','/me',AUTHOR,{"users.myTopics":{"items":[{"id":"t2","slug":"topic-demo2","title":PASS_TITLE,"replyCount":3,"createdAt":"2026-12-08T10:58:00.000Z","safetyStatus":"pass"}],"nextCursor":None}},None,None),
]
BLOCKED_TEXTS=['原因：','Reason:','这条回帖未通过审核','This reply didn','只有你能看到','Only you can see','内容未通过审核，没有发布','didn\'t pass review and wasn\'t published']
async def act(pg, kind):
    if kind in ('confirm','confirm-cancel','confirm-delete'):
        await pg.locator('main button', has_text=None).filter(has_text=__import__('re').compile(r'^(删除|Delete)$')).first.click()
        await pg.wait_for_timeout(400)
        if kind=='confirm-cancel':
            await pg.keyboard.press('Escape'); await pg.wait_for_timeout(300)
        if kind=='confirm-delete':
            await pg.get_by_role('group').get_by_role('button', name=__import__('re').compile(r'^(删除|Delete)$')).click(); await pg.wait_for_timeout(1200)
    if kind in ('reply-confirm','reply-delete'):
        row=pg.locator('#reply-'+RB)
        await row.get_by_role('button').first.click(); await pg.wait_for_timeout(400)
        if kind=='reply-delete':
            await row.get_by_role('group').get_by_role('button').first.click(); await pg.wait_for_timeout(1000)
async def main():
    from playwright.async_api import async_playwright
    res=[]
    async with async_playwright() as p:
        b=await p.chromium.launch()
        for name,path,user,over,hold,action in CASES:
            if ONLY and name not in ONLY: continue
            for w in [1440,375]:
                for lang in ['zh','en']:
                    ctx=await b.new_context(**shot.VP[w])
                    init="localStorage.setItem('cardhub:locale','%s');"%shot.LOC[lang]
                    if user: init+="localStorage.setItem('cardhub:session',"+json.dumps(json.dumps({"token":"fake.jwt.token","user":user}))+");"
                    await ctx.add_init_script(init)
                    fx={**base_fx(user),**over}; leaked=[]; writes=[]; calls=[]
                    async def guard(route, *_):
                        writes.append(route.request.method+' '+route.request.url); await route.abort()
                    await ctx.route(lambda u: '/trpc/' not in u, lambda route: route.continue_() if route.request.method=='GET' else guard(route))
                    def mk(fx, leaked, writes, calls, hold):
                      async def handle(route, *_):
                          req=route.request; u=urlparse(req.url); procs=unquote(u.path.split('/trpc/')[1]).split(',')
                          calls.append(req.method+' '+','.join(procs))
                          if req.method!='GET': writes.append(req.method+' '+','.join(procs))
                          if hold and hold in procs: return
                          out=[]; status=200
                          for pr in procs:
                              v=fx.get(pr)
                              if v is None:
                                  leaked.append(pr); v=err("INTERNAL_SERVER_ERROR",500)
                              if isinstance(v,dict) and v.get("__err"): out.append(v["body"]); status=max(status,v["status"])
                              else: out.append({"result":{"data":v}})
                          await route.fulfill(status=status if len(procs)==1 else (207 if status!=200 else 200),content_type='application/json',body=json.dumps(out))
                      return handle
                    await ctx.route('**/trpc/**',mk(fx,leaked,writes,calls,hold))
                    pg=await ctx.new_page(); await pg.goto(BASE+path)
                    await pg.wait_for_timeout(2500)
                    if action: await act(pg, action)
                    text=await pg.evaluate("()=>document.body.innerText")
                    r={'file':'%s_%d_%s.png'%(name,w,lang),'name':name,'w':w,'lang':lang,'url':pg.url.replace(BASE,''),
                       'h1':await pg.evaluate("()=>[...document.querySelectorAll('h1')].map(h=>h.textContent.trim())"),
                       'lang_attr':await pg.evaluate("()=>document.documentElement.lang"),
                       'active':await pg.evaluate(shot.ACTIVE_JS),
                       'reasons':[l for l in text.split('\n') if l.startswith('原因：') or l.startswith('Reason:')],
                       'blockedTexts':[s for s in BLOCKED_TEXTS if s in text],
                       'groups':await pg.evaluate("()=>[...document.querySelectorAll('[role=group]')].map(g=>g.getAttribute('aria-label'))"),
                       'alerts':await pg.evaluate("()=>[...document.querySelectorAll('[role=alert]')].map(a=>a.textContent.trim()).filter(Boolean)"),
                       'scrollWidth':await pg.evaluate("()=>document.documentElement.scrollWidth"),
                       'innerWidth':await pg.evaluate("()=>window.innerWidth"),
                       'unmocked':sorted(set(leaked)),'leakedWrites':writes,'calls':calls}
                    r['scroll_ok']=r['scrollWidth']<=r['innerWidth']
                    await pg.screenshot(path=os.path.join(OUT,r['file']),full_page=True)
                    await pg.add_script_tag(path=AXE)
                    ax=await pg.evaluate("async()=>{const r=await axe.run(document,{runOnly:['wcag2a','wcag2aa','wcag21aa','wcag22aa','best-practice']});return {violations:r.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>n.target)})),passes:r.passes.length}}")
                    r['axe']=ax
                    res.append(r); print(json.dumps({k:r[k] for k in ['file','url','reasons','active','groups','scroll_ok','unmocked','leakedWrites']},ensure_ascii=False), 'axe=',[v['id'] for v in ax['violations']], flush=True); await ctx.close()
        await b.close()
    json.dump(res,open(OUT+'/results.json','w'),ensure_ascii=False,indent=1)
asyncio.run(main())
