import { Module } from '@nestjs/common';
import { TrpcBaseModule } from './trpc-base.module';
import { TrpcService } from './trpc.service';
import { HealthModule } from '../modules/health/health.module';
import { SeriesModule } from '../modules/series/series.module';
import { CategoriesModule } from '../modules/categories/categories.module';
import { CardsModule } from '../modules/cards/cards.module';
import { AuthModule } from '../modules/auth/auth.module';
import { CommentsModule } from '../modules/comments/comments.module';
import { ForumModule } from '../modules/forum/forum.module';
import { ListingsModule } from '../modules/listings/listings.module';
import { ReportsModule } from '../modules/reports/reports.module';
import { UsersModule } from '../modules/users/users.module';
import { SearchModule } from '../modules/search/search.module';
import { AdminModule } from '../modules/admin/admin.module';
import { CollectionModule } from '../modules/collection/collection.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { ReleasesModule } from '../modules/releases/releases.module';
import { UploadsModule } from '../modules/uploads/uploads.module';
import { ContentSecurityModule } from '../modules/content-security/content-security.module';
import { NewsModule } from '../modules/news/news.module';

@Module({
  imports: [
    TrpcBaseModule,
    HealthModule,
    SeriesModule,
    CategoriesModule,
    CardsModule,
    AuthModule,
    CommentsModule,
    ForumModule,
    ListingsModule,
    ReportsModule,
    UsersModule,
    SearchModule,
    AdminModule,
    CollectionModule,
    NotificationsModule,
    ReleasesModule,
    UploadsModule,
    ContentSecurityModule,
    NewsModule,
  ],
  providers: [TrpcService],
  exports: [TrpcService],
})
export class TrpcModule {}
