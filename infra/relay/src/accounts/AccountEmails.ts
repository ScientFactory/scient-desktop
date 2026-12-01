import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export const ACCOUNT_EMAIL_REPLY_TO = "support@scientfactory.com";

export const accountEmailSender = (relayApiZoneName: string) => ({
  domain: `mail.${relayApiZoneName}`,
  address: `noreply@mail.${relayApiZoneName}`,
});

export class AccountEmailFailed extends Schema.TaggedError<AccountEmailFailed>()(
  "AccountEmailFailed",
  { cause: Schema.Defect() },
) {}

export interface AccountEmailMessage {
  readonly from: { readonly email: string; readonly name: string };
  readonly to: string;
  readonly replyTo: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

const deletionNoticeText = `Your Scient Connect account has been deleted.

Your Scient Connect account and its linked computers and notification registrations were removed.

The files and conversations on your own computers remain there.

Didn't delete your account, or have a question? Reply to this email or write to ${ACCOUNT_EMAIL_REPLY_TO}.

ScientFactory · https://scientfactory.com`;

const SANS = "-apple-system,BlinkMacSystemFont,'Inter','Segoe UI',Helvetica,Arial,sans-serif";

// Dark palette and outro-card styling from the launch-video kit (apps/web dark theme).
const deletionNoticeHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
    <title>Your Scient Connect account has been deleted</title>
  </head>
  <body style="margin:0;padding:0;background:#000000;font-family:${SANS};color:#f1f3f7;-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;overflow:hidden;">Your Scient Connect account has been deleted.</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#000000;">
      <tr>
        <td align="center" style="padding:0 16px;background:#000000;background-image:radial-gradient(520px 320px at 50% 0%, rgba(52,107,241,0.22), rgba(0,0,0,0) 70%);">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
            <tr>
              <td align="center" style="padding:32px 0 0;">
                <h1 style="margin:0;font-size:34px;line-height:1.08;font-weight:760;letter-spacing:-0.04em;color:#f1f3f7;">Your account<br /><span style="color:#a3a3a3;">has been deleted</span></h1>
                <p style="margin:18px 0 0;font-size:16px;line-height:1.55;color:#a3a3a3;">Here's what happens next.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:40px 0 0;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0e0e0f;border:1px solid #1d1d20;border-radius:16px;">
                  <tr>
                    <td style="padding:22px 24px;border-bottom:1px solid #1d1d20;">
                      <p style="margin:0 0 6px;font-size:13px;font-weight:600;color:#6e9bfb;">Our systems</p>
                      <p style="margin:0;font-size:15px;line-height:1.6;color:#f1f3f7;">Your Scient Connect account and its linked computers and notification registrations were removed.</p>
                  </td>
                  </tr>
                  <tr>
                    <td style="padding:22px 24px;">
                      <p style="margin:0 0 6px;font-size:13px;font-weight:600;color:#6e9bfb;">Your devices</p>
                      <p style="margin:0;font-size:15px;line-height:1.6;color:#f1f3f7;">The files and conversations on your own computers remain there.</p>
                  </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:32px 8px 0;">
                <p style="margin:0;font-size:14px;line-height:1.6;color:#a3a3a3;">Didn't delete your account, or have a question?<br />Reply to this email or write to <a href="mailto:${ACCOUNT_EMAIL_REPLY_TO}" style="color:#6e9bfb;text-decoration:none;">${ACCOUNT_EMAIL_REPLY_TO}</a>.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:48px 0 48px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #1d1d20;">
                  <tr>
                    <td style="padding:20px 0 0;font-size:13px;line-height:1.6;color:#8e8e93;">
                      <a href="https://scientfactory.com" style="color:#8e8e93;text-decoration:none;">ScientFactory</a>
                    </td>
                    <td align="right" style="padding:20px 0 0;font-size:13px;line-height:1.6;white-space:nowrap;">
                      <a href="https://scientfactory.com/privacy/" style="color:#8e8e93;text-decoration:none;">Privacy</a><span style="color:#3f3f46;">&nbsp;&nbsp;&middot;&nbsp;&nbsp;</span><a href="https://scientfactory.com/terms/" style="color:#8e8e93;text-decoration:none;">Terms</a>
                    </td>
                  </tr>
                  <tr>
                    <td colspan="2" style="padding:6px 0 0;font-size:12px;line-height:1.6;color:#636368;">Sent because a Scient Connect account using this address was deleted.</td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

export const deletionNotice = (input: { readonly from: string; readonly to: string }) =>
  ({
    from: { email: input.from, name: "Scient Connect" },
    to: input.to,
    replyTo: ACCOUNT_EMAIL_REPLY_TO,
    subject: "Your Scient Connect account has been deleted",
    text: deletionNoticeText,
    html: deletionNoticeHtml,
  }) satisfies AccountEmailMessage;

export class AccountEmails extends Context.Service<
  AccountEmails,
  {
    // SCIENT-FORK:START — false when the deployment sends no account email.
    readonly enabled?: boolean;
    // SCIENT-FORK:END
    readonly sendDeletionNotice: (input: {
      readonly to: string;
    }) => Effect.Effect<void, AccountEmailFailed>;
  }
>()("t3code-relay/accounts/AccountEmails") {}

export const layer = (options: {
  readonly from: string;
  readonly send: (message: AccountEmailMessage) => Effect.Effect<unknown, Error>;
}) =>
  Layer.succeed(AccountEmails, {
    sendDeletionNotice: Effect.fn("relay.account_emails.send_deletion_notice")(function* ({ to }) {
      yield* options
        .send(deletionNotice({ from: options.from, to }))
        .pipe(Effect.mapError((cause) => new AccountEmailFailed({ cause })));
    }),
  });

// SCIENT-FORK:START — sending is off unless the deployment opts in. An address stored before it
// was turned off is never sent to, and T3's one-day limit clears it.
export const layerDisabled = Layer.succeed(AccountEmails, {
  enabled: false,
  sendDeletionNotice: Effect.fn("relay.account_emails.send_deletion_notice_disabled")(function* () {
    return yield* new AccountEmailFailed({ cause: new Error("Account email is turned off.") });
  }),
});
// SCIENT-FORK:END
