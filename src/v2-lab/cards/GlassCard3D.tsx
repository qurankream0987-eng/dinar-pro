import { memo, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  motion,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "framer-motion";
import "./tokens.css";

export type GlassTone = "NEUTRAL" | "INFO" | "SUCCESS" | "WARNING" | "DANGER" | "GOLD";

export interface GlassCard3DProps {
  children: ReactNode;
  tone?: GlassTone;
  dir?: "rtl" | "ltr" | "auto";
  lang?: string;
  ariaLabel?: string;
  testId?: string;
  className?: string;
  maxTiltDeg?: number;
  disableTilt?: boolean;
  dataAttributes?: Record<string, string | number | boolean | undefined>;
}

const SPRING_CONFIG = { stiffness: 280, damping: 26, mass: 0.65 };

/**
 * Reusable Apple-quality 3D glass surface built with framer-motion only (no three.js).
 * - Subtle spring-damped tilt on pointer hover and touch drag.
 * - Soft specular radial glare that tracks pointer position.
 * - GPU-composited transforms only (60fps on mid-range phones).
 * - Completely static when prefers-reduced-motion is enabled.
 */
export const GlassCard3D = memo(function GlassCard3D({
  children,
  tone = "NEUTRAL",
  dir = "rtl",
  lang,
  ariaLabel,
  testId,
  className = "",
  maxTiltDeg = 4.5,
  disableTilt = false,
  dataAttributes,
}: GlassCard3DProps) {
  const ref = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  const active = !reducedMotion && !disableTilt;

  // Normalized pointer coordinates in [-0.5, 0.5]
  const px = useMotionValue(0);
  const py = useMotionValue(0);

  const springX = useSpring(px, SPRING_CONFIG);
  const springY = useSpring(py, SPRING_CONFIG);

  const rotateY = useTransform(springX, [-0.5, 0.5], [-maxTiltDeg, maxTiltDeg]);
  const rotateX = useTransform(springY, [-0.5, 0.5], [maxTiltDeg, -maxTiltDeg]);

  const glareX = useTransform(springX, [-0.5, 0.5], ["15%", "85%"]);
  const glareY = useTransform(springY, [-0.5, 0.5], ["15%", "85%"]);
  const glareOpacity = useMotionValue(0);
  const smoothGlareOpacity = useSpring(glareOpacity, { stiffness: 220, damping: 28 });

  const glareBackground = useMotionTemplate`radial-gradient(420px circle at ${glareX} ${glareY}, var(--v2-glare-color), transparent 60%)`;

  const updateFromPointer = (clientX: number, clientY: number) => {
    const el = ref.current;
    if (!el || !active) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const nx = Math.max(-0.5, Math.min(0.5, (clientX - rect.left) / rect.width - 0.5));
    const ny = Math.max(-0.5, Math.min(0.5, (clientY - rect.top) / rect.height - 0.5));
    px.set(nx);
    py.set(ny);
    glareOpacity.set(1);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!active) return;
    // Track mouse hover continuously, or touch only while actively pressed/dragging
    if (event.pointerType === "touch" && event.buttons === 0 && event.pressure === 0) return;
    updateFromPointer(event.clientX, event.clientY);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!active) return;
    updateFromPointer(event.clientX, event.clientY);
  };

  const handleReset = () => {
    px.set(0);
    py.set(0);
    glareOpacity.set(0);
  };

  return (
    <div style={{ perspective: active ? "var(--v2-perspective)" : undefined }} className="w-full">
      <motion.section
        ref={ref}
        dir={dir}
        lang={lang ?? (dir === "ltr" ? "en" : "ar")}
        aria-label={ariaLabel}
        data-testid={testId}
        data-tone={tone}
        onPointerMove={handlePointerMove}
        onPointerDown={handlePointerDown}
        onPointerUp={handleReset}
        onPointerLeave={handleReset}
        onPointerCancel={handleReset}
        initial={active ? { opacity: 0, y: 12, scale: 0.985 } : false}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={active ? { type: "spring", stiffness: 320, damping: 28, mass: 0.7 } : { duration: 0 }}
        style={
          active
            ? {
                rotateX,
                rotateY,
                transformOrigin: "center center",
              }
            : undefined
        }
        className={`v2-glass-card ${className}`.trim()}
        {...(dataAttributes ?? {})}
      >
        {active && (
          <motion.div
            aria-hidden="true"
            className="v2-glass-glare"
            style={{
              background: glareBackground,
              opacity: smoothGlareOpacity,
            }}
          />
        )}
        <div className="relative z-10">{children}</div>
      </motion.section>
    </div>
  );
});
