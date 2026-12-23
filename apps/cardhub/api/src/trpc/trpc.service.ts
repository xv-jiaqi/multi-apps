import { Injectable } from '@nestjs/common';
import { TrpcBase } from './trpc-base';
import { HealthRouter } from '../modules/health/health.router';
import { SeriesRouter } from '../modules/series/series.router';
import { CategoriesRouter } from '../modules/categories/categories.router';
import { CardsRouter } from '../modules/cards/cards.router';
import { AuthRouter } from '../modules/auth/auth.router';
import { CommentsRouter } from '../modules/comments/comments.router';
import { ForumRouter } from '../modules/forum/forum.router';
import { ListingsRouter } from '../modules/listings/listings.router';
import { ReportsRouter } from '../modules/reports/reports.router';
import { UsersRouter } from '../modules/users/users.router';
import { SearchRouter } from '../modules/search/search.router';
import { AdminRouter } from '../modules/admin/admin.router';
import { CollectionRouter } from '../modules/collection/collection.router';
import { NotificationsRouter } from '../modules/notifications/notifications.router';
import { ReleasesRouter } from '../modules/releases/releases.router';
import { UploadsRouter } from '../modules/uploads/uploads.router';
import { ContentSecurityRouter } from '../modules/content-security/content-security.router';
import { NewsRouter } from '../modules/news/news.router';

@Injectable()
export class TrpcService {
  readonly appRouter;

  constructor(
    private readonly t: TrpcBase,
    private readonly health: HealthRouter,
    private readonly series: SeriesRouter,
    private readonly categories: CategoriesRouter,
    private readonly cards: CardsRouter,
    private readonly auth: AuthRouter,
    private readonly comments: CommentsRouter,
    private readonly forum: ForumRouter,
    private readonly listings: ListingsRouter,
    private readonly reports: ReportsRouter,
    private readonly users: UsersRouter,
    private readonly search: SearchRouter,
    private readonly admin: AdminRouter,
    private readonly collection: CollectionRouter,
    private readonly notifications: NotificationsRouter,
    private readonly releases: ReleasesRouter,
    private readonly uploads: UploadsRouter,
    private readonly contentSecurity: ContentSecurityRouter,
    private readonly news: NewsRouter,
  ) {
    this.appRouter = this.t.router({
      health: this.health.build(),
      series: this.series.build(),
      categories: this.categories.build(),
      cards: this.cards.build(),
      search: this.search.build(),
      auth: this.auth.build(),
      comments: this.comments.build(),
      forum: this.forum.build(),
      listings: this.listings.build(),
      reports: this.reports.build(),
      users: this.users.build(),
      admin: this.t.mergeRouters(
        this.admin.build(),
        this.t.router({
          releases: this.releases.buildAdmin(),
          news: this.news.buildAdmin(),
          newsCategories: this.news.buildAdminCategories(),
        }),
      ),
      collection: this.collection.build(),
      notifications: this.notifications.build(),
      releases: this.releases.build(),
      uploads: this.uploads.build(),
      contentSecurity: this.contentSecurity.build(),
      news: this.news.build(),
    });
  }
}

export type AppRouter = TrpcService['appRouter'];
