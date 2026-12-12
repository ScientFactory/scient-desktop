// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off -- Local Playwright tab and WebSocket lifetimes.
import type * as Preview from "@t3tools/contracts";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import type { Dialog, FileChooser } from "playwright-core";
import type { PreviewAutomationInvokeInput as Request } from "../../mcp/PreviewAutomationBroker.ts";
import { SessionControl } from "../../preview/SessionControl.ts";
import * as Page from "../../preview/ServerBrowserPage.ts";
import {
  borrowChrome,
  sharedChrome,
  type ChromeProfile,
  type ChromeDownload,
} from "./ChromeRelay.ts";

export function targetsChrome(request: Request) {
  return (
    request.tabId?.startsWith("chrome:") === true ||
    (request.operation === "status" &&
      (request.input as { browser?: string } | undefined)?.browser === "chrome")
  );
}

type Status = Preview.PreviewAutomationStatus;
type Download = NonNullable<Status["downloads"]>[number];
type Selection = {
  owner: string;
  port: number;
  grant: string;
  profile: Pick<ChromeProfile, "id" | "name">;
  tab: ChromeProfile["tabs"][number];
  expires: number;
};
type Loan = Awaited<ReturnType<typeof borrowChrome>> & {
  owner: string;
  profile: Selection["profile"];
  control: SessionControl;
  lifetime: AbortController;
  downloads: Download[];
  dialog?: Dialog;
  chooser?: FileChooser;
  idle: ReturnType<typeof setTimeout>;
};

const ownerOf = ({ scope }: Request) =>
  JSON.stringify([
    scope.environmentId,
    scope.providerInstanceId,
    scope.providerSessionId,
    scope.threadId,
  ]);

function status(tabId: string, loan: Loan): Status {
  const { page, profile, dialog, chooser, downloads } = loan;
  const url = page.url();
  return {
    available: true,
    visible: false,
    notVisibleReason: "Open in installed Chrome.",
    tabId,
    url,
    title: null,
    loading: false,
    profiles: [profile],
    tabs: [{ tabId, url, profileId: profile.id, owner: "agent", ownedByCaller: true }],
    control: { owner: "agent", ownedByCaller: true, generation: loan.control.generation },
    dialog: dialog
      ? { type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() }
      : null,
    fileChooser: chooser ? { multiple: chooser.isMultiple(), accept: "" } : null,
    downloads: [...downloads],
  };
}

async function recordDownload(item: ChromeDownload, started: number, downloads: Download[]) {
  if (
    item.state !== "complete" ||
    !(Date.parse(item.startTime) >= started) ||
    !NodePath.isAbsolute(item.filename)
  )
    return;
  const stat = await NodeFSP.stat(item.filename).catch(() => null);
  if (!stat?.isFile() || (item.fileSize >= 0 && stat.size !== item.fileSize)) return;
  const completedAt = item.endTime ?? item.startTime;
  if (downloads.some((d) => d.path === item.filename && d.completedAt === completedAt)) return;
  downloads.unshift({
    fileName: NodePath.basename(item.filename),
    path: item.filename,
    sizeBytes: stat.size,
    url: item.finalUrl || item.url,
    completedAt,
  });
  downloads.splice(20);
}

