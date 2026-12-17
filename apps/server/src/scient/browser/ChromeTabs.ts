// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off -- Local Playwright tab and WebSocket lifetimes.
import type * as Preview from "@t3tools/contracts";
import { PreviewAutomationActInputs } from "@t3tools/contracts";
import { normalizePreviewUrl } from "@t3tools/shared/preview";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import type { Dialog, FileChooser } from "playwright-core";
import type { PreviewAutomationInvokeInput as Request } from "../../mcp/PreviewAutomationBroker.ts";
import { SessionControl } from "../../preview/SessionControl.ts";
import * as Page from "../../preview/ServerBrowserPage.ts";
import {
  accountHistory,
  isAccountsDetection,
  accountsWorldDispatch,
  accountsWorldEvaluation,
  outsidePrivateHistory,
  statusOffPrivateHistory,
  typeAccountValue,
  waitForAccountPage,
} from "../accounts/agent/browserOperations.ts";
import { HumanControl, keepInterruption } from "./HumanControl.ts";
import {
  connectChrome,
  type ChromeTarget,
  type sharedChrome,
  type ChromeProfile,
  type ChromeDownload,
} from "./ChromeRelay.ts";

export function isChromeProfileId(id: unknown): id is string {
  return typeof id === "string" && /^chrome-[0-9a-f]{32}$/.test(id);
}

// A new loan outlives the opening tool call. Showing a tab again keeps its original lifetime.
export function newChromeLifetime(input: Preview.PreviewAutomationOpenInput) {
  return isChromeProfileId(input.profileId) || input.tabId?.startsWith("chrome:pick:")
    ? new AbortController()
    : undefined;
}

export function targetsChrome(request: Request) {
  const input = request.input as { browser?: string; profileId?: string } | undefined;
  return (
    request.tabId?.startsWith("chrome:") === true ||
    (request.operation === "status" && input?.browser === "chrome") ||
    (request.operation === "open" && isChromeProfileId(input?.profileId))
  );
}

type Status = Preview.PreviewAutomationStatus;
type Download = NonNullable<Status["downloads"]>[number];
type ProfileChoice = {
  owner: string;
  port: number;
  grant: string;
  profile: Pick<ChromeProfile, "id" | "name">;
  expires: number;
};
type Selection = ProfileChoice & { tab: ChromeProfile["tabs"][number] };
type Listing = ProfileChoice & { listingId: string; canCreate: boolean };
type Loan = Awaited<ReturnType<typeof connectChrome>> & {
  owner: string;
  created: boolean;
  profile: ProfileChoice["profile"];
  control: SessionControl;
  human: HumanControl;
  input: { check?: () => void };
  lifetime: AbortController;
  downloads: Download[];
  dialog?: Dialog;
  chooser?: FileChooser;
  idle: ReturnType<typeof setTimeout>;
  /** A code may still show in the person's page: nothing lets go of it before then. */
  heldUntil?: number;
};

const ownerOf = ({ scope }: Request) =>
  JSON.stringify([
    scope.environmentId,
    scope.providerInstanceId,
    scope.providerSessionId,
    scope.threadId,
  ]);

