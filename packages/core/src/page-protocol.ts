/**
 * What a page of the web app and its server say to each other (docs/version-check-plan.md, 4): raised
 * only when a server change would leave an older page half-working. A page whose number is below
 * the server's is told "Pompom was updated. Reload to keep writing." and reloads at rest; nothing is
 * refused, and a note's save in the shape of every earlier number is still taken (a standing rule).
 */
export const PAGE_PROTOCOL = 1;
