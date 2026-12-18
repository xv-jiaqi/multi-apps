import { createContext, memo, useContext, type ComponentProps, type ReactNode } from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { observer } from 'mobx-react-lite';
import { t } from '@repo/shared';
import { ScrollRegion } from '@repo/ui-web';
import { rehypeMentions } from '../lib/rehype-mentions';
import { rehypeScrollTables } from '../lib/rehype-scroll-tables';
import { useStores } from '../stores/root-store';

interface MarkdownViewProps {
  body: string;
  className?: string;
  /**
   * `forum` (default) keeps @mentions. `card` is the CH-206 card body:
   * no mentions, headings demoted so the page keeps one h1 and links get the
   * new-tab rule. Both variants share `MarkdownImage`: only https images
   * render, with no-referrer + lazy (CH-206, CH-223). Card headings map # and ## to h3,
   * ### to h4, #### to h5, ##### and ###### to h6 (CH-222 §2-1); classes
   * follow the source level, so only the tag changes. `news` is the CH-214
   * article body: the card rules, but headings start at h2 (# and ## to h2,
   * ### to h3, then one level each up to h6), since the article title is the
   * page's h1 and a card-style h3 would skip h2 (CH-214 §4-2).
   */
  variant?: 'forum' | 'card' | 'news';
  /** Screen-reader suffix for links that open a new tab (`a11y.newTab`). */
  newTabLabel?: string;
  /**
   * Optional prefix for every table ScrollRegion label on this instance
   * (CH-220 §2-5). Forum replies pass `a11y.scrollTableReplyPrefix`; topic
   * body, card body, and compose/edit preview leave it unset.
   */
  tableRegionPrefix?: string;
}

const codeBlockClass =
  'max-w-full overflow-x-auto whitespace-pre rounded-md bg-neutral-50 p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2';

// tabIndex=0: the block scrolls horizontally, so keyboard users must be able
// to focus it to scroll (WCAG 2.1.1, axe scrollable-region-focusable).
// role=region + aria-label give the focus stop a name (CH-206 §2, WCAG 4.1.2).
const MarkdownPre = observer(function MarkdownPre({
  node: _node,
  ...props
}: ComponentProps<'pre'> & ExtraProps) {
  const { locale } = useStores();
  return (
    <pre
      {...props}
      tabIndex={0}
      role="region"
      aria-label={t(locale.locale, 'card.body.codeBlock')}
      className={codeBlockClass}
    />
  );
});

// Markdown tables have no visible heading, so the region falls back to
// a11y.scrollTable (CH-220 §2-2). With 2+ tables, rehypeScrollTables numbers
// them and records the nearest heading (§2-4); those props stay off the DOM.
const MarkdownTable = observer(function MarkdownTable({
  node,
  ...props
}: ComponentProps<'table'> & ExtraProps) {
  const { locale } = useStores();
  const tableRegionPrefix = useContext(TableRegionPrefix);
  const {
    'data-scroll-n': _n,
    'data-scroll-heading': _h,
    ...rest
  } = props as typeof props & { 'data-scroll-n'?: unknown; 'data-scroll-heading'?: unknown };
  const n = node?.properties?.dataScrollN;
  const heading = node?.properties?.dataScrollHeading;
  let label: string;
  if (typeof n === 'number' && typeof heading === 'string') {
    label = t(locale.locale, 'a11y.scrollTableHeadingN', { heading, n });
  } else if (typeof n === 'number') {
    label = t(locale.locale, 'a11y.scrollTableN', { n });
  } else {
    label = t(locale.locale, 'a11y.scrollTable', { name: t(locale.locale, 'a11y.table') });
  }
  if (tableRegionPrefix) label = `${tableRegionPrefix}${label}`;
  return (
    <ScrollRegion label={label} className="max-w-full">
      <table {...rest} />
    </ScrollRegion>
  );
});

function isExternal(href: string | undefined): boolean {
  return !!href && /^https?:\/\//i.test(href);
}

/** True inside a Markdown heading, so `img` can keep the alt visible (CH-222 §2-7, CH-223 §3-2). */
const InMarkdownHeading = createContext(false);

/** Prefix for table region labels when several MarkdownView instances share a page (CH-220 §2-5). */
const TableRegionPrefix = createContext<string | undefined>(undefined);

/** The one image rule for card and forum bodies (CH-206, CH-223 §3). */
function MarkdownImage({ src, alt }: { src: unknown; alt: string | undefined }) {
  const inHeading = useContext(InMarkdownHeading);
  if (typeof src !== 'string' || !/^https:\/\//i.test(src)) {
    // CH-206 / CH-223: never request a non-https image. In a heading the alt
    // is the visible text, so the heading keeps its name (CH-222 §2-7 3/5).
    return inHeading && alt ? <span>{alt}</span> : null;
  }
  return (
    <img
      src={src}
      alt={alt ?? ''}
      loading="lazy"
      referrerPolicy="no-referrer"
      className="h-auto max-w-full rounded-lg"
    />
  );
}

const markdownImg = ({ node: _node, src, alt }: ComponentProps<'img'> & ExtraProps) => (
  <MarkdownImage src={src} alt={alt} />
);

type HeadingTag = 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
type SourceHeading = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';

const CARD_HEADINGS: Record<SourceHeading, HeadingTag> = {
  h1: 'h3',
  h2: 'h3',
  h3: 'h4',
  h4: 'h5',
  h5: 'h6',
  h6: 'h6',
};

const NEWS_HEADINGS: Record<SourceHeading, HeadingTag> = {
  h1: 'h2',
  h2: 'h2',
  h3: 'h3',
  h4: 'h4',
  h5: 'h5',
  h6: 'h6',
};

