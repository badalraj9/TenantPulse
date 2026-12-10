import { useEffect, useRef, type ReactElement } from 'react';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Subtle, GPU-composited atmospheric backdrop for the open canvas.
 * Combines glacial studio-light drifts with a damped pointer skylight that
 * automatically stops its rAF loop once settled (zero idle CPU overhead).
 */
export function AmbientCanvas(): ReactElement {
  const skylightRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || prefersReducedMotion()) {
      return;
    }

    const el = skylightRef.current;
    if (!el) {
      return;
    }

    let targetX = window.innerWidth * 0.5;
    let targetY = window.innerHeight * 0.22;
    let currentX = targetX;
    let currentY = targetY;
    let rafId: number | null = null;
    let active = false;

    const applyPosition = (): void => {
      el.style.transform = `translate3d(${(currentX - 260).toFixed(1)}px, ${(currentY - 260).toFixed(1)}px, 0)`;
    };

    applyPosition();

    const step = (): void => {
      const dx = targetX - currentX;
      const dy = targetY - currentY;

      currentX += dx * 0.095;
      currentY += dy * 0.095;
      applyPosition();

      if (Math.abs(dx) < 0.6 && Math.abs(dy) < 0.6) {
        currentX = targetX;
        currentY = targetY;
        applyPosition();
        rafId = null;
        return;
      }

      rafId = window.requestAnimationFrame(step);
    };

    const scheduleStep = (): void => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    const handlePointerMove = (event: PointerEvent): void => {
      targetX = event.clientX;
      targetY = event.clientY;
      if (!active) {
        active = true;
        el.style.opacity = '1';
      }
      scheduleStep();
    };

    const handlePointerLeave = (): void => {
      active = false;
      el.style.opacity = '0';
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    document.addEventListener('pointerleave', handlePointerLeave);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerleave', handlePointerLeave);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="tp-ambient-stage pointer-events-none fixed inset-0 z-0 overflow-hidden"
    >
      {/* Gentle overhead studio light canopy */}
      <div className="tp-ambient-aura-canopy" />

      {/* Damped pointer-responsive studio skylight (idle at 0% CPU when pointer rests) */}
      <div ref={skylightRef} className="tp-ambient-skylight" />
    </div>
  );
}
