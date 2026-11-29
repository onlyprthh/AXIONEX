/** Owner identity contract shared by the browser gate and native API.
 * Only call with a user verified by Supabase Auth, not decoded JWT claims.
 */
export const OWNER_EMAIL = "cyberproggrame@gmail.com";
export const OWNER_ID = "7d25ea41-6e15-4047-b12c-6aa4f4e17dd7";

export function isApprovedOwner(user: unknown): boolean {
  if (!user || typeof user !== "object") return false;
  const { id, email, app_metadata } = user as Record<string, unknown>;
  return id === OWNER_ID && typeof email === "string" &&
    email.toLowerCase() === OWNER_EMAIL &&
    !!app_metadata && typeof app_metadata === "object" &&
    (app_metadata as Record<string, unknown>).nexus_owner === true;
}
