/** Shared by the profile check and the sign-in tab. Inspect a menu without opening it or
 * following its link. A hidden template alone is not a signed-in session. */
export const sessionControlsSource = String.raw`(visible) => {
  const shown = (element) => visible(element) &&
    element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false;
  const inMenu = (element) => {
    // Bootstrap (including Moodle) may add aria-expanded only after the first click.
    const dropdown = '[data-toggle="dropdown"], [data-bs-toggle="dropdown"]';
    for (const button of document.querySelectorAll('[aria-expanded="false"], [aria-haspopup="true"], ' + dropdown)) {
      if (button.getAttribute("aria-expanded") === "true" || !shown(button)) continue;
      const menu = document.getElementById(button.getAttribute("aria-controls") || "");
      if (menu?.contains(element)) return true;
      if (button.id && element.closest('[aria-labelledby]')?.getAttribute("aria-labelledby") === button.id) return true;
      const sibling = button.nextElementSibling;
      if (button.matches(dropdown) && sibling?.matches(".dropdown-menu") && sibling.contains(element)) return true;
    }
    return false;
  };
  const controls = document.querySelectorAll('a, button, [role="button"], [role="menuitem"], [role="link"]');
  let signInLink = false, visibleSignOut = false, menuSignOut = false;
  for (const element of controls) {
    const label = (element.textContent?.trim() || element.getAttribute("aria-label") || "")
      .replace(/[\u200e\u200f]/g, "").replace(/\s+/g, " ").trim();
    if (/^(sign in|log in|login|sign up|התחברות|התחבר|כניסה)$/i.test(label) && shown(element))
      signInLink = true;
    if (!/^(sign out|log out|logout|sign off|התנתקות|התנתק|התנתק\/י|יציאה)$/i.test(label)) continue;
    const logout = element instanceof HTMLAnchorElement && element.origin === location.origin &&
      /\/(?:log[-_]?out|sign[-_]?out|sign[-_]?off)(?:\.php)?\/?$/i.test(element.pathname);
    if (label === "יציאה" && !logout) continue;
    if (shown(element)) visibleSignOut = true;
    else if (logout && inMenu(element)) menuSignOut = true;
  }
  return { signInLink, visibleSignOut, signOutLink: visibleSignOut || menuSignOut };
}`;
