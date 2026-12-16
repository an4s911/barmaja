// The first theme snapshot predates route mounting. Follow the phone without writing its preference.
export function reviewMode() {
  return typeof window !== "undefined" && window.location?.pathname === "/review"
    ? "system"
    : undefined;
}
