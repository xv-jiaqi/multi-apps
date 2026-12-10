import { Injectable, Logger } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import { TRPCError } from '@trpc/server';
import { randomUUID } from 'node:crypto';
import type { ContentSafetyKind, ContentSafetyStatus } from '@prisma/client';
import { APP_ERROR_CODES, t } from '@repo/shared';
import {
  contentSecurityEnvError,
  readContentSecurityEnv,
  type ContentSecurityEnv,
} from '../../config/content-security-env';
import { PrismaService } from '../prisma/prisma.service';
import { contentBlockedError } from './content-blocked';
import { mergeSafetyStatus } from './visibility';
import {
  excerptOf,
  extractHttpsImageUrls,
  splitTextForMsgSecCheck,
  worstTextSuggest,
  type TextSuggest,
} from './image-urls';
import {
  WechatApiSecCheckClient,
  type Code2SessionResult,
  type MediaCheckSubmitResult,
  type MsgSecCheckResult,
  type MsgSecCheckScene,
  type WechatCallFailure,
  type WechatSecCheckClient,
} from './wechat-sec-check.client';

export type ContentSafetyTargetType = 'TOPIC' | 'REPLY' | 'COMMENT' | 'LISTING' | 'REPORT';

const OPENID_MAX_AGE_MS = 2 * 60 * 60 * 1000;

/** Total wait for every msgSecCheck chunk of one write (CH-254). */
export const TEXT_CHECK_BUDGET_MS = 5_000;

/** One submit plus one retry per image (CH-254). */
const MEDIA_SUBMIT_ATTEMPTS = 2;

/**
 * Total wait for every image submit of one write, retries included. Images
 * not submitted in time are marked submit-failed with reason `timeout`.
 */
export const MEDIA_SUBMIT_BUDGET_MS = 5_000;

type CheckFailureStage = 'text' | 'media_submit';

export interface EvaluateWriteInput {
  actorId: string;
  scene: MsgSecCheckScene;
  texts: readonly string[];
  imageUrls?: readonly string[];
  targetType: ContentSafetyTargetType;
}

export interface EvaluateWriteResult {
  safetyStatus: Exclude<ContentSafetyStatus, 'RISKY'>;
  textResult: Exclude<TextSuggest, 'risky'> | 'unchecked';
  excerpt: string;
  pendingMedia: string[];
  openid: string | null;
}

interface ActorRow {
  wechatOpenid: string | null;
  miniappLastSeenAt: Date | null;
  username: string;
}

@Injectable()
export class ContentSecurityService {
  private readonly logger = new Logger(ContentSecurityService.name);
  private envReader: () => ContentSecurityEnv = () => readContentSecurityEnv();
  private wechatOverride: WechatSecCheckClient | undefined;
  private code2SessionOverride:
    | ((input: { code: string }) => Promise<Code2SessionResult>)
    | undefined;
  private nowFn: () => number = Date.now;
  private logOverride:
    | ((level: 'log' | 'warn', message: string, payload: Record<string, unknown>) => void)
    | undefined;

  constructor(private readonly prisma: PrismaService) {}

  /** Test-only hooks. Production never calls this. */
  useTestHooks(hooks: {
    env?: () => ContentSecurityEnv;
    wechat?: WechatSecCheckClient;
    code2Session?: (input: { code: string }) => Promise<Code2SessionResult>;
    now?: () => number;
    log?: (level: 'log' | 'warn', message: string, payload: Record<string, unknown>) => void;
  }): this {
    if (hooks.env) this.envReader = hooks.env;
    if (hooks.wechat) this.wechatOverride = hooks.wechat;
    if (hooks.code2Session) this.code2SessionOverride = hooks.code2Session;
    if (hooks.now) this.nowFn = hooks.now;
    if (hooks.log) this.logOverride = hooks.log;
    return this;
  }

  private env(): ContentSecurityEnv {
    return this.envReader();
  }

  private now(): number {
    return this.nowFn();
  }

