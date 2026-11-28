import { useEffect, useState } from "react";

/**
 * Subscribe to a CSS media query from React.
 *
 * Used by the shell to tell "the sidebar is a permanent column" apart from
 * "the sidebar is an off-canvas drawer", which changes both styling and
 * focus behaviour. Returns `false` when `matchMedia` is unavailable so the
 * desktop layout stays the safe default during SSR or in old browsers.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }

    const mql = window.matchMedia(query);
    const handleChange = (event: MediaQueryListEvent) => setMatches(event.matches);

    mql.addEventListener("change", handleChange);
    return () => mql.removeEventListener("change", handleChange);
  }, [query]);

  return matches;
}

/** The drawer breakpoint must match `.kf-sidebar` in design.css. */
export const DRAWER_QUERY = "(max-width: 1023px)";
