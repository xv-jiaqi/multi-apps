import asyncio, json, os, sys
from urllib.parse import urlparse, unquote
sys.path.insert(0, '/workspace/hr-training/kit'); import shot
BASE=sys.argv[1]; OUT=sys.argv[2]; ONLY=sys.argv[3].split(',') if len(sys.argv)>3 else None
os.makedirs(OUT, exist_ok=True); AXE=shot.find_axe()
NOW='2026-12-09T11:00:00.000Z'
import datetime
EDIT_UNTIL='2099-01-01T00:00:00.000Z'
if os.environ.get('REALTIME'):
    _n=datetime.datetime.now(datetime.timezone.utc); NOW=_n.strftime('%Y-%m-%dT%H:%M:%S.000Z'); EDIT_UNTIL=(_n+datetime.timedelta(minutes=4)).strftime('%Y-%m-%dT%H:%M:%S.000Z')
AUTHOR={"id":"author-1","username":"author_qa","role":"user"}
OTHER={"id":"other-1","username":"reader_qa","role":"user"}
BANNED={**AUTHOR,"bannedAt":"2026-12-01T00:00:00.000Z"}
LEAK_TITLE='CH253-FIXTURE-TITLE'; LEAK_BODY='CH253-FIXTURE-BODY'
def me(u): return {"id":u["id"],"email":"qa@cardhub.test","username":u["username"],"role":"user","passwordChangeRecommended":False,"bannedAt":u.get("bannedAt")}
def topic(status, title='宝可梦 SV 卡组构筑讨论：皮卡丘 ex 怎么配', body='想听听大家对皮卡丘 ex 卡组的看法。'):
    blocked = status=='blocked'
    return {"id":"11111111-1111-4111-8111-111111111111","slug":"topic-ch253demo","title":'' if blocked else title,
      "excerpt":'' if blocked else body,"body":'' if blocked else body,"pinned":False,"editedAt":None,
      "createdAt":"2026-12-09T10:58:00.000Z","updatedAt":"2026-12-09T10:58:00.000Z",
      "author":{"id":"author-1","username":"author_qa"},"replyCount":0,"safetyStatus":status,
      "editableUntil":EDIT_UNTIL,"serverNow":NOW,"replies":[],"replyNextCursor":None}
def listItem(i,status,title):
    t=topic(status,title); t.update({"id":f"2222222{i}-1111-4111-8111-111111111111","slug":f"topic-demo{i}"})
    for k in ["body","editableUntil","serverNow","replies","replyNextCursor"]: t.pop(k,None)
    return t
EMPTY_PAGE={"items":[],"nextCursor":None}
def err(code,http,app=None):
    d={"code":code,"httpStatus":http}
    if app: d["appCode"]=app
    return {"__err":True,"status":http,"body":{"error":{"message":"内容未通过审核，请修改后再试" if app else "x","code":-32600,"data":d}}}
BLOCKED_ERR=err("BAD_REQUEST",400,"CONTENT_BLOCKED")
def base_fx(user):
    fx={"notifications.unreadCount":{"count":0},"collection.progress":{"items":[]},"collection.list":EMPTY_PAGE,
        "listings.mine":EMPTY_PAGE,"users.myComments":EMPTY_PAGE}
    if user: fx["auth.me"]=me(user)
    else: fx["auth.me"]=err("UNAUTHORIZED",401)
    if user: fx["users.me"]={"id":user["id"],"email":"qa@cardhub.test","username":user["username"],"role":"user","createdAt":"2026-11-01T00:00:00.000Z","listingCount":0,"listingTotalCount":0,"topicCount":2,"replyCount":0,"commentCount":0}
    return fx