function status(tabId: string, loan: Loan, forSignIn = false): Status {
  const { page, profile, dialog, chooser, downloads } = loan;
  const withheld = loan.human.paused && !forSignIn;
  const url = withheld ? null : page.url();
  const owner = loan.human.paused ? "human" : "agent";
  return {
    available: true,
    visible: false,
    notVisibleReason: "Open in installed Chrome.",
    tabId,
    url,
    title: null,
    loading: false,
    accountsNote: loan.human.paused
      ? loan.human.guidance + " Closing now only releases the tab."
      : loan.created && !loan.human.usedByPerson
        ? "This task created the tab. scient_preview_close closes it."
        : "scient_preview_close releases this tab and keeps it open.",
    profiles: [profile],
    tabs: [{ tabId, url, profileId: profile.id, owner, ownedByCaller: true }],
    control: {
      owner,
      ownedByCaller: !loan.human.paused,
      generation: loan.control.generation,
      ...(loan.human.paused && !dialog && !chooser
        ? { intervention: loan.human.ready ? "ready" : "waiting" }
        : {}),
    },
    dialog: dialog
      ? {
          type: dialog.type(),
          message: withheld ? "" : dialog.message(),
          defaultValue: withheld ? "" : dialog.defaultValue(),
        }
      : null,
    fileChooser: chooser ? { multiple: chooser.isMultiple(), accept: "" } : null,
    downloads: withheld ? [] : [...downloads],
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

function remaining(deadline: number) {
  const left = Math.floor(deadline - performance.now());
  if (left < 1)
    throw new DOMException("This browser request expired before it could start.", "TimeoutError");
  return left;
}

function requireNoDialog(loan: Loan) {
  if (loan.dialog) throw new Error("Answer the pending Chrome dialog with preview_dialog first.");
}

const accountDetection = (request: Request) =>
  request.guardedSignIn === true &&
  request.operation === "evaluate" &&
  isAccountsDetection(request.input);

/** Longer than the gap between two tries at clearing a code (`keepPrivateUntil`), and their time. */
const HELD_MS = 120_000;
/** A try at showing that a code Scient typed is nowhere in the tab. */
const clearingCode = ({ guardedSignIn, operation, input }: Request) =>
  guardedSignIn === true &&
  operation === "accountType" &&
  (input as { absent?: boolean } | undefined)?.absent === true;

/** Capture the current generation before queueing. Even if a fresh observation later
 * returns control, it must never authorize a stale submission already in flight. */
function writeGuard(loan: Loan, request: Request, stop: AbortSignal) {
  const { operation, guardedSignIn } = request;
  const input = request.input as { text?: string; expected?: string } | undefined;
  if (
    operation === "snapshot" ||
    operation === "waitFor" ||
    operation === "accountWaitForLoad" ||
    accountDetection(request) ||
    (guardedSignIn &&
      (operation === "accountHistory" ||
        (operation === "accountType" && input?.text === "" && typeof input.expected === "string")))
  )
    return undefined;
  const guard = loan.human.assertWritable(guardedSignIn);
  return () => {
    stop.throwIfAborted();
    loan.lifetime.signal.throwIfAborted();
    guard();
  };
}

async function act(loan: Loan, request: Request, deadline: number, check?: () => void) {
  const { page, cdp } = loan;
  const input = request.input;
  check?.();
  if (request.operation !== "dialog") requireNoDialog(loan);
  const account = request.guardedSignIn === true;
  if (request.operation === "accountWaitForLoad")
    return waitForAccountPage(page, input, remaining(deadline));
  // No access to the Chrome profile's cookies. Only the guarded engine may enter
  // credentials or inspect a private history entry on this particular loan.
  if (account && request.operation === "accountHistory") return accountHistory(page, cdp, input);
  if (account && request.operation === "evaluate") {
    const detection = accountsWorldEvaluation(cdp, input, remaining(deadline));
    if (detection) return detection;
  }
  if (
    (input as { world?: string } | undefined)?.world === "accounts" &&
    (!account || (request.operation !== "click" && request.operation !== "press"))
  )
    throw new Error("Use Accounts to sign in on this Chrome tab.");
  if (
    (["click", "hover", "drag", "type", "select", "press", "scroll"].includes(request.operation) ||
      (request.operation === "snapshot" &&
        (input as { pixelsRequired?: boolean }).pixelsRequired !== false)) &&
    (await page.evaluate("document.hidden"))
  )
    throw new Error(
      "Use preview_open with this tabId to show the tab in Chrome. For a text snapshot, omit includeImage and save.",
    );
  const timeout = remaining(deadline);
  check?.();
  switch (request.operation) {
    case "accountType":
      if (!account) throw new Error("Use Accounts to sign in on this Chrome tab.");
      return typeAccountValue(
        page,
        cdp,
        input,
        false,
        () =>
          loan.dialog
            ? { message: loan.dialog.message(), defaultValue: loan.dialog.defaultValue() }
            : null,
        check,
      );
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
    case "open":
    case "navigate": {
      const { target, url, readiness } = input as Preview.PreviewAutomationNavigateInput;
      const address = url ?? (target?.kind === "url" ? target.url : undefined);
      if (!address || !/^https?:\/\//i.test(address))
        throw new Error("Use an absolute HTTP or HTTPS URL for Chrome.");
      if (request.operation === "open") {
        // Only a guarded sign-in can follow an alternate login URL on its existing loan.
        if (!account || !/^https:\/\//i.test(address))
          throw new Error("Use an HTTPS sign-in page.");
        if ((input as Preview.PreviewAutomationOpenInput).open !== false)
          await cdp.send("Page.bringToFront");
        check?.();
      }
      await page.goto(address, {
        timeout: remaining(deadline),
        waitUntil:
          readiness === "none"
            ? "commit"
            : readiness === "domContentLoaded"
              ? "domcontentloaded"
              : "load",
      });
      return status(request.tabId!, loan, account);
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
      return Page.evaluate(cdp, input as Preview.PreviewAutomationEvaluateInput, timeout, check);
    case "click": {
      const dispatched = account && accountsWorldDispatch(page, cdp, input, undefined, check);
      if (dispatched) return dispatched;
      await Page.click(
        page,
        {
          ...(input as Preview.PreviewAutomationClickInput),
          timeoutMs: timeout,
        },
        undefined,
        check,
      );
      break;
    }
    case "type":
      await Page.type(
        page,
        {
          ...(input as Preview.PreviewAutomationTypeInput),
          timeoutMs: timeout,
        },
        check,
      );
      break;
    case "select":
      return Page.select(
        page,
        {
          ...(input as Preview.PreviewAutomationSelectInput),
          timeoutMs: timeout,
        },
        check,
      );
    case "hover":
      await Page.hover(
        page,
        {
          ...(input as Preview.PreviewAutomationHoverInput),
          timeoutMs: timeout,
        },
        undefined,
        check,
      );
      break;
    case "drag":
      await Page.drag(
        page,
        {
          ...(input as Preview.PreviewAutomationDragInput),
          timeoutMs: timeout,
        },
        undefined,
        check,
      );
      break;
    case "press": {
      const dispatched = account && accountsWorldDispatch(page, cdp, input, undefined, check);
      if (dispatched) return dispatched;
      await Page.press(page, input as Preview.PreviewAutomationPressInput);
      break;
    }
    case "scroll":
      await Page.scroll(page, input as Preview.PreviewAutomationScrollInput, timeout);
      break;
    case "waitFor":
      await Page.waitFor(page, {
        ...(input as Preview.PreviewAutomationWaitForInput),
        timeoutMs: timeout,
      });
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
          // Playwright infers the MIME type from the filename when this string is empty.
          return { name: NodePath.basename(path), buffer, mimeType: "" };
        }),
      );
      const locator = Page.targetLocator(page, upload);
      const options = { timeout: remaining(deadline) };
      check?.();
      if (locator) await locator.setInputFiles(files, options);
      else if (loan.chooser) {
        await loan.chooser.setFiles(files, options);
        delete loan.chooser;
      } else throw new Error("Pass the file input locator or open a file picker.");
      break;
    }
    default:
      throw new Error("This operation is unavailable on shared Chrome tabs.");
  }
  return {};
}

async function runWithPicker(loan: Loan, request: Request, deadline: number, check?: () => void) {
  if (!["click", "press", "type"].includes(request.operation))
    return act(loan, request, deadline, check);
  // Chrome announces the picker before Playwright has resolved its file input.
  // Wait for that lookup only when a picker actually opened.
  let opening = false;
  const opened = () => {
    opening = true;
  };
  const ready = Promise.withResolvers<void>();
  const capture = (chooser: FileChooser) => {
    loan.chooser = chooser;
    ready.resolve();
  };
  loan.cdp.on("Page.fileChooserOpened", opened);
  loan.page.on("filechooser", capture);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await act(loan, request, deadline, check);
    if (opening) {
      timer = setTimeout(ready.resolve, Math.max(0, deadline - performance.now()));
      await ready.promise;
    }
    return result;
  } finally {
    clearTimeout(timer);
    loan.page.off("filechooser", capture);
    loan.cdp.off("Page.fileChooserOpened", opened);
  }
}

