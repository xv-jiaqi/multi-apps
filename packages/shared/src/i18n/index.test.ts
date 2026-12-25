import { describe, expect, it } from 'vitest';
import { slugSchema } from '../zod';
import { appErrorMessage, fieldErrorCodes, fieldErrorMessage, t } from './index';

const counts = [0, 1, 2] as const;

function searchSummary(locale: 'zh-CN' | 'en-US', cards: number, series: number): string {
  return t(locale, 'search.resultsSummary', {
    cards: t(locale, 'search.summary.cards', { count: cards }),
    series: t(locale, 'search.summary.series', { count: series }),
    results: t(locale, 'form.resultsCount', { count: cards + series }),
  });
}

describe('field error codes', () => {
  it('maps slug_format and hides unknown codes', () => {
    const parsed = slugSchema.safeParse('Not A Slug');
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues[0]?.message).toBe('slug_format');
    expect(fieldErrorMessage('zh-CN', 'slug_format')).toBe('只能用小写字母、数字和短横线');
    expect(fieldErrorMessage('en-US', 'slug_format')).toBe(
      'Use lowercase letters, numbers, and hyphens only.',
    );
    expect(fieldErrorMessage('zh-CN', 'not_a_mapped_code')).toBe('出了点问题，请稍后再试');
    expect(fieldErrorMessage('en-US', 'not_a_mapped_code')).toBe(
      'Something went wrong. Try again later.',
    );
    expect(fieldErrorMessage('zh-CN', 'not_a_mapped_code')).not.toContain('not_a_mapped_code');
    expect(fieldErrorMessage('en-US', 'Must be a kebab-case slug')).toBe(
      'Something went wrong. Try again later.',
    );
    expect(fieldErrorMessage('zh-CN', undefined)).toBe('出了点问题，请稍后再试');
  });

  it('gives every field code a sentence in both languages', () => {
    const codes = fieldErrorCodes('zh-CN');
    expect(codes).toEqual(fieldErrorCodes('en-US'));
    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes) {
      expect(code).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/);
      const zh = fieldErrorMessage('zh-CN', code);
      const en = fieldErrorMessage('en-US', code);
      expect(zh.endsWith('。')).toBe(false);
      expect(en.endsWith('.')).toBe(true);
      expect(zh).not.toContain(code);
      expect(en.toLowerCase()).not.toContain(code);
      expect(zh).not.toBe('出了点问题，请稍后再试');
      expect(zh).not.toContain('最长');
      expect(zh).not.toContain('须为');
      expect(zh).not.toMatch(/需以|需留空/);
      expect(zh).not.toMatch(/\d 字$/);
      expect(zh).not.toContain('位');
    }
    expect(fieldErrorMessage('en-US', 'invalid')).toBe(fieldErrorMessage('en-US', 'invalid_union'));
    expect(fieldErrorMessage('zh-CN', 'price_needs_currency')).toBe('先选货币，再填价格区间');
    expect(fieldErrorMessage('en-US', 'currency_format')).toBe(
      'Use a 3-letter uppercase currency code.',
    );
    expect(fieldErrorMessage('zh-CN', 'identifier_too_short')).toBe('邮箱或用户名不能为空');
    expect(fieldErrorMessage('zh-CN', 'description_too_long')).toBe('简介最多 5000 个字符');
    expect(fieldErrorMessage('en-US', 'description_too_long')).toBe(
      'Use at most 5000 characters for the description.',
    );
    expect(fieldErrorMessage('zh-CN', 'reason_too_short')).toBe('原因至少 4 个字符');
    expect(fieldErrorMessage('en-US', 'reason_too_short')).toBe(
      'Use at least 4 characters for the reason.',
    );
    expect(fieldErrorMessage('zh-CN', 'collection_quantity')).toBe('数量只能是 0 到 99 的整数');
    expect(fieldErrorMessage('en-US', 'collection_quantity')).toBe(
      'Enter a whole number from 0 to 99.',
    );
    expect(t('en-US', 'error.app.TOO_MANY_REQUESTS')).toBe('Too many actions. Try again later.');
    expect(t('zh-CN', 'error.app.TOO_MANY_REQUESTS')).toBe('操作太频繁，请稍后再试');
    expect(t('zh-CN', 'error.app.MAIL_NOT_CONFIGURED')).toBe(
      '邮件服务未配置，请稍后再试或联系管理员',
    );
    expect(t('en-US', 'error.app.MAIL_NOT_CONFIGURED')).toBe(
      'Mail is not configured. Try again later or contact an administrator.',
    );
    expect(t('zh-CN', 'error.app.RESET_TOKEN_INVALID')).toBe('重置链接无效或已过期，请重新申请');
    expect(t('en-US', 'error.app.RESET_TOKEN_INVALID')).toBe(
      'This reset link is invalid or has expired. Request a new one.',
    );
    expect(t('zh-CN', 'error.app.UPLOADS_NOT_CONFIGURED')).toBe(
      '上传未配置，请稍后再试或联系管理员',
    );
    expect(t('en-US', 'error.app.UPLOADS_NOT_CONFIGURED')).toBe(
      'Uploads are not configured. Try again later or contact an administrator.',
    );
    expect(t('zh-CN', 'error.app.UPLOADS_NOT_CONFIGURED')).not.toMatch(/OSS_|ACCESS_KEY/);
    expect(t('en-US', 'error.app.UPLOADS_NOT_CONFIGURED')).not.toMatch(/OSS_|ACCESS_KEY/);
    expect(t('zh-CN', 'error.app.MINIAPP_NOT_CONFIGURED')).toBe(
      '小程序登录未配置，请稍后再试或联系管理员',
    );
    expect(t('en-US', 'error.app.MINIAPP_NOT_CONFIGURED')).toBe(
      'Mini program login is not configured. Try again later or contact an administrator.',
    );
    expect(t('zh-CN', 'error.app.MINIAPP_NOT_CONFIGURED')).not.toMatch(
      /WECHAT_|APP_SECRET|openid|session_key/i,
    );
    expect(t('en-US', 'error.app.MINIAPP_NOT_CONFIGURED')).not.toMatch(
      /WECHAT_|APP_SECRET|openid|session_key/i,
    );
  });
});