  /**
   * Inspect text (and collect image URLs). `risky` is logged and thrown.
   * The caller should create the row with `safetyStatus`, then `finalizeWrite`,
   * and answer and notify from the status `finalizeWrite` returns.
   */
  async evaluateWrite(input: EvaluateWriteInput): Promise<EvaluateWriteResult> {
    const env = this.requireNonProductionSwitch(this.env());
    const excerpt = excerptOf(input.texts);
    const pendingMedia = extractHttpsImageUrls({
      texts: input.texts,
      imageUrls: input.imageUrls,
    });
    const actor = await this.prisma.user.findUnique({
      where: { id: input.actorId },
      select: { wechatOpenid: true, miniappLastSeenAt: true, username: true },
    });
    const openid = this.usableOpenid(actor);

    if (env.testFault === 'text_timeout' || env.testFault === 'text_errcode') {
      this.reportCheckFailure({
        stage: 'text',
        scene: input.scene,
        failure:
          env.testFault === 'text_timeout'
            ? { ok: false, reason: 'timeout', errcode: null }
            : { ok: false, reason: 'errcode', errcode: -1 },
      });
      return { safetyStatus: 'UNCHECKED', textResult: 'unchecked', excerpt, pendingMedia, openid };
    }

    if (env.testResult !== null) {
      if (env.testResult === 'risky') {
        await this.writeCheck({
          actor,
          actorId: input.actorId,
          targetType: input.targetType,
          kind: 'TEXT',
          scene: input.scene,
          excerpt,
          result: 'risky',
        });
        throw contentBlockedError();
      }
      const textResult = env.testResult;
      return {
        safetyStatus: this.statusForWrite({ textResult, pendingMedia, openid, env }),
        textResult,
        excerpt,
        pendingMedia,
        openid,
      };
    }

    if (!env.credentialsConfigured || !openid) {
      return {
        safetyStatus: 'UNCHECKED',
        textResult: 'unchecked',
        excerpt,
        pendingMedia,
        openid,
      };
    }

    const suggest = await this.checkTextWithWeChat({
      openid,
      scene: input.scene,
      texts: input.texts,
      env,
    });
    if (suggest === 'unchecked') {
      return { safetyStatus: 'UNCHECKED', textResult: 'unchecked', excerpt, pendingMedia, openid };
    }
    if (suggest === 'risky') {
      await this.writeCheck({
        actor,
        actorId: input.actorId,
        targetType: input.targetType,
        kind: 'TEXT',
        scene: input.scene,
        excerpt,
        result: 'risky',
      });
      throw contentBlockedError();
    }
    return {
      safetyStatus: this.statusForWrite({ textResult: suggest, pendingMedia, openid, env }),
      textResult: suggest,
      excerpt,
      pendingMedia,
      openid,
    };
  }

