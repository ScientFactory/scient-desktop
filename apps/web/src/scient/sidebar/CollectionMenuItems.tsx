import { T } from "gt-react";
import { LibraryIcon, PodcastIcon } from "lucide-react";
import { MenuItem } from "~/components/ui/menu";

export function CollectionMenuItems({
  onLibrary,
  onPodcasts,
}: {
  onLibrary: (() => void) | undefined;
  onPodcasts: (() => void) | undefined;
}) {
  return (
    <>
      <MenuItem disabled={!onLibrary} onClick={onLibrary}>
        <LibraryIcon />
        <T>Library</T>
      </MenuItem>
      <MenuItem disabled={!onPodcasts} onClick={() => onPodcasts?.()}>
        <PodcastIcon />
        <T>Podcasts</T>
      </MenuItem>
    </>
  );
}
