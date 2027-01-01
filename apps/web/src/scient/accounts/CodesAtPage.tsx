import { useEffect, useEffectEvent, useState } from "react";
import { ACCOUNTS_PROTOCOL_15, type AccountHandoff } from "@t3tools/contracts/scient/accounts";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { DesktopAccountsBridge } from "@t3tools/contracts/scient/desktopAccountsBridge";
import { accountsState } from "./accountsState";
import { useCodesAtPage } from "./codesBesideBox";
import { useCodeChoices } from "./HandoffCodes";
import { useAccountCommand, useAccounts } from "./useAccounts";

type Bridge = Required<Pick<DesktopAccountsBridge, "offerCodes" | "onCodeOffer">>;

/**
 * The codes Scient found for the sign-in waiting in this tab, in the page's own code box. The
 * page is a native layer over the app, so the desktop draws them and follows the box; this says
 * what they are and takes the press.
 */
export function CodesAtPage({
  threadRef,
  tabId,
  runtimeTabId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string;
  readonly runtimeTabId: string;
}) {
  const accounts = window.desktopBridge?.accounts;
  const { data } = useAccounts(threadRef.environmentId);
  const handoff = data?.handoffs?.find(
    (entry) =>
      entry.kind === "code" && entry.tabId === tabId && entry.threadId === threadRef.threadId,
  );
  const { offerCodes, onCodeOffer } = accounts ?? {};
  return handoff && offerCodes && onCodeOffer ? (
    <OfferedCodes
      key={handoff.handoffId}
      bridge={{ offerCodes, onCodeOffer }}
      threadRef={threadRef}
      runtimeTabId={runtimeTabId}
      handoff={handoff}
    />
  ) : null;
}

function OfferedCodes({
  bridge,
  threadRef: { environmentId },
  runtimeTabId,
  handoff,
}: {
  readonly bridge: Bridge;
  readonly threadRef: ScopedThreadRef;
  readonly runtimeTabId: string;
  readonly handoff: AccountHandoff;
}) {
  const { data, canWrite } = useAccounts(environmentId);
  const insert = useAccountCommand(accountsState.insertHandoffCode, environmentId);
  const show = useAccountCommand(accountsState.showHandoffCodes, environmentId);
  const choices = useCodeChoices(environmentId, handoff);
  const { handoffId } = handoff;
  const [inView, setInView] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const showsDigits = canWrite && (data?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_15;
  const found = showsDigits ? (handoff.codes ?? []).map(({ codeId }) => codeId).join("\n") : "";
  const [digits, setDigits] = useState<{ found: string; codes: ReadonlyMap<string, string> }>({
    found: "",
    codes: new Map(),
  });
  const readDigits = useEffectEvent(() => show({ handoffId }, { quiet: true }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The digits stay out of the shared snapshot; only this window, drawing them at the page, asks for them.
  useEffect(() => {
    if (!found) return;
    let left = false;
    void readDigits().then((result) => {
      if (left) return;
      const codes = result.ok ? result.value.codes : [];
      setDigits({ found, codes: new Map(codes.map(({ codeId, code }) => [codeId, code])) });
    });
    return () => {
      left = true;
    };
  }, [found]);
  const buttons =
    // Drawn once, with its digits, rather than first without them.
    canWrite && (!found || digits.found === found)
      ? choices.map(({ id, from, source, note }) => ({
          id,
          label: from,
          short: source,
          ...(digits.codes.has(id) ? { code: digits.codes.get(id) } : {}),
          ...(note === undefined ? {} : { note }),
        }))
      : [];
  const send = useEffectEvent(() =>
    bridge.offerCodes(runtimeTabId, {
      buttons,
      dir: document.documentElement.dir === "rtl" ? "rtl" : "ltr",
      attempt,
    }),
  );
  const key = JSON.stringify([buttons, attempt]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The desktop draws the codes over the native page; it needs each change of them.
  useEffect(() => {
    void send().catch(() => undefined);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The key stands for what is offered.
  }, [runtimeTabId, key]);
  const pressed = useEffectEvent(async (codeId: string) => {
    await insert({ handoffId, codeId });
    setAttempt((count) => count + 1);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Presses and the box's visibility come from the desktop, outside React; leaving takes the buttons down.
  useEffect(() => {
    const off = bridge.onCodeOffer((event) => {
      if (event.tabId !== runtimeTabId) return;
      if ("pressed" in event) void pressed(event.pressed);
      else setInView(event.shown);
    });
    return () => {
      off();
      void bridge.offerCodes(runtimeTabId, null).catch(() => undefined);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The bridge is the window's own for its lifetime.
  }, [runtimeTabId]);
  const atPage = inView && canWrite;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The toolbar and card elsewhere in the app leave these codes out while they show here.
  useEffect(() => {
    const { set } = useCodesAtPage.getState();
    set(handoffId, atPage);
    return () => set(handoffId, false);
  }, [handoffId, atPage]);
  return null;
}