async function act(loan: Loan, request: Request, timeout: number) {
  const { page, cdp } = loan;
  const input = request.input;
  if (loan.dialog && request.operation !== "dialog")
    throw new Error("Answer the pending Chrome dialog first.");
  if (
    ["click", "hover", "drag", "type", "select"].includes(request.operation) &&
    (await page.evaluate("document.hidden"))
  )
    throw new Error("Show this tab in Chrome before interacting with it.");
  switch (request.operation) {
    case "snapshot": {
      const options = input as { pixelsRequired?: boolean; fullScreenshot?: boolean };
      const render = {
        page,
        cdp,
        renderScale: "display" as const,
        consoleEntries: [],
        networkEntries: [],
        actionTimeline: [],
        fullScreenshot: options.fullScreenshot,
      };
      return options.pixelsRequired === false
        ? Page.snapshotMetadata(render)
        : Page.snapshot(render);
    }
    case "navigate": {
      const { target, url, readiness } = input as Preview.PreviewAutomationNavigateInput;
      const address = url ?? (target?.kind === "url" ? target.url : undefined);
      if (!address || !/^https?:\/\//i.test(address))
        throw new Error("Use an absolute HTTP or HTTPS URL for Chrome.");
      await page.goto(address, {
        timeout,
        waitUntil:
          readiness === "none"
            ? "commit"
            : readiness === "domContentLoaded"
              ? "domcontentloaded"
              : "load",
      });
      return status(request.tabId!, loan);
    }
    case "dialog": {
      const { accept, promptText } = input as Preview.PreviewAutomationDialogInput;
      const dialog = loan.dialog;
      if (!dialog) throw new Error("No Chrome dialog is open.");
      if (accept) await dialog.accept(promptText);
      else await dialog.dismiss();
      if (dialog === loan.dialog) delete loan.dialog;
      return status(request.tabId!, loan);
    }
    case "evaluate":
      return Page.evaluate(cdp, input as Preview.PreviewAutomationEvaluateInput, timeout);
    case "click":
      await Page.click(page, {
        ...(input as Preview.PreviewAutomationClickInput),
        timeoutMs: timeout,
      });
      break;
    case "type":
      await Page.type(page, {
        ...(input as Preview.PreviewAutomationTypeInput),
        timeoutMs: timeout,
      });
      break;
    case "select":
      await Page.select(page, input as Preview.PreviewAutomationSelectInput);
      break;
    case "hover":
      await Page.hover(page, input as Preview.PreviewAutomationHoverInput);
      break;
    case "drag":
      await Page.drag(page, input as Preview.PreviewAutomationDragInput);
      break;
    case "press":
      await Page.press(page, input as Preview.PreviewAutomationPressInput);
      break;
    case "scroll":
      await Page.scroll(page, input as Preview.PreviewAutomationScrollInput);
      break;
    case "waitFor":
      await Page.waitFor(page, input as Preview.PreviewAutomationWaitForInput);
      break;
    case "upload": {
      const upload = input as Preview.PreviewAutomationUploadInput;
      if (upload.paths.some((path) => !NodePath.isAbsolute(path)))
        throw new Error("Upload paths must be absolute.");
      let total = 0;
      const files = await Promise.all(
        upload.paths.map(async (path) => {
          const stat = await NodeFSP.stat(path);
          total += stat.size;
          if (!stat.isFile() || total >= 50 * 1024 * 1024)
            throw new Error("Select regular files totaling less than 50 MB.");
          const buffer = await NodeFSP.readFile(path, { signal: loan.lifetime.signal });
          return { name: NodePath.basename(path), buffer, mimeType: "application/octet-stream" };
        }),
      );
      const locator = Page.targetLocator(page, upload);
      if (locator) await locator.setInputFiles(files, { timeout });
      else if (loan.chooser) {
        await loan.chooser.setFiles(files, { timeout });
        delete loan.chooser;
      } else throw new Error("Pass the file input locator or open a file picker.");
      break;
    }
    default:
      throw new Error("This operation is unavailable on borrowed Chrome tabs.");
  }
  return {};
}

export class ChromeTabs {
  private readonly choices = new Map<string, Selection>();
  private readonly loans = new Map<string, Loan>();
  private readonly list: typeof sharedChrome;
  private readonly borrow: typeof borrowChrome;
  constructor(list = sharedChrome, borrow = borrowChrome) {
    this.list = list;
    this.borrow = borrow;
  }

  private async inventory(owner: string, signal: AbortSignal): Promise<Status> {
    const entries = await this.list(signal);
    const profiles: Selection["profile"][] = [];
    const tabs: NonNullable<Status["tabs"]>[number][] = [];
    for (const [key, value] of this.choices)
      if (value.owner === owner || value.expires <= performance.now()) this.choices.delete(key);
    for (const {
      port,
      profile: { id, name, grant, tabs: pages },
    } of entries) {
      if (entries.filter((entry) => entry.profile.id === id).length !== 1)
        throw new Error(
          "Multiple relays report this Chrome profile. Keep one connection and refresh.",
        );
      const profile = { id, name };
      profiles.push(profile);
      for (const tab of pages) {
        const tabId = "chrome:pick:" + NodeCrypto.randomBytes(24).toString("base64url");
        this.choices.set(tabId, {
          owner,
          port,
          profile,
          grant,
          tab,
          expires: performance.now() + 120000,
        });
        tabs.push({
          tabId,
          url: tab.url,
          profileId: id,
          title: tab.title,
          windowId: tab.windowId,
          active: tab.active,
        });
      }
    }
    return {
      available: profiles.length > 0,
      visible: false,
      tabId: null,
      url: null,
      title: null,
      loading: false,
      profiles,
      tabs,
      accountsNote: profiles.length
        ? "Use preview_open with only the chosen tabId within two minutes. This brings that Chrome tab forward. Pass its returned tabId to every action. scient_preview_close releases it and keeps it open."
        : "No shared Chrome profiles found. Check the local Scient Agent relay and Share this Chrome profile in extension options.",
    };
  }

  async invoke(request: Request, signal: AbortSignal) {
    const { operation, tabId } = request;
    const owner = ownerOf(request);
    const timeout = request.timeoutMs ?? 15000;
    const deadline = performance.now() + timeout;
    const stop = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    stop.throwIfAborted();
    if (!tabId && operation === "status") return this.inventory(owner, stop);
    if (!tabId) throw new Error("Choose a shared Chrome tab first.");
    const selection = this.choices.get(tabId);
    if (selection && selection.owner === owner && selection.expires > performance.now()) {
      const { tab, profile, port } = selection;
      if (operation === "status") {
        const entries = await this.list(stop);
        const matches = entries.filter((entry) => entry.profile.id === profile.id);
        const current =
          matches.length === 1 &&
          matches[0]?.port === port &&
          matches[0].profile.grant === selection.grant
            ? matches[0].profile.tabs.find((row) => row.targetId === tab.targetId)
            : undefined;
        if (!current || current.url !== tab.url) {
          this.choices.delete(tabId);
          throw new Error("Chrome sharing or this page changed. List shared tabs again.");
        }
        return {
          available: true,
          visible: false,
          tabId,
          url: tab.url,
          title: tab.title,
          loading: false,
          profiles: [profile],
          tabs: [{ tabId, url: tab.url, profileId: profile.id }],
        };
      }
      if (operation !== "open") throw new Error("Borrow this tab with preview_open first.");
      const input = request.input as Preview.PreviewAutomationOpenInput;
      if (
        input.url ||
        input.reuseExistingTab === false ||
        (input.profileId !== undefined && input.profileId !== profile.id)
      )
        throw new Error("Borrow a Chrome tab by tabId alone.");
      this.choices.delete(tabId);
      const lifetime = new AbortController();
      const cancel = () => lifetime.abort();
      stop.addEventListener("abort", cancel, { once: true });
      try {
        const started = Date.now();
        const downloads: Download[] = [];
        const lease = await this.borrow(
          port,
          profile.id,
          tab.targetId,
          selection.grant,
          input.open !== false,
          lifetime,
          (item) => {
            void recordDownload(item, started, downloads);
          },
        );
        lifetime.signal.throwIfAborted();
        const id = "chrome:tab:" + NodeCrypto.randomBytes(24).toString("base64url");
        const loan: Loan = {
          ...lease,
          profile,
          owner,
          downloads,
          control: new SessionControl(owner),
          lifetime,
          idle: setTimeout(cancel, 600000),
        };
        loan.idle.unref();
        lifetime.signal.addEventListener(
          "abort",
          () => {
            this.loans.delete(id);
            clearTimeout(loan.idle);
            void loan.control.close();
          },
          { once: true },
        );
        loan.page.on("dialog", (dialog) => {
          loan.dialog = dialog;
        });
        loan.page.on("filechooser", (chooser) => {
          loan.chooser = chooser;
        });
        loan.page.on("framenavigated", (frame) => {
          if (frame === loan.page.mainFrame()) {
            Page.invalidateRefs(loan.page);
            delete loan.chooser;
          }
        });
        this.loans.set(id, loan);
        return {
          ...status(id, loan),
          title: tab.title,
          accountsNote:
            "Use this returned tabId for every Chrome action. Release with scient_preview_close. Idle access ends after ten minutes.",
        };
      } finally {
        stop.removeEventListener("abort", cancel);
      }
    }
    const loan = this.loans.get(tabId);
    if (!loan || loan.owner !== owner)
      throw new Error("Chrome tab unavailable. List shared tabs again.");
    if (operation === "status") return status(tabId, loan);

    const cancel = () => loan.lifetime.abort();
    stop.addEventListener("abort", cancel, { once: true });
    try {
      if (operation === "close") {
        this.loans.delete(tabId);
        void loan.control.close();
        await loan.release();
        return {};
      }
      loan.idle.refresh();
      return await loan.control.agent(
        owner,
        () => act(loan, request, Math.max(1, Math.floor(deadline - performance.now()))),
        deadline,
      );
    } finally {
      stop.removeEventListener("abort", cancel);
    }
  }
}
