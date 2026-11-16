/** Paths a signed-out visitor may open: exactly "/" and everything under "/auth/". */
export function isPublicPath(pathname: string): boolean {
  return pathname === "/" || pathname.startsWith("/auth/");
}
