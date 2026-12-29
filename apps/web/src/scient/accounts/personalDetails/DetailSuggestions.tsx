import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useGT } from "gt-react";
import { LockKeyholeIcon, XIcon } from "lucide-react";
import * as Redacted from "effect/Redacted";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useQuietThreadShell } from "~/state/entities";
import {
  privateDetail,
  type DetailPlace,
  type DetailSummary,
} from "@t3tools/contracts/scient/accounts";
import type { DetailFocus } from "@t3tools/contracts/scient/desktopAccountsBridge";
import { rankDetails } from "@t3tools/shared/scientDetailSuggestions";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { toastManager } from "~/components/ui/toast";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { accountsState } from "../accountsState";
import { readSnapshotQuietly, runQuietly } from "../quietCommands";
import {
  beginAccountBrowserObservation,
  type AccountBrowserEvents,
} from "../../analytics/accountBrowserAnalytics";

type Stats = AccountBrowserEvents["accounts.autofill"];
type Props = { runtime: string; tabId: string; threadRef: ScopedThreadRef; recording: boolean };
type Option = ReturnType<typeof rankDetails<DetailSummary>>[number];
type Offer = {
  message: DetailFocus;
  revision: string;
  place: DetailPlace;
  choices: Option[];
  left: number;
  top: number;
  above: number;
  record: (stage: Stats["stage"], more?: Partial<Stats>) => void;
};
const speed = (start: number) =>
  performance.now() - start < 100 ? "fast" : performance.now() - start < 500 ? "normal" : "slow";

export function DetailSuggestions(props: Props) {
  const primary = usePrimaryEnvironmentId();
  if (primary !== props.threadRef.environmentId || !window.desktopBridge?.accounts?.onDetailFocus)
    return null;
  return <LocalSuggestions key={props.recording ? "recording" : "active"} {...props} />;
}