  /**
   * Submit the row's images and return the status the row has afterwards. Submitting can move
   * the status (every image failed: REVIEW -> UNCHECKED), so callers use the return value, not
   * the row they created, for the response and for notification gating.
   */
  async finalizeWrite(args: {
    decision: EvaluateWriteResult;
    actorId: string;
    targetType: ContentSafetyTargetType;
    targetId: string;
    scene: MsgSecCheckScene;
    /** Status the row was written with. Returned as is when nothing is recomputed. */
    currentStatus: ContentSafetyStatus;
    /** Status the row had before this write (edits); RISKY/REVIEW is never lowered here. */
    previousStatus?: ContentSafetyStatus;
  }): Promise<ContentSafetyStatus> {
    const env = this.requireNonProductionSwitch(this.env());
    const actor = await this.prisma.user.findUnique({
      where: { id: args.actorId },
      select: { wechatOpenid: true, miniappLastSeenAt: true, username: true },
    });
    await this.writeCheck({
      actor,
      actorId: args.actorId,
      targetType: args.targetType,
      targetId: args.targetId,
      kind: 'TEXT',
      scene: args.scene,
      excerpt: args.decision.excerpt,
      result: args.decision.textResult,
    });

    if (
      args.decision.pendingMedia.length === 0 ||
      args.decision.textResult === 'unchecked' ||
      !args.decision.openid ||
      (!env.credentialsConfigured && env.testResult === null)
    ) {
      return args.currentStatus;
    }

    const openid = args.decision.openid;
    // Write every image as pending before any WeChat call, so a callback
    // that lands mid-loop still sees the images not submitted yet (AC 248-4).
    const pendingIds: Array<{ id: string; mediaUrl: string }> = [];
    for (const mediaUrl of args.decision.pendingMedia) {
      const created = await this.writeCheck({
        actor,
        actorId: args.actorId,
        targetType: args.targetType,
        targetId: args.targetId,
        kind: 'IMAGE',
        scene: args.scene,
        excerpt: excerptOf([mediaUrl]),
        result: 'pending',
        mediaUrl,
      });
      pendingIds.push({ id: created.id, mediaUrl });
    }
    const budget = new AbortController();
    const timer = setTimeout(() => budget.abort(), MEDIA_SUBMIT_BUDGET_MS);
    try {
      for (const pending of pendingIds) {
        const submitted = await this.submitMediaWithRetry({
          env,
          openid,
          scene: args.scene,
          mediaUrl: pending.mediaUrl,
          signal: budget.signal,
        });
        if (!submitted.ok) {
          // Marked explicitly: an empty traceId alone also means "not
          // submitted yet". The post is already saved, so this must not throw.
          await this.prisma.contentSafetyCheck.update({
            where: { id: pending.id },
            data: { submitFailedAt: new Date(this.now()) },
          });
          this.reportCheckFailure({ stage: 'media_submit', scene: args.scene, failure: submitted });
          continue;
        }
        await this.prisma.contentSafetyCheck.update({
          where: { id: pending.id },
          data: { traceId: submitted.traceId },
        });
      }
    } finally {
      clearTimeout(timer);
    }
    return this.recomputeTargetStatus({
      targetType: args.targetType,
      targetId: args.targetId,
      previousStatus: args.previousStatus,
    });
  }