export class ChromeTabs {
  private readonly choices = new Map<string, Selection>();
  private readonly profiles = new Map<string, Listing>();
  private readonly loans = new Map<string, Loan>();
  private readonly list: (signal: AbortSignal) => ReturnType<typeof sharedChrome>;
  private readonly connect: typeof connectChrome;
  constructor(
    list: (signal: AbortSignal) => ReturnType<typeof sharedChrome>,
    connect = connectChrome,
  ) {
    this.list = list;
    this.connect = connect;
  }

  private async inventory(owner: string, signal: AbortSignal): Promise<Status> {
    const entries = await this.list(signal);
    signal.throwIfAborted();
    const profiles: ProfileChoice["profile"][] = [];
    const tabs: NonNullable<Status["tabs"]>[number][] = [];
    for (const [key, value] of this.choices)
      if (value.owner === owner || value.expires <= performance.now()) this.choices.delete(key);
    for (const [key, value] of this.profiles)
      if (value.owner === owner || value.expires <= performance.now()) this.profiles.delete(key);
    let ambiguous = false;
    let supportsCreate = false;
    let needsUpdate = false;
    const active = new Set<string>();
    for (const [id, loan] of this.loans) {
      // A second session must not see a private borrowed tab as an ordinary new choice.
      active.add(loan.profile.id + ":" + loan.targetId);
      if (loan.owner !== owner) continue;
      tabs.push({
        tabId: id,
        profileId: loan.profile.id,
        url: loan.human.paused ? null : loan.page.url(),
        owner: loan.human.paused ? "human" : "agent",
        ownedByCaller: true,
      });
      if (!profiles.some((p) => p.id === loan.profile.id)) profiles.push(loan.profile);
    }
    for (const {
      port,
      profile: { id, name, grant, tabs: pages, canCreate },
    } of entries) {
      if (entries.filter((entry) => entry.profile.id === id).length !== 1) {
        ambiguous = true;
        continue;
      }
      const profile = { id, name };
      if (!profiles.some((p) => p.id === id)) profiles.push(profile);
      if (isChromeProfileId(id)) {
        supportsCreate ||= canCreate === true;
        needsUpdate ||= canCreate !== true;
        this.profiles.set(owner + ":" + id, {
          owner,
          port,
          profile,
          grant,
          canCreate: canCreate === true,
          listingId: NodeCrypto.randomUUID(),
          expires: performance.now() + 600000,
        });
      }
      for (const tab of pages) {
        if (active.has(id + ":" + tab.targetId)) continue;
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
    const notes: string[] = [];
    if (ambiguous)
      notes.push(
        "Multiple relays reported the same profile. Quit the extra Scient Agent relay and list tabs again.",
      );
    if (supportsCreate)
      notes.push(
        "For a fresh tab use preview_open(url, profileId) with the exact profile id, even with no tabs. scient_preview_close closes tabs you create.",
      );
    if (needsUpdate)
      notes.push("Update Scient Agent and the Chrome extension to create tabs in older profiles.");
    if (profiles.length)
      notes.push(
        "Respect the user's browser and profile choice. Preserve unsaved work. Use owned tabIds directly. Borrow an existing tab with preview_open(tabId) within two minutes. scient_preview_close leaves borrowed tabs open. Pass the returned tabId to every action.",
      );
    if (!notes.length)
      notes.push(
        "No shared Chrome profiles found. Check the local Scient Agent relay and Share this Chrome profile in extension options.",
      );
    return {
      available: profiles.length > 0,
      visible: false,
      tabId: null,
      url: null,
      title: null,
      loading: false,
      profiles,
      tabs,
      accountsNote: notes.join(" "),
    };
  }

  private async current(selection: ProfileChoice, signal: AbortSignal) {
    const matches = (await this.list(signal)).filter(
      (row) => row.profile.id === selection.profile.id,
    );
    signal.throwIfAborted();
    const [match] = matches;
    if (
      matches.length !== 1 ||
      !match ||
      match.port !== selection.port ||
      !selection.grant ||
      match.profile.grant !== selection.grant
    )
      throw new Error("Chrome sharing changed. List shared tabs again.");
    return match.profile;
  }

  private async attach(
    selection: ProfileChoice,
    target: ChromeTarget,
    foreground: boolean,
    stop: AbortSignal,
    lifetime = new AbortController(),
  ) {
    const { owner, port, profile } = selection;
    stop.throwIfAborted();
    lifetime.signal.throwIfAborted();
    const cancel = () => lifetime.abort();
    try {
      const started = Date.now();
      const downloads: Download[] = [];
      let observed: Loan["page"] | undefined;
      const control = new SessionControl(owner, () => {
        if (observed) Page.invalidateRefs(observed);
      });
      const human = new HumanControl(control);
      const input: Loan["input"] = {};
      const lease = await this.connect(
        port,
        profile.id,
        target,
        selection.grant,
        foreground,
        lifetime,
        (item) => {
          void recordDownload(item, started, downloads);
        },
        stop,
        (page, cdp, activity) => {
          observed = page;
          return activity.watch(page, cdp, human, lifetime.signal, {
            assertWritable: () => (input.check ? input.check() : human.assertWritable()),
          });
        },
      );
      lifetime.signal.throwIfAborted();
      // The connect listener has handed off control, but the caller has no handle yet.
      if (stop.aborted && "url" in target) void lease.release(!human.paused).catch(() => {});
      stop.throwIfAborted();
      const id = "chrome:tab:" + NodeCrypto.randomBytes(24).toString("base64url");
      const loan: Loan = {
        ...lease,
        created: "url" in target,
        profile,
        owner,
        downloads,
        control,
        human,
        input,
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
      loan.cdp.on("Page.javascriptDialogClosed", () => {
        delete loan.dialog;
      });
      loan.page.on("framenavigated", (frame) => {
        if (frame === loan.page.mainFrame()) {
          Page.invalidateRefs(loan.page);
          delete loan.dialog;
          delete loan.chooser;
        }
      });
      this.loans.set(id, loan);
      // Discard selections issued before this page was loaned, including in other sessions.
      for (const [key, choice] of this.choices)
        if (choice.profile.id === profile.id && choice.tab.targetId === loan.targetId)
          this.choices.delete(key);
      const opened = status(id, loan);
      return {
        ...opened,
        title: human.paused ? null : lease.title,
        accountsNote:
          "Use this tabId for every Chrome action. Idle access ends after ten minutes. " +
          opened.accountsNote,
      };
    } catch (error) {
      cancel();
      throw error;
    }
  }

  async invoke(request: Request, signal: AbortSignal) {
    try {
      return await this.perform(request, signal);
    } catch (error) {
      // Each try that fails to show a code gone holds the tab past the next one.
      const loan = this.loans.get(request.tabId ?? "");
      if (loan && clearingCode(request)) {
        loan.heldUntil = performance.now() + HELD_MS;
        loan.idle.refresh();
      }
      throw error;
    }
  }

  private async perform(request: Request, signal: AbortSignal) {
    const { operation, tabId } = request;
    const owner = ownerOf(request);
    const timeout = request.timeoutMs ?? 15000;
    const deadline = performance.now() + timeout;
    const stop = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    stop.throwIfAborted();
    if (!tabId) {
      const input = request.input as Preview.PreviewAutomationOpenInput & {
        chromeListing?: string;
      };
      const id = input?.profileId;
      if (operation === "status" && id === undefined)
        return statusOffPrivateHistory(
          [...this.loans].flatMap(([tabId, loan]) =>
            loan.owner === owner ? [{ tabId, page: loan.page, cdp: loan.cdp }] : [],
          ),
          () => this.inventory(owner, stop),
        );
      if (!isChromeProfileId(id) || (operation !== "status" && operation !== "open"))
        throw new Error("Choose a shared Chrome tab first.");
      const key = owner + ":" + id;
      const listing = this.profiles.get(key);
      if (
        !listing ||
        listing.expires <= performance.now() ||
        (operation === "open" && input.chromeListing !== listing.listingId)
      )
        throw new Error("List shared profiles with preview_status(browser=chrome) again.");
      if (!listing.canCreate)
        throw new Error(
          "Update Scient Agent and the Chrome extension to create tabs in this profile.",
        );
      // The internal preflight binds the Accounts decision to the original listing, even across Ask.
      if (operation === "status")
        return {
          available: true,
          visible: false,
          tabId: null,
          url: null,
          title: null,
          loading: false,
          profiles: [listing.profile],
          chromeListing: listing.listingId,
        };
      if (!input.url) throw new Error("Pass a URL for a new Chrome tab.");
      const url = normalizePreviewUrl(input.url);
      const current = await this.current(listing, stop);
      if (this.profiles.get(key) !== listing || current.canCreate !== true)
        throw new Error("Chrome sharing changed. List shared tabs again.");
      return this.attach(listing, { url }, input.open !== false, stop, request.chromeLifetime);
    }
    const selection = this.choices.get(tabId);
    if (selection && selection.owner === owner && selection.expires > performance.now()) {
      const { tab, profile } = selection;
      if (operation === "close") {
        this.choices.delete(tabId);
        return {};
      }
      if (operation !== "status" && operation !== "open")
        throw new Error("Borrow this tab with preview_open first.");
      const input = request.input as Preview.PreviewAutomationOpenInput;
      if (
        operation === "open" &&
        (input.url ||
          input.reuseExistingTab === false ||
          (input.profileId !== undefined && input.profileId !== profile.id))
      )
        throw new Error("Borrow a Chrome tab by tabId alone.");
      try {
        const current = await this.current(selection, stop);
        if (
          this.choices.get(tabId) !== selection ||
          current.tabs.find((row) => row.targetId === tab.targetId)?.url !== tab.url
        )
          throw new Error("Chrome sharing or this page changed. List shared tabs again.");
      } catch (error) {
        this.choices.delete(tabId);
        throw error;
      }
      if (operation === "status") {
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
      this.choices.delete(tabId);
      return this.attach(
        selection,
        { targetId: tab.targetId },
        input.open !== false,
        stop,
        request.chromeLifetime,
      );
    }
    const loan = this.loans.get(tabId);
    // A sign-in keeping a closed tab private learns that it is gone.
    if (!loan && operation === "status" && request.guardedSignIn)
      return {
        available: false,
        visible: false,
        tabId: null,
        url: null,
        title: null,
        loading: false,
      } satisfies Status;
    if (!loan || loan.owner !== owner)
      throw new Error("Chrome tab unavailable. List shared tabs again.");
    const report = () => Promise.resolve(status(tabId, loan, request.guardedSignIn));
    const safeStatus = async () => {
      if (request.guardedSignIn) return report();
      const visible = await statusOffPrivateHistory(
        [{ tabId, page: loan.page, cdp: loan.cdp }],
        report,
      );
      if (loan.human.paused) return status(tabId, loan);
      return visible;
    };
    if (operation === "status") {
      if ((request.input as { waitForQuiet?: boolean })?.waitForQuiet) {
        await loan.human.waitForQuiet(
          () => !stop.aborted && !loan.dialog && !loan.chooser && !loan.human.ready,
          deadline - 1000,
        );
        stop.throwIfAborted();
        // This internal preflight needs the current origin for the Accounts
        // decision. Keep public status masked until the snapshot succeeds.
        if (loan.human.ready)
          return statusOffPrivateHistory([{ tabId, page: loan.page, cdp: loan.cdp }], async () =>
            status(tabId, loan, loan.human.ready),
          );
      }
      return safeStatus();
    }
    if (operation === "close") {
      const closes = loan.created && !loan.human.usedByPerson;
      if (!closes && (loan.heldUntil ?? 0) > performance.now())
        throw new Error("The person is clearing a code from this Chrome tab.");
      this.loans.delete(tabId);
      void loan.control.close();
      const cancel = () => loan.lifetime.abort();
      stop.addEventListener("abort", cancel, { once: true });
      try {
        await loan.release(closes);
      } finally {
        stop.removeEventListener("abort", cancel);
        cancel();
      }
      return {};
    }
    // A prompt can block the input queue. The owner must still be able to
    // show the tab, read the prompt and answer it without waiting for input.
    const safe = <T>(run: () => Promise<T>) =>
      request.guardedSignIn && operation !== "snapshot" ? run() : outsidePrivateHistory(loan, run);
    if (operation === "open") {
      const input = request.input as Preview.PreviewAutomationOpenInput;
      if (
        (input.url && !request.guardedSignIn) ||
        (input.profileId !== undefined && input.profileId !== loan.profile.id)
      )
        throw new Error("Show an existing Chrome tab with tabId alone.");
      if (!input.url) {
        if (input.open === false) return safeStatus();
        // The sign-in engine can still show a private challenge to the person.
        const show = request.guardedSignIn ? undefined : writeGuard(loan, request, stop);
        return safe(async () => {
          show?.();
          await loan.cdp.send("Page.bringToFront");
          return status(tabId, loan, request.guardedSignIn);
        });
      }
    }
    const check = writeGuard(loan, request, stop);
    if (operation === "dialog") return safe(() => act(loan, request, deadline, check));
    requireNoDialog(loan);
    loan.idle.refresh();

    // Only an action which has started can wedge the browser. A queued timeout
    // must never disconnect a different operation or dispatch the expired input.
    let queued = true;
    let expire: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      expire = setTimeout(() => {
        if (queued) reject(new DOMException("Chrome action expired in the queue.", "TimeoutError"));
      }, timeout);
    });
    // Return the prompt to a sequential caller while the original action still
    // owns the queue. Later page input must wait for it to finish.
    const paused = Promise.withResolvers<Status>();
    const work = loan.control.agent(
      owner,
      async () => {
        queued = false;
        clearTimeout(expire);
        signal.throwIfAborted();
        check?.();
        const cancel = () => loan.lifetime.abort();
        let wedged = setTimeout(cancel, remaining(deadline) + 5000);
        const resume = () => {
          wedged = setTimeout(cancel, Math.max(0, deadline - performance.now()) + 5000);
        };
        signal.addEventListener("abort", cancel, { once: true });
        const onDialog = () => {
          clearTimeout(wedged);
          loan.cdp.once("Page.javascriptDialogClosed", resume);
          signal.removeEventListener("abort", cancel);
          paused.resolve(safeStatus());
        };
        if (Object.hasOwn(PreviewAutomationActInputs, operation)) loan.page.on("dialog", onDialog);
        try {
          const input = check && keepInterruption(check);
          if (input) loan.input.check = input.check;
          const act = () => runWithPicker(loan, request, deadline, check);
          const run = () => safe(input ? () => input.run(act) : act);
          if (operation === "snapshot" && !request.guardedSignIn)
            return await ((request.input as { resumeAfterGesture?: boolean })?.resumeAfterGesture
              ? loan.human.resume(run)
              : loan.human.observe(run));
          if (accountDetection(request)) return await loan.human.observe(run, true);
          return await run();
        } finally {
          delete loan.input.check;
          loan.page.off("dialog", onDialog);
          loan.cdp.off("Page.javascriptDialogClosed", resume);
          clearTimeout(wedged);
          signal.removeEventListener("abort", cancel);
        }
      },
      deadline,
    );
    try {
      return await Promise.race([work, expired, paused.promise]);
    } finally {
      clearTimeout(expire);
    }
  }
}
