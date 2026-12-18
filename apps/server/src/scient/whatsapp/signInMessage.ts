// Only the verified owner-message path needs the invitation or the browser code.
// Keep both out of search results, quoted context and ordinary agent requests.
const invitationStart = "Sign in privately to continue your request in Scient.";
export const invitationText =
  invitationStart +
  " Open this link yourself. If the browser shows an approval code, reply directly to this message with /approve followed by the eight digits. Only approve a browser you opened. Never send a website password or sign-in code.";

export const privateSignInMessage = (text: string) =>
  /\/approve\s*\d/iu.test(text) || text.includes(invitationStart);
