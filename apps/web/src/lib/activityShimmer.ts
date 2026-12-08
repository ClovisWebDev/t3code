export const ACTIVITY_SHIMMER_SWEEP_MS = 900;
const ACTIVITY_SHIMMER_PAUSE_MS = 1_700;
export const ACTIVITY_SHIMMER_CYCLE_MS = ACTIVITY_SHIMMER_SWEEP_MS + ACTIVITY_SHIMMER_PAUSE_MS;

const DEFAULT_BAND_WIDTH_PX = 72;

interface ObservedShimmer {
  outer: HTMLElement;
  counter: HTMLElement;
  aligned: HTMLElement;
  host: HTMLElement;
  intersecting: boolean;
  animations: Animation[];
}

const shimmersByOuter = new Map<HTMLElement, ObservedShimmer>();
const shimmersByHost = new Map<Element, Set<ObservedShimmer>>();

let observer: IntersectionObserver | null = null;
let reducedMotionQuery: MediaQueryList | null = null;
let forcedColorsQuery: MediaQueryList | null = null;
let cycleTimer: ReturnType<typeof setTimeout> | null = null;
let sweepRafId: number | null = null;

function isEnvironmentActive(): boolean {
  return (
    document.visibilityState === "visible" &&
    !reducedMotionQuery?.matches &&
    !forcedColorsQuery?.matches
  );
}

function hasIntersectingShimmer(): boolean {
  for (const shimmer of shimmersByOuter.values()) {
    if (shimmer.intersecting) return true;
  }
  return false;
}

function cancelShimmerAnimations(shimmer: ObservedShimmer) {
  for (const animation of shimmer.animations) {
    animation.onfinish = null;
    animation.cancel();
  }
  shimmer.animations = [];
  shimmer.outer.style.willChange = "";
  shimmer.counter.style.willChange = "";
}

function stopCycle() {
  if (cycleTimer !== null) {
    clearTimeout(cycleTimer);
    cycleTimer = null;
  }
  if (sweepRafId !== null) {
    cancelAnimationFrame(sweepRafId);
    sweepRafId = null;
  }
}

function stopAllAnimations() {
  stopCycle();
  for (const shimmer of shimmersByOuter.values()) {
    cancelShimmerAnimations(shimmer);
  }
}

function runSweep() {
  sweepRafId = null;
  if (!isEnvironmentActive()) {
    stopAllAnimations();
    return;
  }

  const measured: Array<{
    shimmer: ObservedShimmer;
    hostWidth: number;
    bandWidth: number;
    rtl: boolean;
  }> = [];

  for (const shimmer of shimmersByOuter.values()) {
    if (!shimmer.intersecting || !shimmer.outer.isConnected || !shimmer.host.isConnected) {
      continue;
    }
    const hostWidth =
      shimmer.host.clientWidth || Math.ceil(shimmer.host.getBoundingClientRect().width);
    if (hostWidth <= 0) continue;
    const bandWidth = shimmer.outer.offsetWidth || DEFAULT_BAND_WIDTH_PX;
    const rtl = getComputedStyle(shimmer.host).direction === "rtl";
    measured.push({ shimmer, hostWidth, bandWidth, rtl });
  }

  if (measured.length === 0) {
    if (hasIntersectingShimmer()) {
      cycleTimer = setTimeout(scheduleSweepFrame, ACTIVITY_SHIMMER_CYCLE_MS);
    }
    return;
  }

  const startTime = document.timeline?.currentTime ?? null;
  const timing: KeyframeAnimationOptions = {
    duration: ACTIVITY_SHIMMER_SWEEP_MS,
    easing: "linear",
    iterations: 1,
    fill: "none",
  };

  for (const { shimmer, hostWidth, bandWidth, rtl } of measured) {
    cancelShimmerAnimations(shimmer);
    if (
      typeof shimmer.outer.animate !== "function" ||
      typeof shimmer.counter.animate !== "function"
    ) {
      continue;
    }

    shimmer.aligned.style.setProperty("--shimmer-host-width", `${hostWidth}px`);
    shimmer.outer.style.willChange = "transform";
    shimmer.counter.style.willChange = "transform";

    const fromX = rtl ? hostWidth : -bandWidth;
    const toX = rtl ? -bandWidth : hostWidth;

    const outerAnim = shimmer.outer.animate(
      [{ transform: `translateX(${fromX}px)` }, { transform: `translateX(${toX}px)` }],
      timing,
    );
    const counterAnim = shimmer.counter.animate(
      [{ transform: `translateX(${-fromX}px)` }, { transform: `translateX(${-toX}px)` }],
      timing,
    );

    if (startTime !== null) {
      outerAnim.startTime = startTime;
      counterAnim.startTime = startTime;
    }

    const pair = [outerAnim, counterAnim];
    shimmer.animations = pair;

    // Cancel on finish so Chromium drops the compositor animation and stops
    // scheduling BeginFrames during the quiet pause.
    outerAnim.onfinish = () => {
      if (shimmer.animations !== pair) return;
      cancelShimmerAnimations(shimmer);
    };
  }

  cycleTimer = setTimeout(scheduleSweepFrame, ACTIVITY_SHIMMER_CYCLE_MS);
}

