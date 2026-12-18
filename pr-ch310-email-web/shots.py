import asyncio, json, hashlib, secrets, subprocess, os, socket
from playwright.async_api import async_playwright
BASE='http://localhost:5173'
API='http://localhost:4000'
OUT='/workspace/wt-email-web-notes/shots'
AXE='/workspace/wt-email-web/node_modules/.pnpm/axe-core@4.14.0/node_modules/axe-core/axe.min.js'
os.makedirs(OUT, exist_ok=True)
results={}
axe={}

def sql(q):
    return subprocess.run(['psql','postgresql://cardhub@127.0.0.1:55461/cardhub_test','-Atc',q],capture_output=True,text=True).stdout.strip()

def clear_rl():
    s=socket.create_connection(('127.0.0.1',6401))
    s.sendall(b'KEYS cardhub:mailrl*\r\n'); keys=[k for k in s.recv(1<<20).decode().split('\r\n') if k.startswith('cardhub:')]; s.close()
    if not keys: return
    s=socket.create_connection(('127.0.0.1',6401))
    out=b'*%d\r\n' % (len(keys)+1) + b'$3\r\nDEL\r\n'
    for k in keys: out+=b'$%d\r\n%s\r\n' % (len(k),k.encode())
    s.sendall(out); s.recv(100); s.close()

def mint(uid, purpose):
    tok=secrets.token_urlsafe(32)
    sql("insert into email_tokens (id,\"userId\",purpose,\"tokenHash\",\"expiresAt\",\"createdAt\") values (gen_random_uuid(),'%s','%s','%s',now()+interval '15 minutes',now())" % (uid,purpose,hashlib.sha256(tok.encode()).hexdigest()))
    return tok

L={'zh':{'forgot':'发送重置链接','reset':'重置密码','send':'发送验证邮件','login':'登录'},
   'en':{'forgot':'Send reset link','reset':'Reset password','send':'Send verification email','login':'Sign in'}}

async def new_page(b, width, lang, session=None):
    ctx=await b.new_context(viewport={'width':width,'height':900 if width>400 else 812}, device_scale_factor=1)
    loc='zh-CN' if lang=='zh' else 'en-US'
    init="localStorage.setItem('cardhub:locale','%s');" % loc
    if session: init+="localStorage.setItem('cardhub:session', JSON.stringify(%s));" % json.dumps(session)
    await ctx.add_init_script(init)
    pg=await ctx.new_page()
    return ctx, pg

async def shot(pg, name, width, lang, full=True):
    await pg.wait_for_timeout(300)
    fn='%s/%s-%d-%s.png' % (OUT,name,width,lang)
    await pg.screenshot(path=fn, full_page=full)
    await pg.evaluate(open(AXE).read())
    r=await pg.evaluate("async () => { const r = await axe.run(document, {runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}); return r.violations.map(v=>({id:v.id, n:v.nodes.length, t:v.nodes.map(n=>n.target.join(' '))})); }")
    overflow=await pg.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth")
    htmllang=await pg.evaluate("document.documentElement.lang")
    axe['%s-%d-%s'%(name,width,lang)]={'violations':r,'hscroll':overflow,'lang':htmllang,'url':pg.url.replace(BASE,'')}

async def register(ctx, prefix):
    suffix=secrets.token_hex(4)
    email=prefix+'-'+suffix+'@cardhub.test'
    r=await ctx.request.post(API+'/trpc/auth.register', data={'email':email,'username':prefix[0]+suffix,'password':'correct-horse'})
    j=await r.json()
    if 'result' not in j: print('register failed', r.status, j, flush=True)
    d=j['result']['data']
    return email, d['user'], d['token']

async def delay_route(pg, proc, ms=6000):
    async def h(route):
        await asyncio.sleep(ms/1000)
        try:
            await route.continue_()
        except Exception:
            pass
    await pg.route('**/trpc/*%s*' % proc, h)

async def fail_route(pg, proc, status, body):
    async def h(route):
        await route.fulfill(status=status, content_type='application/json', body=json.dumps(body))
    await pg.route('**/trpc/*%s*' % proc, h)

def err(code, http, app):
    return [{'error':{'message':'x','code':-32603,'data':{'code':code,'httpStatus':http,'appCode':app,'path':''}}}]