describe('app error copy', () => {
  it('maps a known code and hides unknown codes behind the generic sentence', () => {
    expect(appErrorMessage('zh-CN', 'VALIDATION')).toBe('填写的内容不符合要求，请修改后再试');
    expect(appErrorMessage('en-US', 'VALIDATION')).toBe(
      'Some fields need to be changed before you can continue.',
    );
    expect(appErrorMessage('zh-CN', 'MAIL_NOT_CONFIGURED')).toBe(
      '邮件服务未配置，请稍后再试或联系管理员',
    );
    expect(appErrorMessage('en-US', 'MAIL_NOT_CONFIGURED')).toBe(
      'Mail is not configured. Try again later or contact an administrator.',
    );
    expect(appErrorMessage('zh-CN', 'RESET_TOKEN_INVALID')).toBe(
      '重置链接无效或已过期，请重新申请',
    );
    expect(appErrorMessage('en-US', 'RESET_TOKEN_INVALID')).toBe(
      'This reset link is invalid or has expired. Request a new one.',
    );
    expect(appErrorMessage('zh-CN', 'UPLOADS_NOT_CONFIGURED')).toBe(
      '上传未配置，请稍后再试或联系管理员',
    );
    expect(appErrorMessage('en-US', 'UPLOADS_NOT_CONFIGURED')).toBe(
      'Uploads are not configured. Try again later or contact an administrator.',
    );
    expect(appErrorMessage('zh-CN', 'MINIAPP_NOT_CONFIGURED')).toBe(
      '小程序登录未配置，请稍后再试或联系管理员',
    );
    expect(appErrorMessage('en-US', 'MINIAPP_NOT_CONFIGURED')).toBe(
      'Mini program login is not configured. Try again later or contact an administrator.',
    );
    expect(appErrorMessage('zh-CN', 'NOT_A_REAL_CODE')).toBe('出了点问题，请稍后再试');
    expect(appErrorMessage('zh-CN', undefined)).toBe('出了点问题，请稍后再试');
    expect(appErrorMessage('zh-CN', 'VALIDATION')).not.toContain('VALIDATION');
    expect(appErrorMessage('en-US', 'INTERNAL_SERVER_ERROR')).toBe(
      'Something went wrong. Try again later.',
    );
    expect(appErrorMessage('en-US', 'UNKNOWN')).toBe('Something went wrong. Try again later.');
    expect(appErrorMessage('zh-CN', 'UNKNOWN')).toBe(
      appErrorMessage('zh-CN', 'INTERNAL_SERVER_ERROR'),
    );
    expect(appErrorMessage('en-US', 'NOT_A_REAL_CODE')).toBe(
      'Something went wrong. Try again later.',
    );
    expect(appErrorMessage('en-US', undefined)).toBe('Something went wrong. Try again later.');
    expect(appErrorMessage('en-US', 'NOT_A_REAL_CODE')).not.toContain('出了点问题');
  });
});