function scheduleSweepFrame() {
  cycleTimer = null;
  if (!isEnvironmentActive() || !hasIntersectingShimmer()) return;
  if (sweepRafId !== null) return;
  sweepRafId = requestAnimationFrame(runSweep);
}

function ensureCycleRunning() {
  if (!isEnvironmentActive() || !hasIntersectingShimmer()) {
    stopAllAnimations();
    return;
  }
  if (cycleTimer !== null || sweepRafId !== null) return;
  scheduleSweepFrame();
}

function handleEnvironmentChange() {
  if (!isEnvironmentActive()) {
    stopAllAnimations();
    return;
  }
  ensureCycleRunning();
}

function ensureGlobalListeners() {
  if (observer !== null) return;
  reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  forcedColorsQuery = window.matchMedia("(forced-colors: active)");
  reducedMotionQuery.addEventListener("change", handleEnvironmentChange);
  forcedColorsQuery.addEventListener("change", handleEnvironmentChange);
  document.addEventListener("visibilitychange", handleEnvironmentChange);
  observer = new IntersectionObserver((entries, source) => {
    if (source !== observer) return;
    let becameVisible = false;
    for (const entry of entries) {
      const hostShimmers = shimmersByHost.get(entry.target);
      if (!hostShimmers) continue;
      for (const shimmer of hostShimmers) {
        shimmer.intersecting = entry.isIntersecting;
        if (entry.isIntersecting) {
          becameVisible = true;
        } else {
          cancelShimmerAnimations(shimmer);
        }
      }
    }
    if (becameVisible) {
      ensureCycleRunning();
    } else if (!hasIntersectingShimmer()) {
      stopCycle();
    }
  });
}

function teardownGlobalListenersIfIdle() {
  if (shimmersByOuter.size > 0) return;
  stopCycle();
  observer?.disconnect();
  observer = null;
  reducedMotionQuery?.removeEventListener("change", handleEnvironmentChange);
  reducedMotionQuery = null;
  forcedColorsQuery?.removeEventListener("change", handleEnvironmentChange);
  forcedColorsQuery = null;
  document.removeEventListener("visibilitychange", handleEnvironmentChange);
}

export function observeActivityShimmer(outer: HTMLElement | null) {
  if (outer === null || typeof IntersectionObserver === "undefined") return;
  const host = outer.parentElement;
  const counter = outer.querySelector<HTMLElement>("[data-shimmer-counter]");
  const aligned = outer.querySelector<HTMLElement>("[data-shimmer-aligned]");
  if (!host || !counter || !aligned) return;

  ensureGlobalListeners();

  const shimmer: ObservedShimmer = {
    outer,
    counter,
    aligned,
    host,
    intersecting: false,
    animations: [],
  };
  shimmersByOuter.set(outer, shimmer);

  let hostSet = shimmersByHost.get(host);
  if (!hostSet) {
    hostSet = new Set();
    shimmersByHost.set(host, hostSet);
    observer?.observe(host);
  }
  hostSet.add(shimmer);

  return () => {
    if (shimmersByOuter.get(outer) !== shimmer) return;
    shimmersByOuter.delete(outer);
    cancelShimmerAnimations(shimmer);

    const set = shimmersByHost.get(host);
    if (set) {
      set.delete(shimmer);
      if (set.size === 0) {
        shimmersByHost.delete(host);
        observer?.unobserve(host);
      }
    }

    if (!hasIntersectingShimmer()) {
      stopCycle();
    }
    teardownGlobalListenersIfIdle();
  };
}
