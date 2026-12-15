import { T } from "gt-react";
import { AudioLinesIcon, LibraryIcon, PodcastIcon } from "lucide-react";
import { MenuItem } from "~/components/ui/menu";

export function CollectionMenuItems({
  onLibrary,
  onPodcasts,
  onSessions,
}: {
  onLibrary: (() => void) | undefined;
  onPodcasts: (() => void) | undefined;
  onSessions: (() => void) | undefined;
}) {
  return (
    <>
      <MenuItem disabled={!onLibrary} onClick={onLibrary}>
        <LibraryIcon className="text-blue-600 dark:text-blue-400" />
        <T>Library</T>
      </MenuItem>
      <MenuItem disabled={!onPodcasts} onClick={onPodcasts}>
        <PodcastIcon className="text-violet-600 dark:text-violet-400" />
        <T>Podcasts</T>
      </MenuItem>
      <MenuItem disabled={!onSessions} onClick={onSessions}>
        <AudioLinesIcon className="text-orange-600 dark:text-orange-400" />
        <T>Sessions</T>
      </MenuItem>
    </>
  );
}
