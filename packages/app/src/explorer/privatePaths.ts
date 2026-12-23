/**
 * Whether `path` is Private: listed itself, or inside a listed folder or
 * Realm. The Service applies the same rule to its `.gitignore` entries, so the
 * lock icon and git agree about what is kept out.
 */
export function isPrivatePath(privatePaths: readonly string[], path: string): boolean {
  return privatePaths.some((entry) => path === entry || path.startsWith(`${entry}/`));
}