describe('search result plurals', () => {
  it('uses one result for 1 and results for 0 and 2 in English', () => {
    expect(t('en-US', 'form.resultsCount', { count: 0 })).toBe('0 results');
    expect(t('en-US', 'form.resultsCount', { count: 1 })).toBe('1 result');
    expect(t('en-US', 'form.resultsCount', { count: 2 })).toBe('2 results');
  });

  it('keeps the Chinese result sentence for 0, 1, and 2', () => {
    for (const count of counts) {
      expect(t('zh-CN', 'form.resultsCount', { count })).toBe(`找到 ${count} 条结果`);
    }
  });

  it('pluralizes the /search summary in English and keeps the Chinese sentence', () => {
    expect(searchSummary('en-US', 0, 0)).toBe('0 results. Found 0 cards and 0 series.');
    expect(searchSummary('en-US', 1, 0)).toBe('1 result. Found 1 card and 0 series.');
    expect(searchSummary('en-US', 2, 1)).toBe('3 results. Found 2 cards and 1 series.');
    expect(searchSummary('zh-CN', 0, 0)).toBe('找到 0 张卡牌、0 个系列');
    expect(searchSummary('zh-CN', 1, 0)).toBe('找到 1 张卡牌、0 个系列');
    expect(searchSummary('zh-CN', 2, 1)).toBe('找到 2 张卡牌、1 个系列');
  });
});

describe('homepage copy', () => {
  it('uses the fixed CH-207 homepage description in each language', () => {
    const zh =
      'Cardhub 是卡牌百科和社区：按系列查卡牌资料、搜索卡牌，在论坛讨论，在交易板发布买卖。';
    const en =
      'Cardhub is a trading card encyclopedia and community: browse series and card pages, search cards, talk in the forum, and post on the trading board.';
    expect(t('zh-CN', 'meta.home')).toBe(zh);
    expect(t('en-US', 'meta.home')).toBe(en);
    expect(t('zh-CN', 'welcome.cta.search')).toBe('搜索卡牌');
    expect(t('en-US', 'welcome.cta.search')).toBe('Search cards');
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    expect([...segmenter.segment(zh)].length).toBe(46);
    expect([...segmenter.segment(en)].length).toBe(147);
  });

  it('pluralizes the homepage card count in English', () => {
    expect(t('en-US', 'home.hero.cardCount', { count: 1 })).toBe('1 card');
    expect(t('en-US', 'home.hero.cardCount', { count: 0 })).toBe('0 cards');
    expect(t('en-US', 'home.hero.cardCount', { count: 2 })).toBe('2 cards');
    expect(t('zh-CN', 'home.hero.cardCount', { count: 1 })).toBe('1 张卡牌');
  });
});