function LocalSuggestions({ runtime, tabId, threadRef, recording }: Props) {
  const { environmentId } = threadRef;
  const projectId = useQuietThreadShell(threadRef)?.projectId;
  const gt = useGT();
  const current = useRef<string>("");
  const [offer, setOffer] = useState<Offer>();
  const [confirm, setConfirm] = useState<{ item: DetailSummary; preview: string }>();
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const edited = useRef(new Map<string, Offer["record"]>());
  const close = () => {
    current.current = "";
    setOffer(undefined);
    setConfirm(undefined);
    setRemember(false);
    setBusy(false);
  };
  const dismiss = useEffectEvent((expired = false) => {
    if (offer && !busy)
      offer.record(confirm ? "cancelled" : "dismissed", expired ? { outcome: "expired" } : {});
    close();
  });
  const focus = useEffectEvent(async (message: DetailFocus) => {
    if (message.tabId !== runtime) return;
    const { event, token, field, origin, profileId } = message;
    if (event === "edited") {
      edited.current.get(token)?.("edited");
      edited.current.delete(token);
      return;
    }
    if (event === "dismiss") {
      if (token === current.current) dismiss();
      return;
    }
    if (!field || event !== "focus" || document.hidden) return;
    dismiss();
    // Even a count of protected suggestions could disclose that a private item exists.
    const observation = privateDetail(field.kind)
      ? undefined
      : beginAccountBrowserObservation(environmentId);
    const record: Offer["record"] = (stage, more) =>
      observation?.record("accounts.autofill", {
        kind: field.kind,
        required: field.required,
        stage,
        ...more,
      });
    if (recording) {
      record("failed", { outcome: "recording" });
      return;
    }
    current.current = token;
    const started = performance.now();
    if (field.kind !== "text") record("detected");

    const place = {
      kind: field.kind,
      label: field.label,
      origin,
      profileId,
      task: field.task ?? "",
      ...(projectId ? { projectId } : {}),
    };
    try {
      const result = await runQuietly(appAtomRegistry, accountsState.details, environmentId, {
        action: "suggest",
        place,
      });
      if (current.current !== token) return;
      if (result._tag !== "Success") {
        record("failed", { outcome: "vault" });
        return;
      }
      const { items, preferred, revision } = result.value;
      if (field.kind === "text" && !items.length) return;
      if (field.kind === "text") record("detected");
      if (!items.some((item) => item.kind === field.kind)) {
        record("no_match");
        return;
      }
      const snapshot = items.some((item) => item.kind === field.kind && item.accounts.length)
        ? await readSnapshotQuietly(appAtomRegistry, environmentId)
        : null;
      if (current.current !== token) return;
      const choices = rankDetails(items, field, {
        origin,
        profileId,
        preferred: field.ambiguous ? undefined : preferred,
        accounts: snapshot?._tag === "Success" ? snapshot.value.accounts : [],
      });
      const first = choices[0];
      if (!first) {
        record("no_match");
        return;
      }
      const rect = document
        .querySelector<HTMLElement>(`[data-preview-tab="${CSS.escape(runtime)}"]`)
        ?.getBoundingClientRect();
      if (
        !rect ||
        !rect.width ||
        !rect.height ||
        !field.width ||
        !field.height ||
        document.hidden
      ) {
        record("failed", { outcome: "hidden" });
        return;
      }
      const bottom = rect.top + (field.bottom * rect.height) / field.height;
      const left = rect.left + (field.x * rect.width) / field.width;
      const basis = first.conflict
        ? "conflict"
        : choices[1]?.score === first.score
          ? "ambiguous"
          : first.reason;
      const count = choices.length === 1 ? "one" : choices.length === 2 ? "two" : "many";
      const track: Offer["record"] = (stage, more) =>
        record(stage, { choices: count, basis, ...more });
      track("offered", { speed: speed(started) });
      setOffer({
        message,
        revision,
        place,
        choices,
        left,
        top: bottom,
        above: rect.top + (field.y * rect.height) / field.height,
        record: track,
      });
    } catch {
      record("failed", { outcome: "vault" });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listen only for this visible, locally owned browser surface.
  useEffect(() => {
    const off = window.desktopBridge?.accounts?.onDetailFocus?.((message) => void focus(message));
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    const outside = (e: Event) => {
      if (e.target instanceof Element && !e.target.closest("[data-detail-offer]")) dismiss();
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("pointerdown", outside, true);
    const resized = () => dismiss();
    window.addEventListener("resize", resized);
    return () => {
      dismiss();
      off?.();
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", resized);
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Match the field lease in the guest preload.
  useEffect(() => {
    if (!offer) return;
    const timer = setTimeout(() => {
      dismiss(true);
    }, 60000);
    return () => clearTimeout(timer);
  }, [offer]);
  if (!offer || recording) return null;
  const { message, revision, place, choices, record } = offer;
  const { token, origin, profileId } = message;
  const sensitive = privateDetail(place.kind);
  const signature = place.kind === "signature";
  const canRemember = !sensitive && !message.field?.ambiguous;
  const choose = async (item: DetailSummary) => {
    if (busy || current.current !== token || document.hidden) return;
    if (place.projectId !== projectId) return close();
    const position = item === choices[0]?.item ? "first" : "other";
    const selected = choices.find((option) => option.item === item);
    const chosenBasis = selected?.conflict ? "conflict" : (selected?.reason ?? "type");
    const started = performance.now();
    const fail = (outcome: string) => {
      record("failed", { outcome, position, chosenBasis });
      toastManager.add({
        type: "error",
        title:
          outcome === "invalid"
            ? gt`This value doesn't fit the field.`
            : outcome === "changed"
              ? gt`Check the field. The page changed after filling.`
              : gt`Could not fill this field. Select it again.`,
      });
      if (current.current === token) close();
    };
    setBusy(true);
    const preview = sensitive && !confirm;
    const release = async () => {
      const outcome = await runQuietly(appAtomRegistry, accountsState.details, environmentId, {
        action: "release",
        tabId,
        token,
      });
      if (outcome._tag !== "Success") record("failed", { outcome: "release" });
    };
    record(confirm ? "confirmed" : "selected", { position, chosenBasis });
    try {
      const insert = window.desktopBridge?.accounts?.insertDetail;
      if (!insert) return fail("bridge");
      const result = await runQuietly(appAtomRegistry, accountsState.details, environmentId, {
        action: "insert",
        id: item.id,
        revision,
        tabId,
        token,
        target: { runtime, origin, profileId, kind: item.kind, review: preview },
        ...(projectId ? { projectId } : {}),
      });
      if (current.current !== token || document.hidden) {
        if (current.current === token) close();
        if (!preview && result._tag === "Success") await release();
        record("failed", { outcome: "stale" });
        return;
      }
      if (result._tag !== "Success" || !result.value.delivery) return fail("vault");
      const status = await insert({
        tabId: runtime,
        origin,
        profileId,
        token,
        delivery: Redacted.value(result.value.delivery),
        review: preview,
      });
      if (typeof status === "object") {
        if (current.current !== token) return;
        if (!preview || document.hidden) {
          record("failed", { outcome: "stale" });
          close();
          return;
        }
        setConfirm({ item, preview: status.preview });
        setBusy(false);
        return;
      }
      if (status !== "filled") {
        if (!preview && (status === "stale" || status === "invalid")) await release();
        fail(status);
        return;
      }
      record("filled", { position, chosenBasis, speed: speed(started) });
      if (edited.current.size >= 32) edited.current.clear();
      edited.current.set(token, record);
      if (current.current === token) close();
      if (remember && canRemember) {
        const saved = await runQuietly(appAtomRegistry, accountsState.details, environmentId, {
          action: "remember",
          id: item.id,
          revision,
          place,
        });
        if (saved._tag === "Success") record("remembered");
        else {
          record("failed", { outcome: "preference" });
          toastManager.add({
            type: "error",
            title: gt`Filled once. Could not save this preference.`,
          });
        }
      }
    } catch {
      fail("bridge");
    }
  };
  const height = confirm ? (signature ? 320 : 240) : Math.min(325, 135 + choices.length * 76);
  const left = Math.max(8, Math.min(innerWidth - 328, offer.left));
  const top = Math.max(
    8,
    offer.top + height + 13 <= innerHeight ? offer.top + 5 : offer.above - height - 5,
  );
  const reasons: Record<string, string> = {
    remembered: gt`Your choice for this field`,
    purpose: gt`Matches this field`,
    task: gt`Matches this form`,
    account: gt`Linked sign-in`,
    site: gt`Matches this site`,
    profile: gt`Linked profile`,
  };
  return createPortal(
    <section
      data-detail-offer=""
      data-preview-notice=""
      role="group"
      aria-label={gt`Personal details`}
      className="fixed z-[150] w-80 max-w-[calc(100vw-1rem)] overflow-auto rounded-xl border bg-popover p-2 text-sm text-popover-foreground shadow-lg"
      style={{ left, top, maxHeight: Math.min(height, innerHeight - 16) }}
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="min-w-0">
          <div className="flex items-center gap-1 font-medium">
            {sensitive && <LockKeyholeIcon className="size-3.5" />}
            {confirm
              ? signature
                ? gt`Attach signature image?`
                : gt`Fill ID number?`
              : gt`Personal details`}
          </div>
          <div dir="ltr" className="break-all text-xs text-muted-foreground">
            {origin}
          </div>
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Close`}
          onClick={() => {
            record(confirm ? "cancelled" : "dismissed");
            close();
          }}
        >
          <XIcon />
        </Button>
      </div>
      {confirm ? (
        <div className="space-y-2 p-1">
          <p className="break-words font-medium">
            {confirm.item.label} → <bdi>{place.label}</bdi>
          </p>
          {signature ? (
            <img
              alt={gt`Signature preview`}
              src={confirm.preview}
              className="max-h-24 w-full rounded bg-white object-contain"
            />
          ) : (
            <p dir="ltr">{confirm.preview}</p>
          )}
          <p className="text-xs">{gt`This site can read it immediately. You take over this tab until it closes. Review the form before you submit.`}</p>
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                record("cancelled");
                close();
              }}
            >{gt`Cancel`}</Button>
            <Button size="sm" disabled={busy} onClick={() => void choose(confirm.item)}>
              {signature ? gt`Attach once` : gt`Fill once`}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="my-1 max-h-48 divide-y overflow-y-auto">
            {choices.map(({ item, reason, conflict, score }, index) => (
              <Button
                key={item.id}
                size="row"
                variant="ghost"
                disabled={busy}
                onClick={() => void choose(item)}
              >
                <span className="min-w-0 text-start">
                  <span className="block truncate">{item.label}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[
                      conflict && reason !== "remembered"
                        ? gt`Other saved detail`
                        : choices[index - 1]?.score !== score && choices[index + 1]?.score !== score
                          ? reasons[reason]
                          : null,
                      item.cards.join(", "),
                      item.purpose,
                    ]
                      .filter(Boolean)
                      .join(" · ") || (sensitive ? gt`Review before filling` : gt`Use once`)}
                  </span>
                  {!sensitive && (!projectId || !item.projects.includes(projectId)) && (
                    <span className="block whitespace-normal text-xs text-muted-foreground">
                      {gt`You take over this tab until it closes.`}
                    </span>
                  )}
                </span>
              </Button>
            ))}
          </div>
          {canRemember && (
            <label className="flex items-center gap-2 px-1 py-1 text-xs">
              <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
              {gt`Remember for this field and profile`}
            </label>
          )}
          <p className="px-1 text-xs text-muted-foreground">
            {sensitive
              ? gt`Review before sharing with this site.`
              : gt`This site can read the value as soon as you fill it.`}
          </p>
        </>
      )}
    </section>,
    document.body,
  );
}
