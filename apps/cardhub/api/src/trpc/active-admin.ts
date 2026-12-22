/**
 * Item 29: admin rights need the admin role and no active ban. The session
 * row loaded in trpc/context.ts carries both `role` and `bannedAt`, so every
 * admin check reads the same fresh values. A banned admin keeps only what
 * CH-209 §1-1 allows any banned user: acting on their own content.
 */
export type AdminCandidate = { role: string; bannedAt: Date | null } | null | undefined;

export function isActiveAdmin(user: AdminCandidate): boolean {
  return user?.role === 'admin' && user.bannedAt === null;
}
