# Import browser logins

Open **Settings → Accounts & secrets → Browser profiles** in the desktop app. Choose
**Add profile** (+), then **Import from a browser…** and select the browser. Scient copies
sign-ins into a browser profile. Refresh the profile to bring in later changes. Changes
you make in Scient stay in Scient.

Linux discovery includes Helium and both native and Snap installations of Firefox. A browser
appears once it has a profile with a cookie database. Close the source browser before importing;
the import wizard will prompt you if it is still running.

On Linux, Chromium-based browsers use your desktop keyring to protect their cookies. Scient
includes the keyring reader; no separate command-line tool is needed. Allow the desktop unlock
prompt if one appears. If the keyring cannot be accessed, Scient reports that failure when no
cookies can be imported.

On macOS, importing from Chrome or another Chromium-based browser may prompt for Keychain
access. **Allow** approves a single request. **Always Allow** grants the named app ongoing
access to that item, not just to the selected browser profile. Deny unexpected requests.
Changing how Scient protects its own vault doesn’t change an earlier browser access grant.

On macOS, Scient can import Safari's primary profile. This needs Full Disk Access.
In the Safari row, choose **Open Settings**. Drag Scient from the helper into the Full Disk
Access list. If Scient is already listed, turn on its switch. The profile appears when
Scient detects access. If macOS asks you to quit and
reopen Scient, open **Import from a browser…** again afterward. You can revoke Full Disk
Access after importing.
Some websites may still ask you to sign in again.

## On Windows

**Chrome and Edge** can stay open. Choose the profiles you want and follow the
[connection steps in Accounts](accounts.md#browser-profiles-and-main). When you start an
import or refresh, approve the request in the browser. Scient disconnects after copying
the sign-ins. Saved passwords stay in the browser. Your organisation may block this option.

**Firefox, Zen and Helium** support direct import.

**Brave, Vivaldi, Opera and Arc** protect their saved sign-ins from other apps. If Scient
offers a browser window, open it, sign in to the site and choose **Done** to copy that
sign-in to Main. See [Google](accounts.md#google) for Google and passkeys.

For saved passwords, use the browser's own password export and **Import passwords…** in Accounts.

## When some cookies can't be copied

Some cookies may be unreadable: protected by app-bound encryption, encrypted with a key Scient
can't read, or partitioned without the data Scient needs to keep them in their partition. The
import copies the rest and says how many were left behind, for example "6 protected cookies
couldn't be copied; some sites may need sign-in." Sign in to those sites again in Scient. An import
that could copy nothing fails instead of creating an empty profile.

Manage imported profiles and saved sign-ins in [Accounts](accounts.md).
