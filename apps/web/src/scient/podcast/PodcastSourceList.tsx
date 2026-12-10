import { useGT } from "gt-react";
import { Button } from "~/components/ui/button";
import type { PodcastSourceListEntry } from "./podcastSourceReport";

export function PodcastSourceList({
  entries,
  onOpen,
  finished = false,
}: {
  entries: readonly PodcastSourceListEntry[];
  onOpen: (entry: PodcastSourceListEntry) => void;
  finished?: boolean;
}) {
  const gt = useGT();
  return (
    <ul className="mt-2 grid gap-2 break-words">
      {entries.map((entry) => {
        const { name, path, sourceId, status, reason, pdfPages, pdfFileName } = entry;
        const used = status !== "unreadable";
        const pages = pdfPages
          ?.map(({ first, last }) => (first === last ? String(first) : `${first}–${last}`))
          .join(", ");
        return (
          <li key={JSON.stringify([path, sourceId, name])}>
            <div className="flex flex-wrap items-baseline gap-x-2">
              {(path || sourceId) && (used || !finished) ? (
                <Button
                  variant="link"
                  size="xs"
                  className="h-auto whitespace-normal break-all text-start"
                  onClick={() => onOpen(entry)}
                >
                  {name}
                </Button>
              ) : (
                <span>{name}</span>
              )}
              {status && (
                <span
                  className={used ? "text-xs text-muted-foreground" : "text-xs text-destructive"}
                >
                  {status === "unreadable"
                    ? gt`Could not read`
                    : status === "abstract"
                      ? gt`Abstract only`
                      : finished
                        ? gt`Used`
                        : gt`Ready`}
                </span>
              )}
            </div>
            {used && pages && (
              <p className="text-xs text-muted-foreground">
                {pdfFileName && `${pdfFileName} · `}
                {pdfPages?.length === 1 && pdfPages[0]?.first === pdfPages[0]?.last
                  ? gt`Text from PDF page ${{ page: pages }}`
                  : gt`Text from PDF pages ${{ pages }}`}
              </p>
            )}
            {reason && <p className="text-xs text-muted-foreground">{reason}</p>}
          </li>
        );
      })}
    </ul>
  );
}
