import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ScientLinkPreview } from "@t3tools/contracts/scientSources";
import { BookOpen, Globe, Play, ShoppingBag, CalendarDays, Utensils } from "lucide-react";
import { cloneElement, useEffect, useState, type ReactNode } from "react";
import { PreviewCard, PreviewCardPopup } from "~/components/ui/preview-card";
import { FaviconImage } from "~/components/preview/PreviewFaviconIcon";
import { useFaviconForThreadUrl } from "~/browserFaviconStore";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { previewTarget } from "@t3tools/shared/scientLinkTarget";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { readThreadPreviewState } from "~/previewStateStore";
import { useGT, useLocale } from "gt-react";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { SourceControlIconArtwork } from "~/components/SourceControlIconArtwork";
import { publisherMark } from "../sources/publisherMarks";
import { cachedLink, readLink } from "./linkData";
import { LinkLibraryActions } from "./LinkLibraryActions";
import type { WebLinkProps } from "./WebLinkPreview";

function SiteMark({
  threadRef,
  url,
  fallback,
}: {
  threadRef: ScopedThreadRef;
  url: string;
  fallback: ReactNode;
}) {
  const favicon = useFaviconForThreadUrl(threadRef, url);
  return (
    <FaviconImage
      sources={[favicon]}
      className="size-5 rounded object-contain"
      fallback={fallback}
    />
  );
}
/** A date the page states, as this language writes it and kept on one line. */
function readableDate(value: string, locale: string) {
  const date = /^\d{4}-\d{2}-\d{2}$/u.test(value) ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" })
    .format(date)
    .replaceAll(" ", "\u00a0");
}
function readablePath(url: URL) {
  const path = url.pathname === "/" ? url.search : url.pathname + url.search;
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

/** From the start of the hover. What is known by then is the card for the rest of that hover. */
const DECIDE_MS = 1000;

const environmentOf = (
  environmentId: EnvironmentId | null | undefined,
  threadRef: ScopedThreadRef | undefined,
) => environmentId ?? threadRef?.environmentId ?? readPrimaryEnvironmentId();

/** Starts the lookup while the pointer is still settling on the link. */
export function warmLink(
  href: string,
  environmentId: EnvironmentId | null | undefined,
  threadRef: ScopedThreadRef | undefined,
  wanted: () => boolean,
) {
  const env = environmentOf(environmentId, threadRef);
  const target = previewTarget(href);
  if (env && target) void readLink(env, target.original, wanted);
}

type PopupProps = WebLinkProps & {
  anchor: HTMLElement;
  since: number;
  close: () => void;
  hold: () => void;
  leave: () => void;
};

export default function LinkPopup(props: PopupProps) {
  const url = URL.parse(props.href);
  if (!url || !["http:", "https:"].includes(url.protocol)) return null;
  return <Content {...props} url={url} />;
}

function Content({
  anchor,
  since,
  close,
  hold,
  leave,
  url,
  link,
  threadRef,
  environmentId,
  onWatch,
}: PopupProps & { url: URL }) {
  const env = environmentOf(environmentId, threadRef);
  const gt = useGT();
  const locale = useLocale();
  const target = previewTarget(url.href);
  const href = target?.original;
  const session = threadRef
    ? Object.values(readThreadPreviewState(threadRef).sessions).find(
        (tab) =>
          tab.profileId !== INCOGNITO_BROWSER_PROFILE_ID &&
          tab.navStatus._tag === "Success" &&
          tab.navStatus.url === url.href,
      )
    : undefined;
  const tabTitle = session?.navStatus._tag === "Success" ? session.navStatus.title : null;

  const [data, setData] = useState<ScientLinkPreview | null | undefined>(() => {
    if (!env || !href) return null;
    const cached = cachedLink(env, href);
    return cached?.image && !cached.thumbnail ? undefined : cached;
  });
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only the still-hovered link may present a completed snapshot
  useEffect(() => {
    if (!env || !href || data !== undefined) return;
    // Keep the anchor responsive without flashing a provisional title or empty card.
    anchor.setAttribute("aria-busy", "true");
    let current = true;
    let present = true;
    let known: ScientLinkPreview | null = null;
    const show = (value: ScientLinkPreview | null) => {
      if (!current) return;
      current = false;
      setData(value);
    };
    const deadline = setTimeout(
      () => show(known),
      Math.max(0, since + DECIDE_MS - performance.now()),
    );
    void readLink(
      env,
      href,
      () => present,
      (value) => {
        known = value;
      },
    ).then(show);
    return () => {
      current = false;
      present = false;
      clearTimeout(deadline);
      anchor.removeAttribute("aria-busy");
    };
  }, [anchor, env, href, since, data]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape must cancel a lookup before the popup has mounted
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const doc = anchor.ownerDocument;
    doc.addEventListener("keydown", escape);
    return () => doc.removeEventListener("keydown", escape);
  }, [anchor, close]);
  if (data === undefined) return null;
  // Where the page is: a DOI can stand for an arXiv address.
  const site = target?.kind === "html" ? target.url : url;
  const kind = data?.kind;
  const Icon =
    kind === "Video"
      ? Play
      : kind === "Product"
        ? ShoppingBag
        : kind === "Recipe"
          ? Utensils
          : kind === "Event"
            ? CalendarDays
            : kind === "Article" || kind === "Preprint"
              ? BookOpen
              : Globe;
  const youtube = target?.kind === "youtube" && data;
  const paper = data?.publication;
  const venue = paper?.venue;
  const publisher =
    paper &&
    publisherMark({
      type: kind === "Preprint" ? "preprint" : "article",
      url: site.href,
      containerTitle: venue ?? null,
      identifiers: kind !== "Preprint" && data?.doi ? [{ scheme: "doi", value: data.doi }] : [],
    });
  const forge = sourceControlClients.findByPublicDomain(url.hostname);
  const brand = forge?.icon;
  // A paper's card shows the title it saves. An open tab's could be another page's, and alone it
  // would take the place of Save to Library.
  const title = target?.paper || paper ? data?.title : tabTitle || data?.title;

  const image =
    data?.thumbnail && !failed ? (
      <img
        src={data.thumbnail}
        alt=""
        onError={() => setFailed(true)}
        className={
          youtube
            ? "aspect-[2.35] w-full object-cover"
            : "w-16 max-h-17 shrink-0 rounded-md object-contain"
        }
      />
    ) : null;
  const popup = (children: ReactNode) => (
    <PreviewCard
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <PreviewCardPopup
        anchor={anchor}
        align="center"
        ref={(card) => {
          // "In Library" and Open PDF arrive after the card is up; they must not resize it.
          if (card) card.style.width = `${Math.ceil(parseFloat(getComputedStyle(card).width))}px`;
        }}
        onPointerEnter={hold}
        onPointerLeave={leave}
        onFocus={hold}
        onBlur={leave}
        className={
          youtube
            ? "w-86 max-w-[calc(100vw-1.5rem)] overflow-hidden"
            : "w-max max-w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden"
        }
      >
        {children}
      </PreviewCardPopup>
    </PreviewCard>
  );
  if (youtube) {
    const poster = (
      <>
        <span className="absolute inset-0 flex items-center justify-center bg-black/10 transition-colors hover:bg-black/20">
          <span className="flex h-9 w-13 items-center justify-center rounded-xl bg-red-600 text-white shadow-sm">
            <Play className="size-4 fill-current" />
          </span>
        </span>
        {image}
      </>
    );
    const buttonClass = "relative block w-full aspect-[2.35] overflow-hidden bg-muted";
    return popup(
      <div data-scient-link-preview="" className="max-h-(--available-height) overflow-auto">
        {onWatch ? (
          <button
            type="button"
            aria-label={gt`Watch in Scient`}
            className={buttonClass}
            onClick={() => {
              close();
              onWatch();
            }}
          >
            {poster}
          </button>
        ) : (
          cloneElement(link, { className: buttonClass, "aria-label": gt`Watch on YouTube` }, poster)
        )}
        <div className="px-3 py-2 text-start">
          {cloneElement(
            link,
            {
              className:
                "block w-full text-start text-sm font-medium text-foreground hover:underline",
              dir: "auto",
            },
            <span className="block truncate">{title}</span>,
          )}
          <div className="truncate text-xs text-muted-foreground" dir="auto">
            {["YouTube", ...(data?.details ?? [])].join(" · ")}
          </div>
        </div>
      </div>,
    );
  }

  const host = site.host.replace(/^www\./i, "");
  const fallback = <Icon className="size-4.5" />;
  const mark = (
    <span className="flex size-5 shrink-0 items-center justify-center">
      {publisher ? (
        <img
          src={publisher.url}
          alt={publisher.name}
          className="size-5 rounded-sm object-contain"
        />
      ) : brand ? (
        <SourceControlIconArtwork icon={brand} className="size-5" />
      ) : threadRef ? (
        <SiteMark threadRef={threadRef} url={url.href} fallback={fallback} />
      ) : (
        fallback
      )}
    </span>
  );
  if (!title) {
    // Nothing is known about the page, so say where the link goes rather than repeat its text.
    return popup(
      <div
        data-scient-link-preview=""
        className="flex min-w-0 items-center gap-1.5 px-3 py-2 text-xs leading-5 text-muted-foreground"
      >
        {mark}
        {cloneElement(
          link,
          { className: "block min-w-0 truncate text-muted-foreground hover:underline", dir: "ltr" },
          <>
            <span className="font-medium text-foreground">{host}</span>
            {readablePath(url)}
          </>,
        )}
        {threadRef && target?.paper ? (
          <LinkLibraryActions threadRef={threadRef} url={url} preview={null} />
        ) : null}
      </div>,
    );
  }

  const details = (data?.details ?? [])
    .filter((value) => !venue || value !== venue)
    .map((value) => readableDate(value, locale));
  const year = paper && /^\d{4}$/.test(details.at(-1) ?? "") ? details.pop() : null;
  const secondary = details.join(" · ") || (!paper ? data?.description : "");
  const header = (
    <div className="flex min-w-0 items-center gap-1.5 text-xs leading-5 text-muted-foreground">
      {mark}
      {venue ? (
        <span className="min-w-0 truncate font-medium text-foreground" dir="auto">
          {venue}
        </span>
      ) : null}
      {/* A DOI's resolver says nothing the journal does not. */}
      {venue && host === "doi.org" ? null : (
        <bdi dir="ltr" className={venue ? "max-w-1/2 shrink-0 truncate" : "min-w-0 truncate"}>
          {host}
        </bdi>
      )}
      {kind && !venue ? <span className="ms-auto max-w-1/3 truncate">{kind}</span> : null}
    </div>
  );
  const heading = cloneElement(
    link,
    {
      className:
        "block w-full text-start text-sm leading-5 font-medium text-foreground wrap-anywhere hover:underline",
      dir: "auto",
    },
    <span className={paper || !secondary ? "line-clamp-3" : "line-clamp-2"}>{title}</span>,
  );
  return popup(
    <div
      data-scient-link-preview=""
      className="max-h-(--available-height) overflow-auto px-3 py-2.5 text-start"
    >
      {paper ? header : null}
      <div className="flex items-center gap-3">
        <div className="min-w-0 grow">
          {!paper ? header : null}
          <div className="mt-1">{heading}</div>
          {!paper && secondary ? (
            <div
              className="mt-0.5 line-clamp-2 text-[13px] leading-4.5 wrap-anywhere text-muted-foreground"
              dir="auto"
            >
              {secondary}
            </div>
          ) : null}
        </div>
        {image}
      </div>
      {paper && data ? (
        <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
          {secondary ? (
            <span dir="auto" className="min-w-0 truncate">
              {secondary}
            </span>
          ) : null}
          {year ? (
            <span className="shrink-0">
              {secondary ? "· " : ""}
              {year}
            </span>
          ) : null}
          {threadRef ? <LinkLibraryActions threadRef={threadRef} url={url} preview={data} /> : null}
        </div>
      ) : null}
    </div>,
  );
}
