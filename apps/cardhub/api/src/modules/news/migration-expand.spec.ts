import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const migrationDir = join(__dirname, '../../../prisma/migrations');

describe('add_news_articles migration', () => {
  const matches = readdirSync(migrationDir).filter((name) => name.endsWith('_add_news_articles'));
  const sql = readFileSync(join(migrationDir, matches[0] ?? '', 'migration.sql'), 'utf8');

  it('only adds the news tables, their enum, and indexes (expand-only)', () => {
    expect(matches).toHaveLength(1);
    expect(sql).toContain("CREATE TYPE \"ArticleStatus\" AS ENUM ('DRAFT', 'PUBLISHED')");
    expect(sql).toContain('CREATE TABLE "news_categories"');
    expect(sql).toContain('CREATE TABLE "articles"');
    expect(sql).toContain('"status" "ArticleStatus" NOT NULL DEFAULT \'DRAFT\'');
    expect(sql).toContain('CREATE UNIQUE INDEX "articles_slug_key"');
    expect(sql).toContain('CREATE UNIQUE INDEX "news_categories_slug_key"');
    expect(sql).toContain(
      'FOREIGN KEY ("categoryId") REFERENCES "news_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE',
    );
    expect(sql).toContain(
      'FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE',
    );
    expect(sql.toLowerCase()).not.toContain('drop ');
    expect(sql).not.toMatch(/ALTER TABLE "(?!articles")/);
  });
});
