import { Module } from '@nestjs/common';
import { TrpcBaseModule } from '../../trpc/trpc-base.module';
import { NewsRouter } from './news.router';

@Module({
  imports: [TrpcBaseModule],
  providers: [NewsRouter],
  exports: [NewsRouter],
})
export class NewsModule {}
