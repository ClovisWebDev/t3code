export const SHIMMER_SWEEP_MS = 900;
export const SHIMMER_PAUSE_MS = 1_700;

export interface ShimmerDriver {
  reset(): void;
  sweep(durationMs: number, onComplete: (finished: boolean) => void): () => void;
}

// Each sweep runs on the native animation driver, then stops completely during
// the pause so zero animation frames or compositor redraws run while idle.
export function startShimmerCycle(driver: ShimmerDriver): () => void {
  let stopped = false;
  let stopSweep: (() => void) | null = null;
  let pauseTimer: ReturnType<typeof setTimeout> | null = null;

  const runSweep = () => {
    if (stopped) return;
    pauseTimer = null;
    driver.reset();
    stopSweep = driver.sweep(SHIMMER_SWEEP_MS, () => {
      stopSweep = null;
      if (stopped) return;
      pauseTimer = setTimeout(runSweep, SHIMMER_PAUSE_MS);
    });
  };

  runSweep();

  return () => {
    stopped = true;
    if (pauseTimer !== null) {
      clearTimeout(pauseTimer);
      pauseTimer = null;
    }
    stopSweep?.();
    stopSweep = null;
    driver.reset();
  };
}