describe('other count copy', () => {
  it('pluralizes English nouns that agree with {count}', () => {
    expect(t('en-US', 'series.list.total', { count: 1 })).toBe('1 card');
    expect(t('en-US', 'series.list.total', { count: 0 })).toBe('0 cards');
    expect(t('en-US', 'series.list.total', { count: 2 })).toBe('2 cards');
    expect(t('en-US', 'series.list.found', { count: 1 })).toBe('1 card found');
    expect(t('en-US', 'series.list.found', { count: 2 })).toBe('2 cards found');
    expect(t('zh-CN', 'series.list.total', { count: 1 })).toBe('共 1 张');
    expect(t('zh-CN', 'series.list.found', { count: 1 })).toBe('找到 1 张');

    expect(t('en-US', 'series.cardCount', { count: 1 })).toBe('1 card inside');
    expect(t('en-US', 'series.cardCount', { count: 0 })).toBe('0 cards inside');
    expect(t('en-US', 'series.cardCount', { count: 2 })).toBe('2 cards inside');

    expect(t('en-US', 'forum.list.replyCount', { count: 1 })).toBe('1 reply');
    expect(t('en-US', 'forum.list.replyCount', { count: 2 })).toBe('2 replies');

    expect(t('en-US', 'forum.detail.repliesTitle', { count: 1 })).toBe('Reply (1)');
    expect(t('en-US', 'forum.detail.repliesTitle', { count: 0 })).toBe('Replies (0)');

    expect(t('en-US', 'forum.detail.repliesLoaded', { count: 1 })).toBe('Loaded 1 reply');
    expect(t('en-US', 'forum.detail.repliesLoaded', { count: 2 })).toBe('Loaded 2 replies');

    expect(t('en-US', 'search.cardsHeading', { count: 1 })).toBe('Card (1)');
    expect(t('en-US', 'search.cardsHeading', { count: 2 })).toBe('Cards (2)');
    expect(t('en-US', 'search.seriesHeading', { count: 1 })).toBe('Series (1)');

    expect(t('en-US', 'admin.users.total', { count: 1 })).toBe('1 user');
    expect(t('en-US', 'admin.users.total', { count: 0 })).toBe('0 users');
    expect(t('en-US', 'admin.users.total', { count: 2 })).toBe('2 users');
    expect(t('zh-CN', 'admin.users.total', { count: 1 })).toBe('共 1 位用户');
    expect(t('zh-CN', 'admin.users.total', { count: 2 })).toBe('共 2 位用户');

    expect(t('en-US', 'admin.count.cards', { count: 1 })).toBe('1 card');
    expect(t('en-US', 'admin.count.comments', { count: 0 })).toBe('0 comments');
    expect(t('en-US', 'admin.count.seriesComments', { count: 2 })).toBe('2 series comments');

    expect(t('en-US', 'admin.attrs.atLimit', { count: 1, max: 40 })).toBe(
      'This card has 1 attribute (limit 40)',
    );
    expect(t('en-US', 'admin.attrs.atLimit', { count: 2, max: 40 })).toBe(
      'This card has 2 attributes (limit 40)',
    );
    expect(t('en-US', 'admin.import.blocked', { count: 1 })).toBe('Fix 1 error before importing');
    expect(t('en-US', 'admin.import.blocked', { count: 2 })).toBe('Fix 2 errors before importing');
    expect(t('en-US', 'admin.import.summary.errors', { count: 1 })).toBe('1 error');
    expect(t('en-US', 'admin.import.summary.cards', { count: 1 })).toBe('1 new card');
    expect(t('en-US', 'trade.filter.toggleCount', { count: 1 })).toBe('Filter & sort (1)');
    expect(t('en-US', 'trade.filter.toggleCount', { count: 2 })).toBe('Filters & sort (2)');
  });

  it('keeps Chinese count sentences the same for 0, 1, and 2', () => {
    for (const count of counts) {
      expect(t('zh-CN', 'series.cardCount', { count })).toBe(`收录 ${count} 张卡牌`);
      expect(t('zh-CN', 'forum.list.replyCount', { count })).toBe(`${count} 条回帖`);
      expect(t('zh-CN', 'forum.detail.repliesTitle', { count })).toBe(`回帖（${count}）`);
      expect(t('zh-CN', 'forum.detail.repliesLoaded', { count })).toBe(`已加载 ${count} 条回帖`);
      expect(t('zh-CN', 'search.cardsHeading', { count })).toBe(`卡牌（${count}）`);
      expect(t('zh-CN', 'search.seriesHeading', { count })).toBe(`系列（${count}）`);
      expect(t('zh-CN', 'admin.count.cards', { count })).toBe(`${count} 张卡牌`);
      expect(t('zh-CN', 'admin.count.comments', { count })).toBe(`${count} 条评论`);
      expect(t('zh-CN', 'admin.attrs.atLimit', { count, max: 40 })).toBe(
        `已有 ${count} 个属性，最多 40 个`,
      );
      expect(t('zh-CN', 'admin.import.blocked', { count })).toBe(
        `有 ${count} 处错误，修正后才能导入`,
      );
      expect(t('zh-CN', 'trade.filter.toggleCount', { count })).toBe(`筛选与排序（${count}）`);
    }
  });
});

describe('CH-253 content safety copy', () => {
  it('uses one blocked-submit sentence that tells the author the next step (§11-2)', () => {
    expect(appErrorMessage('zh-CN', 'CONTENT_BLOCKED')).toBe(
      '内容未通过审核，没有发布。修改内容后可以重新提交。',
    );
    expect(appErrorMessage('en-US', 'CONTENT_BLOCKED')).toBe(
      "This didn't pass review and wasn't published. Edit your text and submit again.",
    );
  });

  it('keeps content.blocked and adds the blocked topic notice keys (§5)', () => {
    expect(t('zh-CN', 'content.blocked')).toBe('内容未通过审核，没有发布。');
    expect(t('en-US', 'content.blocked')).toBe("This didn't pass review and wasn't published.");
    expect(t('zh-CN', 'forum.blocked.hint')).toBe(
      '只有你能看到这条提示。删除这个话题，或者改写后发布新话题。',
    );
    expect(t('en-US', 'forum.blocked.hint')).toBe(
      'Only you can see this. Delete this topic, or rewrite it and post a new topic.',
    );
    expect(t('zh-CN', 'forum.blocked.crumb')).toBe('未发布的话题');
    expect(t('en-US', 'forum.blocked.crumb')).toBe('Unpublished topic');
  });
});
