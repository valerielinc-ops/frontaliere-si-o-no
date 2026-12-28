import {
  createContext, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState,
  type HTMLAttributes, type MouseEvent, type ReactNode,
} from 'react';
import { dropHeldApplyTap, holdApplyTap } from '@/services/heldApplyTap';
import {
  keepReadingPosition, mountStaticPagePart, staticPageFrameFor,
  type StaticPageFrame, type StaticPagePart,
} from '@/services/staticPageFrame';

const StaticPageFrameContext = createContext<StaticPageFrame | null>(null);
const TitledSectionContext = createContext(false);

export const StaticPageFrameProvider = StaticPageFrameContext.Provider;

/** The static frame of the page on screen, or `null` after a client navigation. */
export function useStaticPageFrame(): StaticPageFrame | null {
  return useContext(StaticPageFrameContext);
}

/**
 * The frame of the page on screen. `viewKey` identifies the view being drawn:
 * a view changes first and its URL follows in an effect, with no render after
 * it, so by the path alone the next section opened under the title and copy of
 * the one the visitor landed on.
 */
export function useServedPageFrame(pathname: string, viewKey: string): StaticPageFrame | null {
  const [servedViewKey] = useState(viewKey);
  const onServedView = viewKey === servedViewKey;
  useEffect(() => {
    if (!onServedView) dropHeldApplyTap();
  }, [onServedView]);
  return onServedView ? staticPageFrameFor(pathname) : null;
}

/**
 * On a phone `<main>` has its own side gutters: drop the static wrapper's, or
 * the H1 would wrap on more lines than it did before the takeover. `!` because
 * `seo-static.css` is unlayered and would win over any Tailwind utility.
 */
const FRAME_GUTTERS = 'max-sm:!px-0 max-sm:!-mx-1.5';

function StaticPart({ part, name, className, onClickCapture }: {
  part: StaticPagePart;
  name: 'heading' | 'view' | 'pending-body' | 'related-offers' | 'offer-links' | 'similar-top';
  className: string;
  onClickCapture?: (event: MouseEvent<HTMLElement>) => void;
}) {
  const mount = useCallback((element: HTMLDivElement | null) => {
    if (element) mountStaticPagePart(element, part);
  }, [part]);
  return (
    <div
      ref={mount}
      className={`${part.className} ${className}`}
      data-static-page={name}
      // In place of a skeleton, and marked like one: the consent message waits
      // for the view that may bring the access form (services/adsConsentReprompt.ts).
      data-page-loading={name === 'view' || name === 'pending-body' ? '' : undefined}
      onClickCapture={onClickCapture}
    />
  );
}

/**
 * Related offers and section links of the served offer. On a phone the board
 * draws the detail without the listing it computes related offers from, so both
 * were gone once the app took over. Goes after the offer, never above the
 * access form; the list steps aside when the board has its own.
 */
export function StaticOfferLinks({ hasRelatedOffers }: { hasRelatedOffers: boolean }) {
  const frame = useStaticPageFrame();
  return (
    <>
      {!hasRelatedOffers && frame?.relatedOffers
        ? <StaticPart part={frame.relatedOffers} name="related-offers" className="" />
        : null}
      {frame?.offerLinks ? <StaticPart part={frame.offerLinks} name="offer-links" className="" /> : null}
    </>
  );
}

/**
 * The V11 trial: the three offers the served page shows right after the
 * description, the same nodes and not a list computed again, with the page's
 * one email invite under them. The invite waits for the session and for Remote
 * Config: its box has the height of the served one from the start.
 */
export function StaticSimilarOffers({ onOpen, inviteText, children }: {
  onOpen: (href: string, position: number) => void;
  inviteText: string;
  /** The button; without one the box stays empty and nothing below it moves. */
  children: ReactNode;
}) {
  const similarTop = useStaticPageFrame()?.similarTop;
  if (!similarTop) return null;
  return (
    <div>
      <StaticPart
        part={similarTop}
        name="similar-top"
        className=""
        onClickCapture={(event) => {
          const link = (event.target as Element).closest?.<HTMLAnchorElement>('a.rja');
          if (link) onOpen(link.getAttribute('href') ?? '', Array.from(event.currentTarget.querySelectorAll('a.rja')).indexOf(link));
        }}
      />
      <div className="similar-top-invite">
        {children ? <><p>{inviteText}</p>{children}</> : null}
      </div>
    </div>
  );
}

/** H1 and lede of the served page, first thing in `<main>`. */
export function StaticPageHeading() {
  const frame = useStaticPageFrame();
  return frame?.heading
    ? <StaticPart part={frame.heading} name="heading" className={`${FRAME_GUTTERS} !py-0 !mb-6`} />
    : null;
}

