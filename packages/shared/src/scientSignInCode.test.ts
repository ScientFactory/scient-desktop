import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { codeForPage, codeInText, normalHost, originBoundCode } from "./scientSignInCode.ts";

describe("a text's one sign-in code", () => {
  const sure = (code: string) => ({ code });
  const guess = (code: string) => ({ code, ambiguous: true });
  it.each([
    ["482913 is your Example verification code.", sure("482913")],
    ["G-482913 is your Google verification code.", sure("482913")],
    ["Your code is 2026", sure("2026")],
    ["Code 482913, valid until 12/09/2026 10:30", sure("482913")],
    ["Pay 1250.00 USD with code 482913", sure("482913")],
    ["Code 482913. Questions? +972-50-123-4567", sure("482913")],
    // A phone number is too long to be a code.
    ["Code 123456, call 0501234567", sure("123456")],
    ["Your order 482913 has shipped", undefined],
    // Two numbers: the one following a code word, for the person to confirm, never typed alone.
    ["Your Example verification code is 200653. Ref 4471-XQ", guess("200653")],
    ["קוד האימות שלך הוא 200653. אסמכתא 4471", guess("200653")],
    // The code word can name the wrong number: the person sees 94105 and declines.
    ["482913 is your Example verification code. Postal code: 94105", guess("94105")],
    ["Your code is 482913, backup code 551234", undefined],
  ])("%s", (text, code) => {
    expect(codeInText(text)).toEqual(code);
  });
});

describe("origin-bound sign-in codes", () => {
  // The phone's Hermes has no `URL.parse`: every rule here holds without it.
  const parse = URL.parse;
  beforeAll(() => {
    Reflect.deleteProperty(URL, "parse");
  });
  afterAll(() => {
    URL.parse = parse;
  });

  it("reads a code bound to its site by the text's last line", () => {
    const text = "Your Example code is 482913.\n\n@login.example.com #482913";
    expect(originBoundCode(text)).toEqual({ host: "login.example.com", code: "482913" });
    expect(originBoundCode("Code 1234\n@Example.com:8443 #1234")).toEqual({
      host: "example.com:8443",
      code: "1234",
    });
    // A 3-D Secure text: the shop's checkout first, then the bank's frame the code belongs to.
    expect(
      originBoundCode(
        "Your Bank code for 12.00 USD at Top: 123456\n\n@top.example #123456 @ACS.bank.example:8443",
      ),
    ).toEqual({ host: "acs.bank.example:8443", code: "123456", embedded: true });
    expect(
      originBoundCode("Your code is 482913 @login.example.com #482913 thanks"),
    ).toBeUndefined();
    expect(originBoundCode("@login.example.com 482913")).toBeUndefined();
  });

  it("binds a code to a host as URL.host names it", () => {
    // A trailing dot is the same name; the default port is none.
    expect(originBoundCode("Code 482913\n@login.example.com. #482913")).toEqual({
      host: "login.example.com",
      code: "482913",
    });
    expect(originBoundCode("Code 482913\n@Login.Example.com:443 #482913")?.host).toBe(
      "login.example.com",
    );
    // A Unicode host is bound as its punycode, which a page's URL.host gives.
    expect(originBoundCode("Code 482913\n@anmeldung.bücher.example #482913")?.host).toBe(
      "anmeldung.xn--bcher-kva.example",
    );
    // No host at all binds nothing.
    expect(originBoundCode("Code 482913\n@. #482913")).toBeUndefined();
    expect(originBoundCode("Code 482913\n@login.example.com #482913 @.")).toBeUndefined();
    expect(normalHost("example.com.")).toBe("example.com");
    expect(normalHost("[::1]:8443")).toBe("[::1]:8443");
  });

  it("gives a page only a code bound to its own site, or a text's one unbound code", () => {
    const page = "login.example.com";
    // Bound to this site, on this host or a sibling one: the bound code, not other digits.
    expect(
      codeForPage("Example code 482913, order 551234\n@login.example.com #482913", page),
    ).toEqual({ code: "482913" });
    expect(codeForPage("Example code 482913\n@auth.example.com:443 #482913", page)).toEqual({
      code: "482913",
    });
    // Bound to another site: a shop's code is never this sign-in's.
    expect(codeForPage("Shop code 482913\n@shop.example.net #482913", page)).toEqual({
      refused: "elsewhere",
    });
    // Bound to a frame inside a page (a card's 3-D Secure box), even inside this very site.
    expect(
      codeForPage("Bank code 123456\n@shop.example.net #123456 @acs.bank.example", page),
    ).toEqual({ refused: "elsewhere" });
    expect(
      codeForPage("Bank code 123456\n@login.example.com #123456 @acs.bank.example", page),
    ).toEqual({ refused: "elsewhere" });
    // Bound to none: its one code, as before; none or two codes give nothing.
    expect(codeForPage("482913 is your Example verification code.", page)).toEqual({
      code: "482913",
    });
    expect(codeForPage("Your code is 482913, or use code 551234", page)).toEqual({
      refused: "none",
    });
  });
});
