
import sys, re, os
sys.argv=[sys.argv[0]]+sys.argv[1:]
from suite import *
def run2(tag, port, vw, lang):
    S=f'{OUT}/shots/{tag}-{vw}-{lang}'; os.makedirs(S, exist_ok=True)
    with sync_playwright() as p:
        b=p.chromium.launch()
        ctx,ext=make(b,port,vw,lang,True); pg=goto(ctx,port,'trade')
        pg.evaluate('document.activeElement&&document.activeElement.blur();window.scrollTo(0,0)')
        found=None
        for n in range(40):
            pg.keyboard.press('Tab'); pg.wait_for_timeout(150)
            f=pg.evaluate(FOCUS_JS)
            if f and f.get('id')=='trade-publish-contact': found=f; break
        pg.wait_for_timeout(300)
        pg.screenshot(path=f'{S}/trade-contact-tab-focus.png')
        print('contact', found and (found['hostRect'], found['sv']))
        ctx.close()
        ctx,ext=make(b,port,vw,lang,True,hold=True); pg=goto(ctx,port,'trade-card',3000)
        n=pg.locator('taro-input-core').count()
        pg.locator('taro-input-core').nth(n-1).locator('input').fill('wechat: alice123')
        pg.get_by_role('button').filter(has_text=re.compile('发布|Publish|Post|Submit|提交',re.I)).last.click(); pg.wait_for_timeout(1500)
        pg.evaluate("document.querySelectorAll('taro-input-core')[%d].scrollIntoView({block:'center'})"%(n-1)); pg.wait_for_timeout(300)
        pg.screenshot(path=f'{S}/trade-disabled-contact.png')
        b.close()
run2(sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4])