  async handleMediaCallback(input: { traceId: string; suggest: TextSuggest }): Promise<void> {
    const check = await this.prisma.contentSafetyCheck.findUnique({
      where: { traceId: input.traceId },
    });
    if (!check || check.kind !== 'IMAGE' || !check.targetType || !check.targetId) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '媒体检查记录不存在' });
    }
    const updated = await this.prisma.contentSafetyCheck.updateMany({
      where: { id: check.id, result: 'pending' },
      data: { result: input.suggest, decidedAt: new Date(this.now()) },
    });
    if (updated.count === 0) return;
    await this.recomputeTargetStatus({
      targetType: check.targetType,
      targetId: check.targetId,
    });
  }

  /**
   * WeChat pushed a media result it marks as invalid (`errcode` ≠ 0, e.g.
   * -1008 download failed). The row stays pending; log and report only.
   */
  async reportMediaResultFailure(input: {
    traceId: string;
    errcode: number | null;
  }): Promise<void> {
    const check = await this.prisma.contentSafetyCheck.findUnique({
      where: { traceId: input.traceId },
      select: { kind: true },
    });
    if (!check || check.kind !== 'IMAGE') {
      throw new TRPCError({ code: 'NOT_FOUND', message: '媒体检查记录不存在' });
    }
    this.safeLog('warn', 'wechat media result failed', {
      event: 'wechat_media_result_failed',
      traceId: input.traceId,
      errcode: input.errcode,
    });
    Sentry.captureMessage('wechat media result failed', {
      level: 'warning',
      tags: { stage: 'media_result' },
      extra: { errcode: input.errcode },
    });
  }

  /**
   * Exchange a one-time login code for openid and record a mini-program visit.
   * A client-supplied openid is never accepted as identity and never written.
   * session_key is never stored or logged. The same code is never retried.
   * Missing or invalid code does not write (never fail-open).
   */
  async recordMiniappVisit(input: { userId: string; code?: string }): Promise<void> {
    const code = input.code;
    if (typeof code !== 'string' || code.length === 0) {
      // Already-deployed clients send only the deprecated openid. Answer ok so
      // they do not see a 400, but record nothing: no code means no identity.
      this.safeLog('log', 'miniapp visit skipped without code', {
        event: 'miniapp_visit_skipped_no_code',
        userId: input.userId,
      });
      return;
    }
    const env = this.env();
    if (!env.credentialsConfigured) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: t('zh-CN', 'error.app.MINIAPP_NOT_CONFIGURED'),
        cause: { appCode: APP_ERROR_CODES.MINIAPP_NOT_CONFIGURED },
      });
    }
    const exchanged = await this.exchangeLoginCode({ code });
    if (exchanged.ok === false) {
      this.safeLog('warn', 'miniapp code2Session failed', {
        event: 'miniapp_code2session_failed',
        userId: input.userId,
        errcode: exchanged.errcode,
        reason: exchanged.reason,
      });
      throw new TRPCError({
        code: 'BAD_GATEWAY',
        message: t('zh-CN', 'error.app.BAD_GATEWAY'),
        cause: { appCode: APP_ERROR_CODES.BAD_GATEWAY },
      });
    }
    await this.prisma.user.update({
      where: { id: input.userId },
      data: { wechatOpenid: exchanged.openid, miniappLastSeenAt: new Date(this.now()) },
    });
    this.safeLog('log', 'miniapp visit recorded', {
      event: 'miniapp_visit_recorded',
      userId: input.userId,
    });
  }

  private async exchangeLoginCode(input: { code: string }): Promise<Code2SessionResult> {
    if (this.code2SessionOverride) {
      return this.code2SessionOverride(input);
    }
    const env = this.env();
    const client = new WechatApiSecCheckClient({
      appId: env.appId,
      appSecret: env.appSecret,
    });
    return client.code2Session(input);
  }

  private safeLog(level: 'log' | 'warn', message: string, payload: Record<string, unknown>): void {
    if (this.logOverride) {
      this.logOverride(level, message, payload);
      return;
    }
    const line = `${message} ${JSON.stringify(payload)}`;
    if (level === 'warn') this.logger.warn(line);
    else this.logger.log(line);
  }

  private requireNonProductionSwitch(env: ContentSecurityEnv): ContentSecurityEnv {
    const error = contentSecurityEnvError(env);
    if (error) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: '内容安全测试开关在生产环境不可用',
      });
    }
    return env;
  }

  private usableOpenid(actor: ActorRow | null): string | null {
    if (!actor?.wechatOpenid) return null;
    if (!actor.miniappLastSeenAt) return null;
    if (this.now() - actor.miniappLastSeenAt.getTime() > OPENID_MAX_AGE_MS) return null;
    return actor.wechatOpenid;
  }

  private statusForWrite(args: {
    textResult: Exclude<TextSuggest, 'risky'> | 'unchecked';
    pendingMedia: readonly string[];
    openid: string | null;
    env: ContentSecurityEnv;
  }): Exclude<ContentSafetyStatus, 'RISKY'> {
    if (args.textResult === 'unchecked') return 'UNCHECKED';
    if (args.textResult === 'review') return 'REVIEW';
    const canCheckMedia =
      args.pendingMedia.length > 0 &&
      Boolean(args.openid) &&
      (args.env.credentialsConfigured || args.env.testResult !== null);
    return canCheckMedia ? 'REVIEW' : 'PASS';
  }

  /**
   * All chunks share one {@link TEXT_CHECK_BUDGET_MS} budget. Any failed
   * chunk makes the write `unchecked` (saved, hidden from miniapp public
   * reads), unless an earlier chunk was already `risky`.
   */
  private async checkTextWithWeChat(args: {
    openid: string;
    scene: MsgSecCheckScene;
    texts: readonly string[];
    env: ContentSecurityEnv;
  }): Promise<TextSuggest | 'unchecked'> {
    const client = this.wechatClient(args.env);
    const chunks = args.texts.flatMap((text) => splitTextForMsgSecCheck(text));
    if (chunks.length === 0) return 'pass';
    const budget = new AbortController();
    let expire: () => void = () => undefined;
    const expired = new Promise<WechatCallFailure>((resolve) => {
      expire = () => resolve({ ok: false, reason: 'timeout', errcode: null });
    });
    const timer = setTimeout(() => {
      budget.abort();
      expire();
    }, TEXT_CHECK_BUDGET_MS);
    try {
      const suggests: TextSuggest[] = [];
      for (const content of chunks) {
        const checked: MsgSecCheckResult = await Promise.race([
          client.msgSecCheck({
            openid: args.openid,
            scene: args.scene,
            content,
            signal: budget.signal,
          }),
          expired,
        ]);
        if (!checked.ok) {
          if (suggests.includes('risky')) return 'risky';
          this.reportCheckFailure({ stage: 'text', scene: args.scene, failure: checked });
          return 'unchecked';
        }
        suggests.push(checked.suggest);
      }
      return worstTextSuggest(suggests);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * One structured log line and one Sentry event per failure. Neither
   * carries the text, the media URL, or the openid.
   */
  private reportCheckFailure(args: {
    stage: CheckFailureStage;
    scene: MsgSecCheckScene;
    failure: WechatCallFailure;
  }): void {
    const payload = {
      event: 'content_security_check_failed',
      stage: args.stage,
      scene: args.scene,
      reason: args.failure.reason,
      errcode: args.failure.errcode,
    };
    this.safeLog('warn', 'content security check failed', payload);
    Sentry.captureMessage('content security check failed', {
      level: 'warning',
      tags: { stage: args.stage, reason: args.failure.reason, scene: String(args.scene) },
      extra: { errcode: args.failure.errcode },
    });
  }

  private wechatInstance: WechatSecCheckClient | undefined;

  private wechatClient(env: ContentSecurityEnv): WechatSecCheckClient {
    if (this.wechatOverride) return this.wechatOverride;
    if (!this.wechatInstance) {
      this.wechatInstance = new WechatApiSecCheckClient({
        appId: env.appId,
        appSecret: env.appSecret,
      });
    }
    return this.wechatInstance;
  }

  private async submitMediaWithRetry(args: {
    env: ContentSecurityEnv;
    openid: string;
    scene: MsgSecCheckScene;
    mediaUrl: string;
    signal: AbortSignal;
  }): Promise<MediaCheckSubmitResult> {
    let submitted: MediaCheckSubmitResult = { ok: false, reason: 'timeout', errcode: null };
    for (let attempt = 0; attempt < MEDIA_SUBMIT_ATTEMPTS; attempt += 1) {
      if (args.signal.aborted) return { ok: false, reason: 'timeout', errcode: null };
      submitted = await this.submitMedia(args);
      if (submitted.ok) return submitted;
    }
    return submitted;
  }

  private async submitMedia(args: {
    env: ContentSecurityEnv;
    openid: string;
    scene: MsgSecCheckScene;
    mediaUrl: string;
    signal: AbortSignal;
  }): Promise<MediaCheckSubmitResult> {
    if (args.env.testFault === 'media_submit_failed') {
      return { ok: false, reason: 'errcode', errcode: -1 };
    }
    if (args.env.testResult !== null && !args.env.credentialsConfigured) {
      return { ok: true, traceId: `test-${randomUUID()}` };
    }
    const client = this.wechatClient(args.env);
    return client.mediaCheckAsync({
      openid: args.openid,
      scene: args.scene,
      mediaUrl: args.mediaUrl,
      mediaType: 2,
      signal: args.signal,
    });
  }

  private async writeCheck(args: {
    actor: ActorRow | null;
    actorId: string;
    targetType: ContentSafetyTargetType;
    targetId?: string;
    kind: ContentSafetyKind;
    scene: MsgSecCheckScene;
    excerpt: string;
    result: string;
    mediaUrl?: string;
    traceId?: string;
  }): Promise<{ id: string }> {
    return this.prisma.contentSafetyCheck.create({
      data: {
        actorId: args.actor ? args.actorId : null,
        actorUsername: args.actor?.username ?? 'unknown',
        targetType: args.targetType,
        targetId: args.targetId,
        kind: args.kind,
        scene: args.scene,
        excerpt: args.excerpt,
        result: args.result,
        mediaUrl: args.mediaUrl,
        traceId: args.traceId,
        decidedAt: args.result === 'pending' ? null : new Date(this.now()),
      },
    });
  }

  private async recomputeTargetStatus(args: {
    targetType: string;
    targetId: string;
    previousStatus?: ContentSafetyStatus;
  }): Promise<ContentSafetyStatus> {
    const checks = await this.prisma.contentSafetyCheck.findMany({
      where: { targetType: args.targetType, targetId: args.targetId },
      select: { kind: true, result: true, traceId: true, submitFailedAt: true },
    });
    const next = mergeSafetyStatus(args.previousStatus, aggregateTargetStatus(checks));
    await this.updateTargetStatus(args.targetType, args.targetId, next);
    return next;
  }

  private async updateTargetStatus(
    targetType: string,
    targetId: string,
    safetyStatus: ContentSafetyStatus,
  ): Promise<void> {
    const data = { safetyStatus };
    if (targetType === 'TOPIC') {
      await this.prisma.topic.update({ where: { id: targetId }, data });
      return;
    }
    if (targetType === 'REPLY') {
      await this.prisma.reply.update({ where: { id: targetId }, data });
      return;
    }
    if (targetType === 'COMMENT') {
      await this.prisma.comment.update({ where: { id: targetId }, data });
      return;
    }
    if (targetType === 'LISTING') {
      await this.prisma.listing.update({ where: { id: targetId }, data });
      return;
    }
    if (targetType === 'REPORT') {
      await this.prisma.report.update({ where: { id: targetId }, data });
    }
  }
}

type CheckRow = {
  kind: ContentSafetyKind;
  result: string;
  traceId?: string | null;
  submitFailedAt?: Date | null;
};

/** Where one check row stands. Only IMAGE rows can wait on WeChat. */
export type CheckRowState =
  | { state: 'decided'; result: string }
  | { state: 'awaiting_submit' }
  | { state: 'awaiting_callback'; traceId: string }
  | { state: 'submit_failed' };

export function checkRowState(row: CheckRow): CheckRowState {
  if (row.result !== 'pending') return { state: 'decided', result: row.result };
  if (row.submitFailedAt) return { state: 'submit_failed' };
  if (row.traceId) return { state: 'awaiting_callback', traceId: row.traceId };
  return { state: 'awaiting_submit' };
}

/**
 * Strictest first: risky, then review. An image still waiting (to be
 * submitted, or for its callback) keeps the target in review, ahead of a
 * failed submit: a failure must not lower REVIEW (CH-254 review). Once
 * nothing waits, a failed submit or an unchecked row makes it unchecked
 * (CH-248 merge rule 3, CH-254 AC8-9).
 */
export function aggregateTargetStatus(checks: readonly CheckRow[]): ContentSafetyStatus {
  const states = checks.map(checkRowState);
  const decided = (result: string) =>
    states.some((row) => row.state === 'decided' && row.result === result);
  if (decided('risky')) return 'RISKY';
  if (decided('review')) return 'REVIEW';
  if (states.some((row) => row.state === 'awaiting_submit' || row.state === 'awaiting_callback')) {
    return 'REVIEW';
  }
  if (states.some((row) => row.state === 'submit_failed')) return 'UNCHECKED';
  if (decided('unchecked')) return 'UNCHECKED';
  return 'PASS';
}
