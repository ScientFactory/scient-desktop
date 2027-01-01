import { describe, expect, it } from "vite-plus/test";
import type { CodeCandidate } from "./messageCodes.ts";
import { chooseCode, chooseCodeFor } from "./codeChoice.ts";

const requestedAt = Date.UTC(2026, 10, 26, 10);
const code = (key: string, digits: string, fields: Partial<CodeCandidate> = {}): CodeCandidate => ({
  key,
  code: digits,
  source: key.startsWith("mail") ? "mail" : "messages",
  at: requestedAt + 5_000,
  sender: "32665",
  toAccount: undefined,
  ...fields,
});
const sure: Parameters<typeof chooseCode>[1] = {
  used: new Set<string>(),
  alone: true,
  requestedAt,
  confirmed: new Set(["32665", "no-reply@example.com"]),
  sites: new Set(["example.com"]),
  host: "login.example.com",
};
const automatic = (candidates: ReadonlyArray<CodeCandidate>, context = sure) =>
  chooseCode(candidates, context).automatic?.code;

describe("which found code goes in by itself", () => {
  const mailed = (key: string, digits: string, fields: Partial<CodeCandidate> = {}) =>
    code(key, digits, { sender: "no-reply@example.com", toAccount: true, ...fields });

  it("only a certain one: after the request, from a known sender, to this login, alone", () => {
    expect(automatic([mailed("mail:1", "111111")])).toBe("111111");
    // The same code by text and by mail is still one code, and the mailed copy binds it.
    expect(automatic([code("messages:1", "111111"), mailed("mail:1", "111111")])).toBe("111111");
  });

  it("types a text by itself only when it is bound to the site or names it from a known sender", () => {
    // Named for this service, by a sender whose code the site accepted, alone: no rival can take it.
    expect(automatic([code("messages:1", "111111")])).toBe("111111");
    // Bound by its last line (`@site #code`) it is this site's, from whoever sent it.
    const bound = code("messages:1", "111111", { sender: "+15550100", bound: "login.example.com" });
    expect(automatic([bound], { ...sure, confirmed: new Set() })).toBe("111111");
    // Still never with another sign-in on the site waiting, or sent before the submit.
    expect(automatic([bound], { ...sure, alone: false })).toBeUndefined();
    expect(automatic([{ ...bound, at: requestedAt - 1 }])).toBeUndefined();
    // Named only by a sender other services share, or naming no service: one click.
    expect(automatic([code("messages:1", "111111", { named: "shared" })])).toBeUndefined();
    expect(
      chooseCodeFor([code("messages:1", "111111", { named: false })], sure).automatic,
    ).toBeUndefined();
    // The number a code word names among others: offered for a click, never typed.
    const guessed = code("messages:1", "111111", { ambiguous: true });
    expect(chooseCode([guessed], sure)).toEqual({ automatic: undefined, offered: [guessed] });
    // A sender this site never accepted a code from: one click.
    expect(automatic([code("messages:1", "111111", { sender: "+15550100" })])).toBeUndefined();
    expect(
      chooseCode([code("messages:1", "111111", { sender: "+15550100" })], sure).offered,
    ).toHaveLength(1);
  });

  it("never offers a text bound to another site, even for a click", () => {
    const elsewhere = code("messages:1", "111111", { bound: "other.test" });
    expect(chooseCode([elsewhere], sure)).toEqual({ automatic: undefined, offered: [] });
    expect(chooseCodeFor([{ ...elsewhere, named: false }], sure).offered).toEqual([]);
    // Bound here wins over unnamed texts, as a named one does.
    const here = code("messages:2", "222222", { bound: "login.example.com:443", named: false });
    expect(chooseCodeFor([code("messages:3", "333333", { named: false }), here], sure)).toEqual({
      automatic: here,
      offered: [here],
    });
  });

  it("types a bound text only on its own host; a sibling host on the site gets a click", () => {
    const scholar = { ...sure, sites: new Set(["example.edu"]), host: "scholar.example.edu" };
    const mail = code("messages:1", "111111", { bound: "mail.example.edu" });
    expect(chooseCodeFor([mail], scholar)).toEqual({ automatic: undefined, offered: [mail] });
    // Named for the site by a sender it accepted changes nothing: the binding names another host.
    expect(chooseCodeFor([mail], { ...scholar, confirmed: new Set(["32665"]) }).automatic).toBe(
      undefined,
    );
    expect(chooseCodeFor([mail], { ...scholar, host: "mail.example.edu" }).automatic).toBe(mail);
    // Bound as URL.host names the page: a Unicode host as its punycode, a trailing dot dropped.
    const idn = code("messages:2", "222222", { bound: "anmeldung.xn--bcher-kva.example" });
    const books = { ...sure, sites: new Set(["xn--bcher-kva.example"]) };
    expect(
      chooseCodeFor([idn], { ...books, host: new URL("https://anmeldung.bücher.example").host })
        .automatic,
    ).toBe(idn);
    expect(chooseCodeFor([mail], { ...scholar, host: "mail.example.edu." }).automatic).toBe(mail);
    // Before the page is known, nothing bound goes in by itself.
    expect(chooseCodeFor([mail], { ...scholar, host: undefined }).automatic).toBeUndefined();
  });

  it("never offers a code for a frame inside another page: no sign-in asks for one", () => {
    // A card's 3-D Secure text: `@shop #code @bank`, the bank's box inside the shop's checkout.
    const secure = code("messages:1", "111111", {
      bound: "acs.bank.test",
      embedded: true,
      named: false,
    });
    const bank = { ...sure, sites: new Set(["bank.test"]), host: "acs.bank.test" };
    const none = { automatic: undefined, offered: [] };
    expect(chooseCodeFor([secure], bank)).toEqual(none);
    expect(chooseCode([secure], bank)).toEqual(none);
    expect(chooseCodeFor([secure], { ...sure, sites: new Set(["shop.test"]) })).toEqual(none);
    // Beside it, the sign-in's own code is still the one unused code, and goes in.
    const own = code("messages:2", "222222", { bound: "acs.bank.test", named: false });
    expect(chooseCodeFor([secure, own], bank)).toEqual({ automatic: own, offered: [own] });
  });

  it("offers instead whenever any of that is unclear", () => {
    const one = [mailed("mail:1", "111111")];
    // A sender whose code this site never accepted: text naming the site proves nothing.
    expect(automatic([mailed("mail:1", "111111", { sender: "x@example.com" })])).toBeUndefined();
    // Sent before the request Scient saw, or with no request seen at all.
    expect(automatic([mailed("mail:1", "111111", { at: requestedAt - 1 })])).toBeUndefined();
    expect(automatic(one, { ...sure, requestedAt: undefined })).toBeUndefined();
    // Another sign-in on the site could be waiting for this very code.
    expect(automatic(one, { ...sure, alone: false })).toBeUndefined();
    const two = chooseCode([code("messages:1", "111111"), code("messages:2", "222222")], sure);
    expect(two.automatic).toBeUndefined();
    expect(two.offered.map(({ code }) => code)).toEqual(["111111", "222222"]);
  });

  it("never offers another login's code, even for a click; an unknown recipient may be clicked", () => {
    const other = mailed("mail:1", "111111", { toAccount: false });
    expect(chooseCode([other], sure)).toEqual({ automatic: undefined, offered: [] });
    // Its texted copy names no recipient, but the mail says whose it is.
    expect(chooseCode([code("messages:1", "111111"), other], sure).offered).toEqual([]);
    const unknown = mailed("mail:2", "222222", { toAccount: undefined });
    expect(chooseCode([unknown], sure)).toEqual({ automatic: undefined, offered: [unknown] });
  });

  it("never offers a message, or digits, that already went into a page", () => {
    const used = { ...sure, used: new Set(["messages:1", "digits:333333"]) };
    const choice = chooseCode(
      [code("messages:1", "111111"), mailed("mail:9", "333333"), mailed("mail:2", "222222")],
      used,
    );
    expect(choice.offered.map(({ key }) => key)).toEqual(["mail:2"]);
    expect(choice.automatic?.code).toBe("222222");
  });
});