REVIEW_TITLE='审核中的话题：Pikachu ex deck build for Regionals 2027'
PASS_TITLE='已公开的话题：皮卡丘卡组'
CASES=[
 # (name, path, user, fixture overrides, hold, action)
 ('a-blocked-detail','/forum/topic-ch253demo',AUTHOR,{"forum.topics.bySlug":topic('blocked')},None,None),
 ('a-blocked-detail-banned','/forum/topic-ch253demo',BANNED,{"forum.topics.bySlug":topic('blocked')},None,None),
 ('a-blocked-edit','/forum/topic-ch253demo/edit',AUTHOR,{"forum.topics.bySlug":topic('blocked')},None,None),
 ('a-loading','/forum/topic-ch253demo',AUTHOR,{},'forum.topics.bySlug',None),
 ('a-notfound-other','/forum/topic-ch253demo',OTHER,{"forum.topics.bySlug":err("NOT_FOUND",404)},None,None),
 ('a-notfound-anon','/forum/topic-ch253demo',None,{"forum.topics.bySlug":err("NOT_FOUND",404)},None,None),
 ('a-error-500','/forum/topic-ch253demo',AUTHOR,{"forum.topics.bySlug":err("INTERNAL_SERVER_ERROR",500)},None,None),
 ('b-review-detail','/forum/topic-ch253demo',AUTHOR,{"forum.topics.bySlug":topic('review',REVIEW_TITLE)},None,None),
 ('b-review-list','/forum',AUTHOR,{"forum.topics.list":{"items":[listItem(1,'review',REVIEW_TITLE),listItem(2,'pass',PASS_TITLE),listItem(3,'unchecked','未检的话题：卡牌保护套推荐')],"nextCursor":None}},None,None),
 ('b-review-me','/me',AUTHOR,{"users.myTopics":{"items":[{"id":"t1","slug":"topic-demo1","title":REVIEW_TITLE,"replyCount":0,"createdAt":"2026-12-09T10:58:00.000Z","safetyStatus":"review"},{"id":"t2","slug":"topic-demo2","title":PASS_TITLE,"replyCount":3,"createdAt":"2026-12-08T10:58:00.000Z","safetyStatus":"pass"}],"nextCursor":None}},None,None),
 ('b-forum-list-empty','/forum',AUTHOR,{"forum.topics.list":EMPTY_PAGE},None,None),
 ('p-pass-detail','/forum/topic-ch253demo',AUTHOR,{"forum.topics.bySlug":topic('pass',PASS_TITLE)},None,None),
 ('p-unchecked-detail','/forum/topic-ch253demo',OTHER,{"forum.topics.bySlug":topic('unchecked',PASS_TITLE)},None,None),
 ('p-pass-list','/forum',AUTHOR,{"forum.topics.list":{"items":[listItem(2,'pass',PASS_TITLE),listItem(3,'unchecked','未检的话题：卡牌保护套推荐')],"nextCursor":None}},None,None),
 ('p-pass-me','/me',AUTHOR,{"users.myTopics":{"items":[{"id":"t2","slug":"topic-demo2","title":PASS_TITLE,"replyCount":3,"createdAt":"2026-12-08T10:58:00.000Z","safetyStatus":"pass"}],"nextCursor":None}},None,None),
 ('c-new-blocked','/forum/new',AUTHOR,{"forum.topics.create":BLOCKED_ERR},None,'new'),
 ('c-reply-blocked','/forum/topic-ch253demo',AUTHOR,{"forum.topics.bySlug":topic('pass',PASS_TITLE),"forum.replies.list":EMPTY_PAGE,"forum.replies.create":BLOCKED_ERR},None,'reply'),
 ('c-edit-blocked','/forum/topic-ch253demo/edit',AUTHOR,{"forum.topics.bySlug":topic('pass',PASS_TITLE),"forum.topics.update":BLOCKED_ERR},None,'edit'),
]
async def act(pg, kind):
    form = pg.locator('main form').last
    if kind=='new':
        await form.locator('input').first.fill('新话题：测试拦截文案')
        await form.locator('textarea').first.fill('这段正文会被测试开关判成 risky，提交后表单内容应当保留。')
    elif kind=='reply':
        await form.locator('textarea').first.fill('这条回帖会被判成 risky，提交后文字仍在。')
    elif kind=='edit':
        await form.locator('textarea').first.fill('改写后的正文，保存时被判成 risky。')
    await form.locator('button[type=submit]').first.click()
    await pg.wait_for_timeout(800)
