import asyncio, json, os, sys, importlib.util
spec=importlib.util.spec_from_file_location('s','/workspace/ch253-shots/shots.py')
src=open('/workspace/ch253-shots/shots.py').read().split('async def act(')[0]
ns={}; exec(src.replace("BASE=sys.argv[1]; OUT=sys.argv[2]; ONLY=sys.argv[3].split(',') if len(sys.argv)>3 else None","BASE='http://localhost:5293'; OUT='/workspace/ch253-shots/kbd'; ONLY=None"), ns)
async def main():
    from playwright.async_api import async_playwright
    out={}
    async with async_playwright() as p:
        b=await p.chromium.launch()
        async def page_for(name, theme='light', w=1440):
            case=[c for c in ns['CASES'] if c[0]==name][0]
            _,path,user,over,hold,action=case
            ctx=await b.new_context(**ns['shot'].VP[w])
            init="localStorage.setItem('cardhub:locale','zh-CN');localStorage.setItem('cardhub:theme','"+theme+"');"
            init+="localStorage.setItem('cardhub:session',"+json.dumps(json.dumps({"token":"fake.jwt.token","user":user}))+");"
            await ctx.add_init_script(init)
            fx={**ns['base_fx'](user),**over}
            async def handle(route,*_):
                from urllib.parse import urlparse, unquote
                procs=unquote(urlparse(route.request.url).path.split('/trpc/')[1]).split(',')
                body=[]; st=200
                for pr in procs:
                    v=fx.get(pr) or ns['err']("INTERNAL_SERVER_ERROR",500)
                    if v.get('__err'): body.append(v['body']); st=v['status']
                    else: body.append({"result":{"data":v}})
                await route.fulfill(status=st,content_type='application/json',body=json.dumps(body))
            await ctx.route('**/trpc/**',handle)
            pg=await ctx.new_page(); await pg.goto(ns['BASE']+path); await pg.wait_for_timeout(2500)
            return ctx,pg
        ctx,pg=await page_for('a-blocked-detail')
        seq=[]
        for i in range(30):
            await pg.keyboard.press('Tab')
            t=await pg.evaluate("()=>{const e=document.activeElement;return (e.tagName+'|'+(e.getAttribute('href')||'')+'|'+e.textContent.trim().slice(0,20))}")
            seq.append(t)
            if '/forum/new' in t and 'main' and t.startswith('A|/forum/new'):
                inmain=await pg.evaluate("()=>!!document.activeElement.closest('main')")
                if inmain: break
        ring=await pg.evaluate("()=>{const cs=getComputedStyle(document.activeElement);return {boxShadow:cs.boxShadow,outline:cs.outlineStyle,h:document.activeElement.getBoundingClientRect().height}}")
        await pg.screenshot(path='/workspace/ch253-shots/web/kbd-focus-new-topic_1440_zh.png')
        await pg.keyboard.press('Enter'); await pg.wait_for_timeout(800)
        out['tabSequence']=seq; out['focusStyle']=ring; out['afterEnter']=await pg.evaluate("location.pathname")
        crumbs=await pg.evaluate("()=>0")
        await ctx.close()
        # dark mode colors and axe for the tag and blocked box
        AXE=ns['AXE']
        for name in ['b-review-detail','a-blocked-detail']:
            for theme in ['light','dark']:
                ctx,pg=await page_for(name,theme)
                col=await pg.evaluate("""()=>{const pick=e=>e&&({fg:getComputedStyle(e).color,bg:getComputedStyle(e).backgroundColor});
                  const tag=[...document.querySelectorAll('span')].find(s=>/^(审核中)$/.test(s.textContent.trim()));
                  const box=document.querySelector('[role=alert]');return {tag:pick(tag),alert:pick(box),dark:document.documentElement.classList.contains('dark')||document.documentElement.dataset.theme}}""")
                await pg.add_script_tag(path=AXE)
                ax=await pg.evaluate("async()=>(await axe.run(document,{runOnly:['wcag2a','wcag2aa','wcag21aa','wcag22aa']})).violations.map(x=>x.id+' '+x.nodes.length)")
                out[name+'-'+theme]={'colors':col,'axe':ax}
                await pg.screenshot(path=f'/workspace/ch253-shots/web/{name}-dark-check_{theme}_1440_zh.png') if theme=='dark' else None
                await ctx.close()
        await b.close()
    print(json.dumps(out,ensure_ascii=False,indent=1))
    json.dump(out,open('/workspace/ch253-shots/web/kbd-dark.json','w'),ensure_ascii=False,indent=1)
asyncio.run(main())
