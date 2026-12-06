import { createFileRoute } from "@tanstack/react-router";
import { SidebarInset } from "~/components/ui/sidebar";
import { PodcastsPage } from "~/scient/podcast/PodcastsPage";

export const Route = createFileRoute("/_chat/podcasts")({
  component: () => (
    <SidebarInset className="h-dvh min-w-0">
      <PodcastsPage />
    </SidebarInset>
  ),
});
