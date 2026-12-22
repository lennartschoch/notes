import { useEffect, useState } from "react";

export interface VisualViewportMetrics {
  /** True when an on-screen mobile keyboard appears to be occupying the viewport. */
  keyboardOpen: boolean;
  /** Visible viewport height in CSS pixels. */
  height: number;
}

// Keeps CSS variables (`--vvh`, `--vv-top`) pinned to the live visual viewport.
// Android Chrome honours `interactive-widget=resizes-content`, while iOS Safari
// shrinks `window.visualViewport` without shrinking `100dvh` and pans `offsetTop`
// instead. Syncing both keeps headers visible and lets the editor scroll cleanly
// above the virtual keyboard on every mobile browser.
export function useVisualViewport(): VisualViewportMetrics {
  const [metrics, setMetrics] = useState<VisualViewportMetrics>(() => ({
    keyboardOpen: false,
    height:
      typeof window !== "undefined"
        ? (window.visualViewport?.height ?? window.innerHeight)
        : 900,
  }));

  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    // Track the tallest layout height seen in this orientation so we can detect
    // keyboard appearance even under `interactive-widget=resizes-content` where
    // `window.innerHeight` shrinks alongside `visualViewport.height`.
    let baselineHeight = Math.max(window.innerHeight, vv?.height ?? 0);
    let lastWidth = window.innerWidth;

    const update = () => {
      const width = window.innerWidth;
      const height = vv?.height ?? window.innerHeight;
      const offsetTop = vv?.offsetTop ?? 0;

      // Orientation change resets the baseline.
      if (Math.abs(width - lastWidth) > 80) {
        baselineHeight = Math.max(window.innerHeight, height);
        lastWidth = width;
      } else if (height > baselineHeight) {
        baselineHeight = height;
      }

      const inset = Math.max(
        window.innerHeight - height - offsetTop,
        baselineHeight - height,
      );
      const keyboardOpen = width < 900 && inset > 120;

      root.style.setProperty("--vvh", `${Math.round(height)}px`);
      root.style.setProperty(
        "--vv-top",
        `${Math.max(0, Math.round(offsetTop))}px`,
      );

      setMetrics((prev) =>
        prev.keyboardOpen === keyboardOpen && Math.abs(prev.height - height) < 2
          ? prev
          : { keyboardOpen, height },
      );
    };

    update();
    window.addEventListener("resize", update);
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      root.style.removeProperty("--vvh");
      root.style.removeProperty("--vv-top");
    };
  }, []);

  return metrics;
}