/**
 * The apply link of the served offer goes straight to the employer; the view
 * that is about to replace it decides what that button does for this visitor.
 * Until then a tap waits, and JobBoard repeats it on its own command.
 */
function holdApplyLink(event: MouseEvent<HTMLElement>) {
  const link = (event.target as Element).closest?.<HTMLElement>('a.mab-cta');
  if (link && holdApplyTap(link)) event.preventDefault();
}

/** Served counterpart of a view that is waiting for its data or for the session. */
export function StaticPageView({ fallback }: { fallback: ReactNode }) {
  const frame = useStaticPageFrame();
  if (!frame?.view) return <>{fallback}</>;
  const isJob = frame.kind === 'job-detail';
  return (
    <StaticPart
      part={frame.view}
      name="view"
      className={isJob ? '' : `${FRAME_GUTTERS} !py-0`}
      onClickCapture={isJob ? holdApplyLink : undefined}
    />
  );
}

/** Served content in place of a page whose code is still loading. */
export function StaticPagePending({ fallback }: { fallback: ReactNode }) {
  const frame = useStaticPageFrame();
  if (!frame) return <>{fallback}</>;
  return (
    <>
      <span data-page-loading hidden />
      <StaticPageView fallback={null} />
      {frame.body && <StaticPart part={frame.body} name="pending-body" className={`${FRAME_GUTTERS} !pt-0`} />}
    </>
  );
}

/**
 * Tools shorter than most of a tall screen, by tab or calculator sub-tab: the
 * height they really have on a phone (360 to 412 px, the shortest) and from 768
 * to 1920 px, where it does not change. No hole stays above the copy.
 */
const SHORT_TOOL_SPACE: Partial<Record<string, string>> = {
  forum: 'min-h-[min(70svh,510px)] sm:min-h-[min(70svh,410px)]',
  'tool-of-week': 'min-h-[min(70svh,564px)] sm:min-h-[min(70svh,502px)]',
  'salary-quiz': 'min-h-[min(70svh,760px)] sm:min-h-[min(70svh,540px)]',
  'weekly-digest': 'min-h-[min(70svh,712px)] sm:min-h-[min(70svh,550px)]',
  'frontaliere-wizard': 'min-h-[min(70svh,702px)] sm:min-h-[min(70svh,594px)]',
  'permit-quiz': 'min-h-[min(70svh,658px)] sm:min-h-[min(70svh,618px)]',
  'direct-employers': 'min-h-[min(70svh,697px)] sm:min-h-[min(70svh,674px)]',
};

/**
 * Box of the interactive view. A tool starts short and grows when its own data
 * arrives: with the served copy right below, that copy would be on screen and
 * jump away. It gets its space from the start, so the copy begins below.
 */
export function StaticPageTool({ view, children }: { view: string; children: ReactNode }) {
  const isTool = useStaticPageFrame()?.kind === 'tool';
  return <div className={isTool ? SHORT_TOOL_SPACE[view] ?? 'min-h-[70svh]' : 'contents'}>{children}</div>;
}

/** Copy, FAQ and links of the served page, after the interactive view. */
export function StaticPageBody() {
  const frame = useStaticPageFrame();
  const body = frame?.bodyAfterView ?? null;
  const isTool = frame?.kind === 'tool';
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !body) return;
    mountStaticPagePart(element, body);
    // An article hub shows its cards while loading: nothing new comes in between.
    if (isTool) keepReadingPosition(element, document.querySelector('[data-static-page="heading"]'));
  }, [body, isTool]);
  return body
    ? <div ref={ref} className={`${body.className} ${FRAME_GUTTERS} !mt-8`} data-static-page="body" />
    : null;
}

/**
 * Suspense boundary of a tool. On a page with a static frame the loading state
 * belongs to the frame (the served copy), so the tool suspends up to it instead
 * of showing a skeleton over content that is already there.
 */
export function ToolSuspense({ fallback, children }: { fallback: ReactNode; children: ReactNode }) {
  return useStaticPageFrame() ? <>{children}</> : <Suspense fallback={fallback}>{children}</Suspense>;
}

/** Section that prints the page H1 (the hub tabs do), unless the served one is there. */
export function TitledSection({ title, children }: { title: ReactNode; children: ReactNode }) {
  const frame = useStaticPageFrame();
  return (
    <TitledSectionContext.Provider value>
      {frame?.heading ? null : title}
      {children}
    </TitledSectionContext.Provider>
  );
}

/** Title of a tool: the page H1, unless the page already has one. */
export function ToolTitle(props: HTMLAttributes<HTMLHeadingElement>) {
  const frame = useStaticPageFrame();
  const titled = useContext(TitledSectionContext);
  const Tag = frame?.heading || titled ? 'h2' : 'h1';
  return <Tag {...props} />;
}