async def combo(b, width, lang):
    t=L[lang]
    # login
    ctx,pg=await new_page(b,width,lang)
    await pg.goto(BASE+'/login'); await pg.locator('a[href="/forgot-password"]').wait_for()
    await shot(pg,'login-forgot-link',width,lang)
    email,user,token=await register(ctx,'shot')
    uid=user['id']
    # verify loading
    vt=mint(uid,'VERIFY_EMAIL')
    await delay_route(pg,'verifyEmail')
    await pg.goto(BASE+'/verify-email?token='+vt); await pg.locator('[role=status]').first.wait_for()
    await shot(pg,'verify-loading',width,lang)
    await pg.unroute('**/trpc/*verifyEmail*')
    await pg.wait_for_url('**/verify-email?verified=1', timeout=15000)
    await shot(pg,'verify-success',width,lang)
    results['verify-success-url-%d-%s'%(width,lang)]=pg.url.replace(BASE,'')
    # verify success signed in
    ctx2,pg2=await new_page(b,width,lang,{'token':token,'user':user})
    await pg2.goto(BASE+'/verify-email?verified=1'); await pg2.locator('h1').wait_for()
    await shot(pg2,'verify-success-signed-in',width,lang)
    await ctx2.close()
    # invalid
    await pg.goto(BASE+'/verify-email?token=not-a-valid-token'); await pg.wait_for_url(BASE+'/verify-email', timeout=10000)
    await pg.wait_for_timeout(500)
    await shot(pg,'verify-invalid',width,lang)
    results['verify-invalid-url-%d-%s'%(width,lang)]=pg.url.replace(BASE,'')
    # missing
    await pg.goto(BASE+'/verify-email'); await pg.locator('h1').wait_for()
    await shot(pg,'verify-missing-token',width,lang)
    # network failure
    vt2=mint(uid,'VERIFY_EMAIL')
    async def abort(route): await route.abort('failed')
    await pg.route('**/trpc/*verifyEmail*', abort)
    await pg.goto(BASE+'/verify-email?token='+vt2); await pg.locator('[role=alert]').first.wait_for()
    await shot(pg,'verify-network-error',width,lang)
    results['verify-error-focus-%d-%s'%(width,lang)]=await pg.evaluate("document.activeElement.tagName+':'+(document.activeElement.textContent||'')")
    await pg.unroute('**/trpc/*verifyEmail*')
    # forgot empty
    await pg.goto(BASE+'/forgot-password'); await pg.locator('input[type=email]').wait_for()
    await shot(pg,'forgot-empty',width,lang)
    await pg.fill('input[type=email]','not-an-email')
    await pg.get_by_role('button', name=t['forgot']).click()
    await pg.locator('#\\3something').count()
    await pg.locator('[aria-invalid=true]').wait_for()
    await shot(pg,'forgot-validation-error',width,lang)
    # forgot loading
    await delay_route(pg,'requestPasswordReset')
    await pg.fill('input[type=email]', email)
    await pg.get_by_role('button', name=t['forgot']).click()
    await pg.locator('form[aria-busy=true]').wait_for()
    await shot(pg,'forgot-loading',width,lang)
    await pg.unroute('**/trpc/*requestPasswordReset*')
    await pg.locator('[role=status][tabindex="-1"]').wait_for(timeout=15000)
    await shot(pg,'forgot-success',width,lang)
    # unknown email
    await pg.goto(BASE+'/forgot-password'); await pg.locator('input[type=email]').wait_for()
    clear_rl()
    await pg.fill('input[type=email]', 'nobody-'+secrets.token_hex(3)+'@cardhub.test')
    await pg.get_by_role('button', name=t['forgot']).click()
    await pg.locator('[role=status][tabindex="-1"]').wait_for()
    await shot(pg,'forgot-success-unknown-email',width,lang)
    results['forgot-unknown-focus-%d-%s'%(width,lang)]=await pg.evaluate("document.activeElement.getAttribute('role')+'|'+document.activeElement.textContent")
    # forgot TOO_MANY_REQUESTS mocked
    await pg.goto(BASE+'/forgot-password'); await pg.locator('input[type=email]').wait_for()
    await fail_route(pg,'requestPasswordReset',429,err('TOO_MANY_REQUESTS',429,'TOO_MANY_REQUESTS'))
    await pg.fill('input[type=email]', email)
    await pg.get_by_role('button', name=t['forgot']).click()
    await pg.locator('[role=status][tabindex="-1"]').wait_for()
    await shot(pg,'forgot-rate-limited-same-as-success',width,lang)
    await pg.unroute('**/trpc/*requestPasswordReset*')
    # forgot mail not configured
    await pg.goto(BASE+'/forgot-password'); await pg.locator('input[type=email]').wait_for()
    await fail_route(pg,'requestPasswordReset',503,err('SERVICE_UNAVAILABLE',503,'MAIL_NOT_CONFIGURED'))
    await pg.fill('input[type=email]', email)
    await pg.get_by_role('button', name=t['forgot']).click()
    await pg.locator('[role=alert]').wait_for()
    await shot(pg,'forgot-mail-not-configured',width,lang)
    await pg.unroute('**/trpc/*requestPasswordReset*')
    # forgot failure
    await pg.goto(BASE+'/forgot-password'); await pg.locator('input[type=email]').wait_for()
    await pg.route('**/trpc/*requestPasswordReset*', abort)
    await pg.fill('input[type=email]', email)
    await pg.get_by_role('button', name=t['forgot']).click()
    await pg.locator('[role=alert]').wait_for()
    await shot(pg,'forgot-network-error',width,lang)
    await pg.unroute('**/trpc/*requestPasswordReset*')
    # reset empty
    rt=mint(uid,'RESET_PASSWORD')
    await pg.goto(BASE+'/reset-password?token='+rt); await pg.locator('form').wait_for()
    await shot(pg,'reset-empty',width,lang)
    results['reset-autocomplete-%d-%s'%(width,lang)]=await pg.evaluate("[...document.querySelectorAll('input[id^=reset-password]')].map(i=>i.id+'='+i.autocomplete).join(',')")
    await pg.get_by_role('button', name=t['reset'], exact=True).click()
    await pg.locator('[aria-invalid=true]').first.wait_for()
    await shot(pg,'reset-validation-error',width,lang)
    results['reset-validation-focus-%d-%s'%(width,lang)]=await pg.evaluate("document.activeElement.id")
    pw=pg.locator('input[id^=reset-password]')
    await pw.nth(0).fill('new-horse-123'); await pw.nth(1).fill('new-horse-123')
    await delay_route(pg,'resetPassword')
    await pg.get_by_role('button', name=t['reset'], exact=True).click()
    await pg.locator('form[aria-busy=true]').wait_for()
    await shot(pg,'reset-loading',width,lang)
    await pg.unroute('**/trpc/*resetPassword*')
    # reset failure
    rt2=mint(uid,'RESET_PASSWORD')
    await pg.goto(BASE+'/reset-password?token='+rt2); await pg.locator('form').wait_for()
    await pg.route('**/trpc/*resetPassword*', abort)
    pw=pg.locator('input[id^=reset-password]')
    await pw.nth(0).fill('new-horse-123'); await pw.nth(1).fill('new-horse-123')
    await pg.get_by_role('button', name=t['reset'], exact=True).click()
    await pg.locator('[role=alert]').wait_for()
    await shot(pg,'reset-network-error',width,lang)
    results['reset-error-kept-%d-%s'%(width,lang)]=await pw.nth(0).input_value()
    await pg.unroute('**/trpc/*resetPassword*')
    # reset invalid token
    await pg.goto(BASE+'/reset-password?token=bad-reset-token'); await pg.locator('form').wait_for()
    pw=pg.locator('input[id^=reset-password]')
    await pw.nth(0).fill('new-horse-123'); await pw.nth(1).fill('new-horse-123')
    await pg.get_by_role('button', name=t['reset'], exact=True).click()
    await pg.locator('form').wait_for(state='detached')
    await shot(pg,'reset-invalid-token',width,lang)
    await pg.goto(BASE+'/reset-password'); await pg.locator('h1').wait_for()
    await shot(pg,'reset-missing-token',width,lang)
    # reset success -> login notice
    rt3=mint(uid,'RESET_PASSWORD')
    ctx3,pg3=await new_page(b,width,lang,{'token':token,'user':user})
    await pg3.goto(BASE+'/reset-password?token='+rt3); await pg3.locator('form').wait_for()
    pw=pg3.locator('input[id^=reset-password]')
    await pw.nth(0).fill('newer-horse-456'); await pw.nth(1).fill('newer-horse-456')
    await pg3.get_by_role('button', name=t['reset'], exact=True).click()
    try:
        await pg3.wait_for_url('**/login', timeout=10000)
    except Exception:
        print('reset stuck', pg3.url, (await pg3.locator('main').inner_text())[:500], flush=True)
        raise
    await pg3.locator('[role=status]').wait_for()
    await shot(pg3,'reset-success-login-notice',width,lang)
    results['reset-success-session-cleared-%d-%s'%(width,lang)]=await pg3.evaluate("localStorage.getItem('cardhub:session')")
    results['reset-success-focus-%d-%s'%(width,lang)]=await pg3.evaluate("document.activeElement.getAttribute('role')")
    await ctx3.close()
    await ctx.close()

    # /me
    clear_rl()
    mctx=await b.new_context()
    email2,user2,token2=await register(mctx,'meshot')
    await mctx.close()
    ctx,pg=await new_page(b,width,lang,{'token':token2,'user':user2})
    await pg.goto(BASE+'/me'); await pg.get_by_role('button', name=t['send']).wait_for()
    await shot(pg,'me-unverified-empty',width,lang)
    # rate limited right after registration (5-10)
    await pg.get_by_role('button', name=t['send']).click()
    await pg.locator('[role=alert]').wait_for()
    await shot(pg,'me-rate-limited',width,lang)
    btn=pg.locator('button[aria-disabled=true]')
    results['me-ratelimit-button-%d-%s'%(width,lang)]={'ariaDisabled':await btn.get_attribute('aria-disabled'),'disabled':await btn.get_attribute('disabled'),'h':(await btn.bounding_box())['height']}
    await pg.wait_for_timeout(61000)
    clear_rl()
    await pg.reload(); await pg.get_by_role('button', name=t['send']).wait_for()
    await delay_route(pg,'requestEmailVerification')
    await pg.get_by_role('button', name=t['send']).click()
    await pg.locator('button[aria-busy=true]').wait_for()
    await shot(pg,'me-sending-loading',width,lang)
    await pg.unroute('**/trpc/*requestEmailVerification*')
    await pg.locator('[role=status]').first.wait_for(timeout=15000)
    await shot(pg,'me-sent-success',width,lang)
    btn=pg.locator('button[aria-disabled=true]')
    await btn.focus()
    results['me-sent-button-%d-%s'%(width,lang)]={'ariaDisabled':await btn.get_attribute('aria-disabled'),'focused':await pg.evaluate("document.activeElement===document.querySelector('button[aria-disabled=true]')"),'h':(await btn.bounding_box())['height']}
    await shot(pg,'me-sent-button-focus',width,lang)
    await ctx.close()
    # me errors via mock
    for name,status,body in [('me-mail-not-configured',503,err('SERVICE_UNAVAILABLE',503,'MAIL_NOT_CONFIGURED')),('me-send-failed',503,err('SERVICE_UNAVAILABLE',503,'MAIL_SEND_FAILED')),('me-already-verified',400,err('BAD_REQUEST',400,'ALREADY_VERIFIED'))]:
        ctx,pg=await new_page(b,width,lang,{'token':token2,'user':user2})
        await pg.goto(BASE+'/me'); await pg.get_by_role('button', name=t['send']).wait_for()
        await fail_route(pg,'requestEmailVerification',status,body)
        await pg.get_by_role('button', name=t['send']).click()
        await pg.wait_for_timeout(800)
        await shot(pg,name,width,lang)
        await ctx.close()
    # verified user: no notice
    sql("update users set \"emailVerifiedAt\"=now() where id='%s'" % user2['id'])
    ctx,pg=await new_page(b,width,lang,{'token':token2,'user':user2})
    await pg.goto(BASE+'/me'); await pg.locator('#me-overview-title').wait_for()
    await pg.wait_for_timeout(800)
    results['me-verified-send-buttons-%d-%s'%(width,lang)]=await pg.get_by_role('button', name=t['send']).count()
    await shot(pg,'me-verified-no-notice',width,lang)
    await ctx.close()

async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch()
        for width in (1440,375):
            for lang in ('zh','en'):
                print('combo',width,lang, flush=True)
                await combo(b,width,lang)
        await b.close()
    json.dump({'results':results,'axe':axe}, open(OUT+'/report.json','w'), ensure_ascii=False, indent=1)
asyncio.run(main())