function cardComponents(
  newTabLabel: string | undefined,
  tags: Record<SourceHeading, HeadingTag>,
): Components {
  const heading =
    (Tag: HeadingTag, className: string) =>
    ({ node: _node, ...props }: ComponentProps<'h1'> & ExtraProps) => (
      <InMarkdownHeading.Provider value={true}>
        <Tag {...props} className={className} />
      </InMarkdownHeading.Provider>
    );
  return {
    pre: (props: ComponentProps<'pre'> & ExtraProps) => (
      <div className="mt-3">
        <MarkdownPre {...props} />
      </div>
    ),
    table: (props: ComponentProps<'table'> & ExtraProps) => (
      <div className="mt-3 text-sm">
        <MarkdownTable {...props} />
      </div>
    ),
    h1: heading(tags.h1, 'mt-6 text-lg font-semibold text-neutral-900'),
    h2: heading(tags.h2, 'mt-5 text-base font-semibold text-neutral-900'),
    h3: heading(tags.h3, 'mt-4 text-base font-medium text-neutral-900'),
    h4: heading(tags.h4, 'mt-4 text-sm font-medium text-neutral-900'),
    h5: heading(tags.h5, 'mt-4 text-sm font-medium text-neutral-900'),
    h6: heading(tags.h6, 'mt-4 text-sm font-medium text-neutral-900'),
    p: ({ node: _node, ...props }: ComponentProps<'p'> & ExtraProps) => (
      <p {...props} className="mt-3 first:mt-0" />
    ),
    ul: ({ node: _node, ...props }: ComponentProps<'ul'> & ExtraProps) => (
      <ul {...props} className="mt-3 list-disc space-y-1 pl-6" />
    ),
    ol: ({ node: _node, ...props }: ComponentProps<'ol'> & ExtraProps) => (
      <ol {...props} className="mt-3 list-decimal space-y-1 pl-6" />
    ),
    blockquote: ({ node: _node, ...props }: ComponentProps<'blockquote'> & ExtraProps) => (
      <blockquote {...props} className="mt-3 border-l-4 border-neutral-200 pl-4 text-neutral-600" />
    ),
    th: ({ node: _node, ...props }: ComponentProps<'th'> & ExtraProps) => (
      <th {...props} className="border-b border-neutral-200 px-3 py-2 text-left font-semibold" />
    ),
    td: ({ node: _node, ...props }: ComponentProps<'td'> & ExtraProps) => (
      <td {...props} className="border-b border-neutral-200 px-3 py-2" />
    ),
    a: ({ node: _node, href, children, ...props }: ComponentProps<'a'> & ExtraProps) => {
      const external = isExternal(href);
      let suffix: ReactNode = null;
      if (external && newTabLabel) suffix = <span className="sr-only">{newTabLabel}</span>;
      return (
        <a
          {...props}
          href={href}
          className="text-link underline underline-offset-2"
          {...(external ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})}
        >
          {children}
          {suffix}
        </a>
      );
    },
    img: markdownImg,
  };
}

/**
 * Forum variant (CH-221 §2-2): the topic title is the page's only h1, so a
 * source `# x` renders as an unstyled h2. Preflight gives h1 and h2 the same
 * look, so nothing moves visually; h2–h6 keep their level. Images follow
 * the card rule (CH-223): a rejected image shows its alt only in a heading.
 */
const forumHeading =
  (Tag: 'h2' | 'h3' | 'h4' | 'h5' | 'h6') =>
  ({ node: _node, ...props }: ComponentProps<'h1'> & ExtraProps) => (
    <InMarkdownHeading.Provider value={true}>
      <Tag {...props} />
    </InMarkdownHeading.Provider>
  );

const forumComponents: Components = {
  pre: MarkdownPre,
  table: MarkdownTable,
  h1: forumHeading('h2'),
  h2: forumHeading('h2'),
  h3: forumHeading('h3'),
  h4: forumHeading('h4'),
  h5: forumHeading('h5'),
  h6: forumHeading('h6'),
  img: markdownImg,
};

/**
 * Renders forum / topic / card body Markdown safely. The combination is:
 *   - remark-gfm: tables, autolinks, strikethrough, task lists.
 *   - rehype-sanitize: strips <script> / event handlers / arbitrary HTML
 *     so an attacker can't smuggle XSS through Markdown raw HTML.
 *
 * NEVER replace this with `dangerouslySetInnerHTML` — losing the sanitize
 * pass would let a single malicious topic body run JS in every reader's
 * session.
 *
 * Long URLs and inline code use `wrap-anywhere` (overflow-wrap: anywhere).
 * Fenced code stays on one line and scrolls inside its own `pre`.
 */
export const MarkdownView = memo(function MarkdownView({
  body,
  className,
  variant = 'forum',
  newTabLabel,
  tableRegionPrefix,
}: MarkdownViewProps) {
  // news shares every card rule except the heading levels.
  const card = variant === 'card' || variant === 'news';
  return (
    <TableRegionPrefix.Provider value={tableRegionPrefix}>
      <div
        className={[
          'min-w-0 wrap-anywhere text-neutral-800',
          card && 'text-base leading-7',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={
            card
              ? [rehypeSanitize, rehypeScrollTables]
              : [rehypeSanitize, rehypeMentions, rehypeScrollTables]
          }
          components={
            card
              ? cardComponents(newTabLabel, variant === 'news' ? NEWS_HEADINGS : CARD_HEADINGS)
              : forumComponents
          }
        >
          {body}
        </ReactMarkdown>
      </div>
    </TableRegionPrefix.Provider>
  );
});
