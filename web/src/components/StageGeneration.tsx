import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { ThemeMode } from "@/components/application/theme/theme-toggle";
import { cx } from "@/utils/cx";

export const stageArtifactLabels = {
  triage: "brief",
  brief: "brief",
  spec: "specification",
  design: "design",
  tickets: "tasks",
  verification: "verification report",
} as const;

export type StageArtifactKey = keyof typeof stageArtifactLabels;

// Exact Ecplane logo silhouette paths (1024x1024 viewBox, from ecplane-icon-dark.svg).
const ECPLANE_LOGO_PATHS = [
  "M 247.021850 606.923818 A 259.000000 259.000000 0 0 1 728.140618 414.976892 L 622.246671 424.819192 A 160.070803 160.070803 0 0 0 328.958155 493.879471 C 482 472 653 452 837.866804 443 C 852.866804 442 861.866804 445 861.866804 450 C 861.866804 455 855.866804 460 847.866804 467 L 736 572 Q 729 578 718 580 L 674 590 Q 660 593 665 580 L 686 516 Q 693 496 679 498 C 546 521 410 561 247.021850 606.923818 Z",
  "M 261.473496 637.565692 A 259.000000 259.000000 0 0 0 724.608274 617.344791 L 608.520277 617.344791 A 160.070803 160.070803 0 0 1 355.295290 601.510457 Z",
];

// Curated monospace glyph ramps ordered light -> dense for smooth tonal transitions.
const AMBIENT_GLYPHS = [" ", "·", "·", ".", ":", "-", "~", "+", "="];
const LOGO_GLYPHS = ["·", ":", "-", "=", "+", "*", "#", "%", "@"];
const MORPH_GLYPHS = ["·", ":", "-", "+", "*"];
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

// Choreography timings (ms). Logo construction starts immediately at t = 0.
const T_LOGO_CONSTRUCT_MS = 1250;
const T_MORPH_DURATION_MS = 1250;
const T_HOLD_TEXT_MS = 220;
const T_CROSSFADE_MS = 680;