describe("codes that name no service (Step 7)", () => {
  const candidate = (key: string, code: string, named?: false) => ({
    key,
    code,
    source: "messages" as const,
    at: 2,
    sender: "+972500000000",
    toAccount: undefined,
    ...(named === false ? { named } : {}),
  });
  const context = {
    used: new Set<string>(),
    alone: true,
    requestedAt: 1,
    confirmed: new Set<string>(),
    sites: new Set(["example.com"]),
    host: "example.com",
  };

  it("offers a single fresh unnamed code for the person's tap, and never types it", () => {
    const only = chooseCodeFor([candidate("messages:1", "482913", false)], {
      ...context,
      confirmed: new Set(["+972500000000"]),
    });
    expect(only).toEqual({
      automatic: undefined,
      offered: [candidate("messages:1", "482913", false)],
    });
    // Two from unknown senders: nobody can tell which is this site's, so neither is offered.
    expect(
      chooseCodeFor(
        [candidate("messages:1", "482913", false), candidate("messages:2", "118822", false)],
        context,
      ).offered,
    ).toEqual([]);
    // A code that names the service wins over any unnamed one.
    expect(
      chooseCodeFor(
        [candidate("messages:1", "482913", false), candidate("messages:2", "118822")],
        context,
      ).offered.map(({ code }) => code),
    ).toEqual(["118822"]);
  });
});

it("requires a click on every connected code even with a known sender and matching recipient", () => {
  for (const source of ["mail", "whatsapp"] as const) {
    const connected = code("connected", "123456", {
      source,
      sourceId: source === "whatsapp" ? "whatsapp" : "mailbox:fixture",
      toAccount: true,
      sender: "no-reply@example.com",
    });
    expect(chooseCodeFor([connected], sure)).toEqual({
      automatic: undefined,
      offered: [connected],
    });
    expect(chooseCodeFor([{ ...connected, toAccount: false }], sure).offered).toEqual([]);
  }
});
