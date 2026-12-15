import { useNavigate } from "@tanstack/react-router";
import {
  addProjectRemoteSourceLabel,
  buildAddProjectRemoteSourceReadiness,
  getAddProjectInitialQuery,
  sortAddProjectProviderSources,
} from "@t3tools/client-runtime/operations/projects";
import { useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  FileArchiveIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
  LayoutGridIcon,
  MonitorIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import type { DraftId } from "~/composerDraftStore";
import { remoteProjectSourceIcon } from "~/components/CommandPaletteAddProject";
import { toastManager } from "~/components/ui/toast";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { sourceControlEnvironment } from "~/state/sourceControl";
import { GoogleDriveMark, OverleafMark } from "../files/ExternalFolderMarks";
import { overleafAddProjectItem } from "../overleaf/OverleafNewProject";
import { useOverleafTokenSaved } from "../overleaf/overleafStore";
import { ScientProjectImportAction } from "./ScientProjectImportAction";

interface Choice {
  id: string;
  icon: ReactNode;
  title: string;
  detail: string;
  disabled?: boolean;
  run: () => void;
}

function Card({ choice, large = false }: { choice: Choice; large?: boolean }) {
  return (
    <button
      type="button"
      aria-label={choice.title}
      aria-description={choice.detail}
      className={cn(
        "relative flex min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-3 text-start shadow-xs transition-colors outline-none hover:border-primary/60 hover:bg-primary/5 focus-visible:border-primary [&_svg]:shrink-0",
        large && "flex-col items-start",
        large && choice.id === "create" && "border-primary/40 bg-primary/5 text-primary",
        large && choice.id === "more" && "max-sm:flex-row pe-6",
      )}
      disabled={choice.disabled}
      onClick={choice.run}
    >
      {choice.icon}
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="block text-[13px] font-medium tracking-tight text-foreground">
          {choice.title}
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{choice.detail}</span>
      </span>
      {large && choice.id === "more" ? (
        <ArrowUpRightIcon
          aria-hidden
          className="absolute end-3 top-3 size-3.5 text-muted-foreground rtl:-rotate-90"
        />
      ) : null}
    </button>
  );
}

export function ProjectStartCards({
  draftId,
  mode,
}: {
  draftId: DraftId | null;
  mode: "start" | "home";
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const home = mode === "home";
  const [driveHelp, setDriveHelp] = useState(false);
  const [more, setMore] = useState(false);
  const primary = usePrimaryEnvironment();
  const id = primary?.environmentId;
  const config = primary?.serverConfig;
  const discover = (home || more || driveHelp) && primary?.connection.phase === "connected" && !!id;
  const discovery = useEnvironmentQuery(
    discover ? sourceControlEnvironment.discovery({ environmentId: id, input: {} }) : null,
  );
  const token = useOverleafTokenSaved(discover ? id : null);
  const local =
    discover &&
    primary.entry.target._tag === "PrimaryConnectionTarget" &&
    !(navigator.platform.startsWith("Win") && config?.environment.platform.os === "linux");
  const canImportZip =
    local && !!config?.scientProjectTransfers && !!window.desktopBridge?.pickProjectZip;
  const [drive, setDrive] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discover native Drive mounts only while local project choices are visible
  useEffect(() => {
    if (!local) return;
    let active = true;
    void window.desktopBridge?.localDriveFolder?.().then(
      (root) => {
        if (active) setDrive(root);
      },
      () => {
        if (active) setDrive(null);
      },
    );
    return () => {
      active = false;
    };
  }, [local]);

  const chooseLocation = () => openCommandPalette({ open: "add-project", draftId });
  const gitMissing = discovery.data?.versionControlSystems.some(
    (v) => v.kind === "git" && v.status === "missing",
  );
  const setup = () => {
    void navigate({
      to: "/settings/source-control",
      hash: "source-control",
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: false, settingsTargetBlock: "start" },
    });
  };
  const zip: Choice = {
    id: "zip",
    icon: <FileArchiveIcon className="size-[18px]" aria-hidden />,
    title: gt`Import ZIP`,
    detail: gt`Create a project from a ZIP file`,
    run: () => {
      void window.desktopBridge?.pickProjectZip?.().then(
        (zipPath) => {
          if (!zipPath) return;
          if (!/\.zip$/i.test(zipPath)) {
            toastManager.add({ type: "error", title: gt`Choose a local ZIP file.` });
            return;
          }
          const name =
            zipPath
              .split(/[\\/]/)
              .at(-1)
              ?.replace(/\.zip$/i, "") ?? "";
          openCommandPalette({ open: "add-project", draftId, projectAction: { zipPath, name } });
        },
        () => toastManager.add({ type: "error", title: gt`Choose a local ZIP file.` }),
      );
    },
  };
  const start: Choice[] = [
    {
      id: "create",
      icon: <FolderPlusIcon aria-hidden className="size-[19px]" />,
      title: gt`New project`,
      detail: home ? gt`Start with a name` : gt`Name it to create a folder`,
      run: () =>
        openCommandPalette({
          open: "add-project",
          draftId,
          ...(config?.scientProjectsRoot || config?.newProjectsRoot
            ? { projectAction: "create" as const }
            : {}),
        }),
    },
    {
      id: "open",
      icon: <FolderOpenIcon aria-hidden className="size-[19px]" />,
      title: gt`Choose a folder`,
      detail: home ? gt`Use existing files` : gt`Use files you already have`,
      run: () =>
        openCommandPalette({
          open: "add-project",
          draftId,
          ...(id ? { projectAction: "open" as const } : {}),
        }),
    },
  ];
  const extra: Choice[] = [];
  const readiness = buildAddProjectRemoteSourceReadiness(discovery.data ?? null);
  const hosts = sortAddProjectProviderSources(
    readiness,
    config?.settings.offeredSourceControlProviders,
  );
  if (id && config) {
    const url: Choice = {
      id: "url",
      title: gt`Git URL`,
      detail: gitMissing ? gt`Set up Git` : gt`Clone from a link`,
      icon: remoteProjectSourceIcon("url", "size-[18px]"),
      run: gitMissing
        ? setup
        : () =>
            openCommandPalette({ open: "add-project", draftId, projectAction: { source: "url" } }),
    };
    (home && !gitMissing ? start : extra).push(url);
    for (const source of hosts) {
      const provider = discovery.data?.sourceControlProviders.find((p) => p.kind === source);
      const connected = readiness(source).ready && provider?.auth.status === "authenticated";
      const checking = discovery.isPending && !provider;
      const item: Choice = {
        id: source,
        title: addProjectRemoteSourceLabel(source),
        icon: remoteProjectSourceIcon(source, "size-[18px]"),
        detail: checking
          ? gt`Checking…`
          : gitMissing
            ? gt`Set up Git`
            : connected
              ? gt`Clone a repository`
              : gt`Connect account`,
        disabled: checking,
        run: connected
          ? () => openCommandPalette({ open: "add-project", draftId, projectAction: { source } })
          : setup,
      };
      (home && source === "github" && connected ? start : extra).push(item);
    }
    const overleaf = overleafAddProjectItem(
      {
        environmentId: id,
        location: getAddProjectInitialQuery(config.settings.addProjectBaseDirectory),
        isPrimary: true,
      },
      messages,
    );
    const saved = token.loaded && token.saved;
    const paper: Choice = {
      id: "overleaf",
      icon: <OverleafMark className="size-[19px]" aria-hidden />,
      title: gt`Overleaf`,
      detail: gitMissing ? gt`Set up Git` : saved ? gt`Sync a paper` : gt`Add Git token`,
      run: gitMissing
        ? setup
        : () => {
            void overleaf.run();
          },
    };
    (home && saved && !gitMissing ? start : extra).push(paper);
    if (canImportZip) extra.push(zip);
    if (local && window.desktopBridge) {
      (home && drive ? start : extra).push({
        id: "drive",
        title: gt`Google Drive`,
        detail: drive
          ? gt`Choose a local folder`
          : canImportZip
            ? gt`Synced folder or ZIP`
            : gt`Choose a synced folder`,
        icon: <GoogleDriveMark className="size-[18px]" aria-hidden />,
        run: () =>
          drive
            ? openCommandPalette({
                open: "add-project",
                draftId,
                projectAction: { driveRoot: drive },
              })
            : setDriveHelp(true),
      });
    }
    // Hosts are opt-in. Keep their setup discoverable without overriding picker preferences.
    extra.push({
      id: "git-services",
      icon: <GitBranchIcon aria-hidden className="size-[18px]" />,
      title: gt`Other Git services`,
      detail: gt`Set up GitLab, Bitbucket and more`,
      run: setup,
    });
  }
  extra.push({
    id: "locations",
    title: gt`Other locations`,
    detail: gt`Browse folders and machines`,
    icon: <MonitorIcon aria-hidden className="size-[18px]" />,
    run: chooseLocation,
  });
  const moreLabel = gt`More options`;
  if (!home)
    start.push({
      id: "more",
      icon: <LayoutGridIcon aria-hidden className="size-[18px]" />,
      title: moreLabel,
      detail: hosts.some((host) => host === "github")
        ? gt`Git URL, GitHub, Overleaf`
        : gt`Git URL, Overleaf and more`,
      run: () => setMore(true),
    });
  return (
    <div
      data-project-start-cards={mode}
      className={cn(
        "pointer-events-auto mx-auto w-full",
        home ? "max-w-[39rem]" : "mt-5 max-w-[37rem]",
      )}
    >
      {home ? (
        <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
          <span>{gt`Other ways to start`}</span>
          <Button variant="ghost-muted" size="xs" onClick={() => setMore(true)}>
            {moreLabel}
            <ArrowUpRightIcon aria-hidden className="size-3.5 rtl:-rotate-90" />
          </Button>
        </div>
      ) : null}
      <div
        className={cn(
          "grid grid-cols-2 gap-2 max-sm:[&>:last-child:nth-child(odd)]:col-span-full",
          start.length === 3 || start.length === 6
            ? "sm:grid-cols-3"
            : start.length === 5 &&
                "sm:grid-cols-6 sm:[&>*]:col-span-2 sm:[&>:nth-child(n+4)]:col-span-3",
        )}
      >
        {start.map((choice) => (
          <Card key={choice.id} choice={choice} large={!home} />
        ))}
      </div>
      {!home ? <ScientProjectImportAction card /> : null}
      <Dialog
        open={more || driveHelp}
        onOpenChange={(open) => {
          setMore(open);
          setDriveHelp(false);
        }}
      >
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{driveHelp ? gt`Google Drive` : moreLabel}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-2 sm:grid-cols-2 sm:[&>:last-child:nth-child(odd)]:col-span-full">
              {(driveHelp
                ? [
                    {
                      id: "synced",
                      title: gt`Choose a synced folder`,
                      detail: gt`Work directly with local files`,
                      icon: <FolderOpenIcon className="size-[18px]" aria-hidden />,
                      run: () =>
                        openCommandPalette({ open: "add-project", draftId, projectAction: "open" }),
                    },
                    ...(canImportZip
                      ? [
                          {
                            ...zip,
                            title: gt`Import a downloaded ZIP`,
                            detail: gt`Work on an independent copy`,
                          },
                        ]
                      : []),
                  ]
                : extra
              ).map((choice) => (
                <Card
                  key={choice.id}
                  choice={{
                    ...choice,
                    run: () => {
                      setMore(false);
                      setDriveHelp(false);
                      choice.run();
                    },
                  }}
                />
              ))}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