async def main():
    from playwright.async_api import async_playwright
    res=[]
    async with async_playwright() as p:
        b=await p.chromium.launch()
        for name,path,user,over,hold,action in CASES:
            if ONLY and name not in ONLY: continue
            for w in [1440,375]:
                for lang in ['zh','en']:
                    ctx=await b.new_context(**shot.VP[w], reduced_motion=('reduce' if os.environ.get('RM') else 'no-preference'))
                    init=f"localStorage.setItem('cardhub:locale','{shot.LOC[lang]}');"
                    if user: init+="localStorage.setItem('cardhub:session',"+json.dumps(json.dumps({"token":"fake.jwt.token","user":user}))+");"
                    await ctx.add_init_script(init)
                    fx={**base_fx(user),**over}; leaked=[]; calls=[]
                    def mk(fx, leaked, calls):
                      async def handle(route, *_):
                          u=urlparse(route.request.url); procs=unquote(u.path.split('/trpc/')[1]).split(',')
                          calls.append(route.request.method+' '+','.join(procs))
                          if hold and hold in procs: return  # never answers: loading state
                          out=[]; status=200
                          for pr in procs:
                              v=fx.get(pr)
                              if v is None:
                                  leaked.append(pr); v=err("INTERNAL_SERVER_ERROR",500)
                              if isinstance(v,dict) and v.get("__err"): out.append(v["body"]); status=max(status,v["status"])
                              else: out.append({"result":{"data":v}})
                          await route.fulfill(status=status if len(procs)==1 else 207 if status!=200 else 200,content_type='application/json',body=json.dumps(out))
                      return handle
                    await ctx.route('**/trpc/**',mk(fx,leaked,calls))
                    pg=await ctx.new_page(); await pg.goto(BASE+path)
                    await pg.wait_for_timeout(2500)
                    if action: await act(pg, action)
                    html=await pg.evaluate("document.documentElement.outerHTML")
                    r={'file':f'{name}_{w}_{lang}.png','name':name,'w':w,'lang':lang,
                       'h1':await pg.evaluate("()=>[...document.querySelectorAll('h1')].map(h=>h.textContent.trim())"),
                       'title':await pg.title(),
                       'robots':await pg.evaluate("()=>document.querySelector('meta[name=robots]')?.content||null"),
                       'lang_attr':await pg.evaluate("()=>document.documentElement.lang"),
                       'crumbs':await pg.evaluate("()=>[...document.querySelectorAll('nav ol li')].map(l=>l.textContent.replace('/','').trim())"),
                       'alerts':await pg.evaluate("()=>[...document.querySelectorAll('[role=alert]')].map(a=>a.textContent.trim()).filter(Boolean)"),
                       'reviewTags':await pg.evaluate("()=>[...document.querySelectorAll('span')].filter(s=>/^(审核中|Under review)$/.test(s.textContent.trim())).length"),
                       'newTopicLink':await pg.evaluate("()=>[...document.querySelectorAll('main a[href=\"/forum/new\"]')].map(a=>a.textContent.trim())"),
                       'leakTitle':html.count(LEAK_TITLE)+html.count(LEAK_BODY),
                       'forms':await pg.evaluate("()=>document.querySelectorAll('main form, main textarea, main input').length"),
                       'scroll_ok':await pg.evaluate("()=>document.documentElement.scrollWidth<=window.innerWidth"),
                       'unmocked':sorted(set(leaked)),'writes':[c for c in calls if not c.startswith('GET')]}
                    if action: r['fieldValues']=await pg.evaluate("()=>[...document.querySelectorAll('main form textarea')].map(t=>t.value)")
                    await pg.screenshot(path=os.path.join(OUT,r['file']),full_page=True)
                    await pg.add_script_tag(path=AXE)
                    r['axe']=await pg.evaluate("async()=>(await axe.run(document,{runOnly:['wcag2a','wcag2aa','wcag21aa','wcag22aa','best-practice']})).violations.filter(x=>x.impact!=='minor').map(x=>x.id+' '+x.nodes.length)")
                    res.append(r); print(json.dumps(r,ensure_ascii=False),flush=True); await ctx.close()
        await b.close()
    json.dump(res,open(OUT+'/results.json','w'),ensure_ascii=False,indent=1)
asyncio.run(main())