const PAD_X = 20;
const PAD_Y = 20;
const FONT_SIZE = 12.5;
const LINE_HEIGHT = 20;
const FONT_SPEC = `400 ${FONT_SIZE}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Resolves any CSS color string (including oklch/color-mix from Tailwind v4)
 * into sRGB [r, g, b] bytes using a 1x1 offscreen canvas.
 */
function resolveColorRgb(cssColor: string, theme: ThemeMode): [number, number, number] {
  try {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const pctx = probe.getContext("2d", { willReadFrequently: true });
    if (pctx) {
      pctx.fillStyle = cssColor;
      pctx.fillRect(0, 0, 1, 1);
      const data = pctx.getImageData(0, 0, 1, 1).data;
      if (data[3] > 0) {
        return [data[0], data[1], data[2]];
      }
    }
  } catch {
    // Fallback below for non-canvas environments.
  }
  return theme === "dark" ? [236, 236, 242] : [24, 24, 28];
}

function buildLogoMasks(
  gridCols: number,
  gridRows: number,
  charW: number,
  lineH: number,
): { logoMask: Float32Array[]; haloMask: Float32Array[] } {
  const widthPx = Math.max(240, Math.round(gridCols * charW));
  const heightPx = Math.max(240, Math.round(gridRows * lineH));
  const paths = ECPLANE_LOGO_PATHS.map((d) => new Path2D(d));

  // Ecplane logo visual center in its 1024x1024 viewBox is ~(554, 521), width ~615, height ~518.
  const logoSpan = Math.min(widthPx * 0.62, heightPx * 0.68);
  const scale = logoSpan / 620;
  const cx = widthPx * 0.5;
  const cy = heightPx * 0.48;

  function renderPass(blurPx: number): Float32Array[] {
    const off = document.createElement("canvas");
    off.width = widthPx;
    off.height = heightPx;
    const octx = off.getContext("2d", { willReadFrequently: true });
    const grid = Array.from({ length: gridRows }, () => new Float32Array(gridCols));
    if (!octx) return grid;

    if (blurPx > 0) {
      octx.filter = `blur(${blurPx}px)`;
    }
    octx.save();
    octx.translate(cx, cy);
    octx.scale(scale, scale);
    octx.translate(-554, -521);
    octx.fillStyle = "#ffffff";
    for (const p of paths) {
      octx.fill(p);
    }
    octx.restore();

    const img = octx.getImageData(0, 0, widthPx, heightPx).data;
    for (let row = 0; row < gridRows; row++) {
      const y0 = Math.floor(row * lineH);
      const y1 = Math.min(heightPx, Math.max(y0 + 1, Math.floor((row + 1) * lineH)));
      for (let col = 0; col < gridCols; col++) {
        const x0 = Math.floor(col * charW);
        const x1 = Math.min(widthPx, Math.max(x0 + 1, Math.floor((col + 1) * charW)));
        let sum = 0;
        let count = 0;
        for (let y = y0; y < y1; y += 2) {
          for (let x = x0; x < x1; x += 2) {
            sum += img[(y * widthPx + x) * 4 + 3];
            count++;
          }
        }
        grid[row][col] = count > 0 ? sum / (count * 255) : 0;
      }
    }
    return grid;
  }

  return {
    logoMask: renderPass(0),
    haloMask: renderPass(14),
  };
}

interface GridState {
  stageW: number;
  stageH: number;
  charW: number;
  cols: number;
  rows: number;
  logoMask: Float32Array[];
  haloMask: Float32Array[];
  cellSeeds: Float32Array[];
  logoConstructAt: Float32Array[];
  textResolveAt: Float32Array[];
}

export interface StageGenerationProps {
  stage: StageArtifactKey;
  theme: ThemeMode;
  /** When provided, smoothly morphs the ASCII logo field into this text before fading out. */
  targetText?: string | null;
  /** Called when the ASCII text has settled and the canvas begins fading out. */
  onCrossfadeStart?: () => void;
  /** Called once the crossfade transition completes and the overlay can unmount. */
  onMorphComplete?: () => void;
  className?: string;
}

export function StageGeneration({
  stage,
  theme,
  targetText = null,
  onCrossfadeStart,
  onMorphComplete,
  className,
}: StageGenerationProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const spinnerRef = useRef<HTMLSpanElement>(null);

  const [fadingOut, setFadingOut] = useState(false);

  const targetTextRef = useRef<string | null>(targetText);
  const targetLinesRef = useRef<string[]>([]);
  const morphStartRef = useRef<number | null>(null);
  const crossfadeTriggeredRef = useRef(false);
  const onCrossfadeStartRef = useRef(onCrossfadeStart);
  const onMorphCompleteRef = useRef(onMorphComplete);

  onCrossfadeStartRef.current = onCrossfadeStart;
  onMorphCompleteRef.current = onMorphComplete;

  useEffect(() => {
    targetTextRef.current = targetText;
    if (targetText !== null && targetText.length > 0) {
      targetLinesRef.current = targetText.replace(/\r\n/g, "\n").split("\n");
      if (morphStartRef.current === null) {
        morphStartRef.current = performance.now();
      }
    } else {
      targetLinesRef.current = [];
      morphStartRef.current = null;
      crossfadeTriggeredRef.current = false;
      setFadingOut(false);
    }
  }, [targetText]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas || typeof Path2D === "undefined") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let holdTimer: number | null = null;
    let finishTimer: number | null = null;
    let disposed = false;

    const [fgR, fgG, fgB] = resolveColorRgb(getComputedStyle(canvas).color, theme);
    const isDark = theme === "dark";

    const initGrid = (): GridState => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const stageW = Math.max(280, rect.width || 560);
      const stageH = Math.max(260, rect.height || 420);

      canvas.width = Math.round(stageW * dpr);
      canvas.height = Math.round(stageH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = FONT_SPEC;
      ctx.textBaseline = "top";

      const charW = ctx.measureText("M").width || 7.5;
      const cols = Math.max(36, Math.floor((stageW - PAD_X * 2) / charW));
      const rows = Math.max(14, Math.floor((stageH - PAD_Y * 2) / LINE_HEIGHT));

      const { logoMask, haloMask } = buildLogoMasks(cols, rows, charW, LINE_HEIGHT);

      const midR = rows * 0.48;
      const midC = cols * 0.5;
      const maxDist = Math.hypot(midR, midC * 0.58) || 1;

      const cellSeeds = Array.from({ length: rows }, () => new Float32Array(cols));
      const logoConstructAt = Array.from({ length: rows }, () => new Float32Array(cols));
      const textResolveAt = Array.from({ length: rows }, () => new Float32Array(cols));

      for (let r = 0; r < rows; r++) {
        const rNorm = r / Math.max(1, rows - 1);
        for (let c = 0; c < cols; c++) {
          const cNorm = c / Math.max(1, cols - 1);
          const seed = Math.random();
          cellSeeds[r][c] = seed;

          // Organic construction combining radial expansion + sweeping plane trajectory
          const distNorm = Math.hypot(r - midR, (c - midC) * 0.58) / maxDist;
          const sweepNorm = cNorm * 0.58 + (1 - rNorm) * 0.42;
          logoConstructAt[r][c] = clamp01(distNorm * 0.36 + sweepNorm * 0.36 + seed * 0.28);

          // Staggered organic morph timing across the entire panel
          textResolveAt[r][c] = 0.04 + Math.random() * 0.84;
        }
      }

      return {
        stageW,
        stageH,
        charW,
        cols,
        rows,
        logoMask,
        haloMask,
        cellSeeds,
        logoConstructAt,
        textResolveAt,
      };
    };

    let grid = initGrid();
    const startTime = performance.now();

    const sampleField = (r: number, c: number, t: number, logoPhase: number) => {
      const { cols, rows, cellSeeds, logoMask, haloMask, logoConstructAt } = grid;
      const seed = cellSeeds[r][c];
      const solid = logoMask[r][c];
      const halo = haloMask[r][c];

      // Aspect-corrected radial distance from logo center
      const nx = (c - cols * 0.5) / cols;
      const ny = (r - rows * 0.48) / rows;
      const dist = Math.hypot(nx * 1.15, ny);

      // Domain-warped silk waves + concentric harmonic ripples radiating from the logo
      const warp =
        Math.sin(c * 0.065 - r * 0.095 + t * 0.55) * 0.85 +
        Math.cos(c * 0.045 + r * 0.075 - t * 0.4) * 0.65;
      const silkA = Math.sin(c * 0.09 + r * 0.15 + warp - t * 1.15) * 0.5 + 0.5;
      const silkB = Math.cos(c * 0.07 - r * 0.11 - warp * 0.7 + t * 0.82) * 0.5 + 0.5;
      const ripple = Math.sin(dist * 18.0 - t * 1.85 + warp * 0.5) * 0.5 + 0.5;
      const fieldEnergy = silkA * 0.44 + silkB * 0.30 + ripple * 0.26;

      // Soft radial vignette so the ASCII field frames the stage gracefully
      const edgeDist = Math.hypot((c / cols - 0.5) * 1.9, (r / rows - 0.5) * 1.9);
      const vignette = 1 - smoothstep(0.72, 1.38, edgeDist) * 0.72;

      const drift = (t * 1.35 + seed * 11) % 1;
      const ambientIdx = Math.floor((fieldEnergy * 0.78 + drift * 0.22) * AMBIENT_GLYPHS.length);
      const ambientGlyph = AMBIENT_GLYPHS[Math.min(AMBIENT_GLYPHS.length - 1, Math.max(0, ambientIdx))];

      const bgDim = 1 - logoPhase * 0.34;
      const ambientBase = isDark ? 0.11 + fieldEnergy * 0.24 : 0.09 + fieldEnergy * 0.22;
      const ambientAlpha = ambientBase * bgDim * vignette;

      // Immediate staggered per-cell construction from t = 0
      const threshold = logoConstructAt[r][c] * 0.58;
      const cellBuild = smoothstep(threshold, threshold + 0.42, logoPhase);

      if (solid > 0.08 && cellBuild > 0.01) {
        // Dual diagonal specular sweep + crisp contour rim lift
        const sweepPrimary = Math.pow(Math.sin(c * 0.07 + r * 0.14 - t * 2.1) * 0.5 + 0.5, 2.4);
        const sweepSecondary = Math.pow(Math.cos(c * 0.05 - r * 0.1 + t * 1.35) * 0.5 + 0.5, 3.0);
        const rim = Math.sin(clamp01(solid) * Math.PI) * 0.16;
        const lum = clamp01(solid * (0.58 + sweepPrimary * 0.32 + sweepSecondary * 0.14) + rim);

        const logoIdx = Math.min(
          LOGO_GLYPHS.length - 1,
          Math.max(0, Math.floor((lum * 0.86 + silkA * 0.14) * LOGO_GLYPHS.length)),
        );
        const logoGlyph = cellBuild > 0.3 ? LOGO_GLYPHS[logoIdx] : ambientGlyph;
        const logoAlpha = (isDark ? 0.28 : 0.26) + lum * (isDark ? 0.72 : 0.70);
        const blendedAlpha = ambientAlpha + (logoAlpha - ambientAlpha) * cellBuild;
        return {
          glyph: logoGlyph,
          alpha: blendedAlpha,
          isBright: lum > 0.82 && cellBuild > 0.72,
        };
      }

      if (halo > 0.04 && cellBuild > 0.01) {
        const haloAlpha = Math.max(ambientAlpha, halo * (0.24 + ripple * 0.16) * cellBuild * vignette);
        return { glyph: ambientGlyph, alpha: haloAlpha, isBright: false };
      }

      return { glyph: ambientGlyph, alpha: ambientAlpha, isBright: false };
    };

    const drawFrame = (now: number, staticReducedMotion: boolean) => {
      const elapsed = now - startTime;
      const t = staticReducedMotion ? 1.8 : elapsed / 1000;

      if (spinnerRef.current && !staticReducedMotion) {
        spinnerRef.current.textContent = SPINNER_FRAMES[Math.floor(elapsed / 80) % SPINNER_FRAMES.length];
      }

      // Logo begins constructing immediately from frame 1 (t = 0)
      const logoPhase = staticReducedMotion
        ? 1
        : 0.08 + 0.92 * smoothstep(0, T_LOGO_CONSTRUCT_MS, elapsed);

      const morphStart = morphStartRef.current;
      const morphPhase =
        morphStart !== null && !staticReducedMotion
          ? smoothstep(0, T_MORPH_DURATION_MS, now - morphStart)
          : 0;

      const { stageW, stageH, charW, cols, rows, cellSeeds, textResolveAt } = grid;
      const lines = targetLinesRef.current;

      ctx.clearRect(0, 0, stageW, stageH);
      ctx.font = FONT_SPEC;
      ctx.textBaseline = "top";

      const morphWindow = 0.18;

      for (let r = 0; r < rows; r++) {
        const y = PAD_Y + r * LINE_HEIGHT;
        const line = r < lines.length ? lines[r] : "";
        const lineLen = line.length;

        for (let c = 0; c < cols; c++) {
          const x = PAD_X + c * charW;

          if (morphPhase <= 0.0001) {
            const cell = sampleField(r, c, t, logoPhase);
            if (cell.alpha > 0.012 && cell.glyph !== " ") {
              if (cell.isBright) {
                ctx.shadowColor = `rgba(${fgR}, ${fgG}, ${fgB}, ${isDark ? 0.36 : 0.18})`;
                ctx.shadowBlur = 7;
              }
              ctx.fillStyle = `rgba(${fgR}, ${fgG}, ${fgB}, ${cell.alpha.toFixed(3)})`;
              ctx.fillText(cell.glyph, x, y);
              if (cell.isBright) {
                ctx.shadowBlur = 0;
              }
            }
          } else {
            const hasTarget = c < lineLen && line[c] !== " ";
            const targetChar = hasTarget ? line[c] : " ";
            const startAt = textResolveAt[r][c] * (1 - morphWindow);
            const localP = smoothstep(startAt, startAt + morphWindow, morphPhase);

            if (localP <= 0.001) {
              const cell = sampleField(r, c, t, 1);
              if (cell.alpha > 0.012 && cell.glyph !== " ") {
                ctx.fillStyle = `rgba(${fgR}, ${fgG}, ${fgB}, ${cell.alpha.toFixed(3)})`;
                ctx.fillText(cell.glyph, x, y);
              }
            } else if (localP >= 0.999) {
              if (hasTarget) {
                ctx.fillStyle = `rgba(${fgR}, ${fgG}, ${fgB}, ${isDark ? 0.92 : 0.88})`;
                ctx.fillText(targetChar, x, y);
              }
            } else {
              const cell = sampleField(r, c, t, 1);
              if (!hasTarget) {
                const fadeAlpha = cell.alpha * (1 - localP);
                if (fadeAlpha > 0.012 && cell.glyph !== " ") {
                  const fadeGlyph = localP > 0.65 ? "·" : cell.glyph;
                  ctx.fillStyle = `rgba(${fgR}, ${fgG}, ${fgB}, ${fadeAlpha.toFixed(3)})`;
                  ctx.fillText(fadeGlyph, x, y);
                }
              } else {
                const bloom = Math.sin(localP * Math.PI);
                const alpha = Math.min(1, cell.alpha * (1 - localP) + 0.92 * localP + bloom * 0.12);
                let drawChar = targetChar;
                if (localP < 0.45) {
                  const idx = Math.floor(cellSeeds[r][c] * 10 + localP * 5) % MORPH_GLYPHS.length;
                  drawChar = MORPH_GLYPHS[idx];
                }
                ctx.fillStyle = `rgba(${fgR}, ${fgG}, ${fgB}, ${alpha.toFixed(3)})`;
                ctx.fillText(drawChar, x, y);
              }
            }
          }
        }
      }

      if (morphStart !== null && morphPhase >= 1 && !crossfadeTriggeredRef.current) {
        crossfadeTriggeredRef.current = true;
        holdTimer = window.setTimeout(() => {
          if (disposed) return;
          setFadingOut(true);
          onCrossfadeStartRef.current?.();
          finishTimer = window.setTimeout(() => {
            if (!disposed) onMorphCompleteRef.current?.();
          }, T_CROSSFADE_MS);
        }, T_HOLD_TEXT_MS);
        return false;
      }

      return true;
    };

    const motionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

    const tick = (now: number) => {
      if (disposed) return;
      if (motionQuery?.matches) {
        if (targetTextRef.current !== null && !crossfadeTriggeredRef.current) {
          crossfadeTriggeredRef.current = true;
          onCrossfadeStartRef.current?.();
          onMorphCompleteRef.current?.();
          return;
        }
        drawFrame(now, true);
        return;
      }
      const shouldContinue = drawFrame(now, false);
      if (shouldContinue) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const startLoop = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(tick);
    };

    const handleResize = () => {
      if (!disposed && !crossfadeTriggeredRef.current) {
        grid = initGrid();
        if (motionQuery?.matches) {
          drawFrame(performance.now(), true);
        }
      }
    };

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(handleResize) : null;
    resizeObserver?.observe(container);
    motionQuery?.addEventListener("change", startLoop);

    // Re-measure once JetBrains Mono finishes loading so character metrics stay exact.
    if (typeof document !== "undefined" && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!disposed && !crossfadeTriggeredRef.current) {
          grid = initGrid();
        }
      });
    }

    startLoop();

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      if (holdTimer !== null) clearTimeout(holdTimer);
      if (finishTimer !== null) clearTimeout(finishTimer);
      resizeObserver?.disconnect();
      motionQuery?.removeEventListener("change", startLoop);
    };
  }, [theme]);

  const label = stageArtifactLabels[stage];
  const isMorphing = targetText !== null && targetText.length > 0;

  return (
    <div
      ref={containerRef}
      role="status"
      aria-live="polite"
      className={cx(
        "stage-enter relative flex h-full min-h-[300px] w-full flex-1 flex-col overflow-hidden bg-background-primary-default select-none",
        className,
      )}
    >
      <canvas
        aria-hidden="true"
        ref={canvasRef}
        className={cx(
          "block h-full w-full text-text-primary transition-[opacity,filter] duration-700 ease-out",
          fadingOut ? "opacity-0 blur-[2px]" : "opacity-100 blur-0",
        )}
      />
      <div
        className={cx(
          "pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4 transition-opacity duration-500",
          fadingOut ? "opacity-0" : "opacity-100",
        )}
      >
        <div className="inline-flex items-center gap-2 rounded-full border border-separator-border bg-background-primary-default/85 px-3 py-1 text-caption-1-medium text-text-secondary backdrop-blur-sm">
          <span ref={spinnerRef} aria-hidden="true" className="font-mono text-text-primary">
            ⠋
          </span>
          <span>{isMorphing ? `Rendering ${label}…` : `Generating ${label}…`}</span>
        </div>
      </div>
    </div>
  );
}

type RevealPhase = "idle" | "generating" | "morphing" | "crossfading";

export interface StageArtifactRevealProps {
  stage: StageArtifactKey;
  theme: ThemeMode;
  /** Resets transition state when switching work item or stage tab. */
  visitKey: string;
  /** True while an active stage agent session is generating this stage. */
  generating: boolean;
  /** True when artifact content is ready to render. */
  hasContent: boolean;
  /** Plain text / markdown content to morph into when generation finishes. */
  targetText: string;
  /** Rendered when !hasContent and not generating (loading, error, or empty CTA). */
  emptyFallback: ReactNode;
  /** Rendered artifact view once content is present. */
  children: ReactNode;
  /** Classes applied to the outer stage pane container. */
  className?: string;
  /** Classes applied to the scrollable content layer when rendering children. */
  contentClassName?: string;
}

export function StageArtifactReveal({
  stage,
  theme,
  visitKey,
  generating,
  hasContent,
  targetText,
  emptyFallback,
  children,
  className,
  contentClassName,
}: StageArtifactRevealProps) {
  const [phase, setPhase] = useState<RevealPhase>("idle");
  const [morphText, setMorphText] = useState<string>("");
  const prevVisitKeyRef = useRef(visitKey);

  // Reset cleanly whenever the user switches work item or tab.
  if (prevVisitKeyRef.current !== visitKey) {
    prevVisitKeyRef.current = visitKey;
    if (phase !== "idle") {
      setPhase("idle");
      setMorphText("");
    }
  }

  useEffect(() => {
    if (!hasContent && generating) {
      if (phase !== "generating") {
        setPhase("generating");
        setMorphText("");
      }
      return;
    }

    if (hasContent && phase === "generating") {
      const reducedMotion =
        typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reducedMotion || !targetText.trim()) {
        setPhase("idle");
        setMorphText("");
      } else {
        setMorphText(targetText);
        setPhase("morphing");
      }
      return;
    }

    if (!hasContent && !generating && phase !== "idle") {
      setPhase("idle");
      setMorphText("");
    }
  }, [generating, hasContent, phase, targetText]);

  const handleCrossfadeStart = useCallback(() => {
    setPhase("crossfading");
  }, []);

  const handleMorphComplete = useCallback(() => {
    setPhase("idle");
    setMorphText("");
  }, []);

  const showOverlay = phase === "generating" || phase === "morphing" || phase === "crossfading";
  const overlayActive = showOverlay || (!hasContent && generating);

  if (!overlayActive) {
    return (
      <div className={cx("stage-pane flex-1 min-h-0 overflow-y-auto", contentClassName, className)}>
        {hasContent ? children : emptyFallback}
      </div>
    );
  }

  const contentVisible = hasContent && phase === "crossfading";

  return (
    <div className={cx("relative flex flex-1 min-h-0 flex-col overflow-hidden", className)}>
      <div
        className={cx(
          "flex-1 min-h-0 overflow-y-auto transition-[opacity,transform,filter] duration-700 ease-out",
          contentClassName,
          contentVisible
            ? "pointer-events-auto translate-y-0 opacity-100 blur-0"
            : "pointer-events-none translate-y-1 opacity-0 blur-[3px]",
        )}
      >
        {hasContent ? children : null}
      </div>
      <div className="pointer-events-none absolute inset-0 z-10">
        <StageGeneration
          stage={stage}
          theme={theme}
          targetText={phase === "morphing" || phase === "crossfading" ? morphText : null}
          onCrossfadeStart={handleCrossfadeStart}
          onMorphComplete={handleMorphComplete}
        />
      </div>
    </div>
  );
}
