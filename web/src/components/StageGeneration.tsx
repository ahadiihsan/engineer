import { useEffect, useRef } from "react";
import type { ThemeMode } from "@/components/application/theme/theme-toggle";

const artifacts = {
  triage: "brief",
  brief: "brief",
  spec: "specification",
  design: "design",
  tickets: "tasks",
  verification: "verification report",
};

export function StageGeneration({ stage, theme }: { stage: keyof typeof artifacts; theme: ThemeMode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || typeof Path2D === "undefined") return;
    const out = canvas.getContext("2d");
    if (!out) return;
    const mask = document.createElement("canvas");
    mask.width = mask.height = 200;
    const ctx = mask.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    // Sample the supplied logo mask once to give each sphere particle a destination.
    const shape = new Path2D(
      "M74 464 A296 296 0 0 1 626 244 L496 254 A174 174 0 0 0 176 321 L758 264 Q791 264 766 304 L644 419 Q634 430 613 433 L553 443 Q540 444 547 419 L570 344 L74 464 Z M88 492 L203 446 A174 174 0 0 0 477 464 L624 464 A296 296 0 0 1 88 492Z",
    );
    const { sin, cos, sqrt, PI } = Math,
      tau = 2 * PI;
    ctx.scale(0.25, 0.25);
    ctx.fill(shape);
    const pixels = ctx.getImageData(0, 0, 200, 200).data;
    const targets: [number, number][] = [];
    for (let y = 0; y < 200; y += 4)
      for (let x = 0; x < 200; x += 3)
        if (pixels[(200 * y + x) * 4 + 3] > 128) targets.push([(x * 4 - 413) * 0.91, (y * 4 - 352) * 0.91]);
    const points = targets.map((_, i) => {
      const y = (2 * (i + 0.5)) / targets.length - 1;
      return [y, sqrt(1 - y * y), i * 2.39996323];
    });
    const clamp = (x: number) => Math.min(1, Math.max(0, x));
    const glyphs = "..:;+x*oX#%@";
    out.textAlign = "center";
    out.textBaseline = "middle";
    out.fillStyle = getComputedStyle(canvas).color;
    out.font = "bold 17px monospace";
    const draw = (t: number) => {
      out.clearRect(0, 0, 800, 800);
      const k = clamp((cos(t) - 0.15) * 1.65),
        m = k * k * (3 - 2 * k);
      const tilt = 0.34 * sin(2 * t),
        ct = cos(tilt),
        st = sin(tilt);
      const radius = 293 + 17 * sin(3 * t) + 7 * cos(5 * t);
      const cloud = points.map(([h, r, phase], i) => {
        const a = phase + t + 1.4 * sin(3 * h + 2 * t);
        const x = r * cos(a),
          z = r * sin(a);
        const wave = sin(8 * h + 3 * t + 2 * x) + 0.65 * cos(6 * x - 4 * z - 2 * t);
        const d = radius + 23 * wave + 14 * sin(5 * z + 3 * x + t);
        const [tx, ty] = targets[i];
        const u = d * x,
          v = d * (h * ct - z * st),
          depth = h * st + z * ct;
        const glow = 0.5 + 0.5 * cos(10 * h + 3 * t + 3 * x + 2 * z);
        const light = clamp(0.29 + 0.36 * depth + 0.36 * glow + 0.12 * wave);
        const shine = 0.76 + 0.19 * cos(tx * 0.017 + ty * 0.01 - 4 * t);
        return [
          400 + u * (1 - m) + m * (tx + ty * 0.06 * sin(3 * t)),
          400 + v * (1 - m) + m * (ty + 8 * sin(t * 3 + tx * 0.009)),
          depth,
          light * (1 - m) + shine * m,
        ];
      });
      cloud.sort((a, b) => a[2] - b[2]);
      for (const [x, y, , l] of cloud) {
        out.globalAlpha = 0.09 + 0.91 * l;
        out.fillText(glyphs[Math.round(l * 11)], x, y);
      }
    };
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const start = performance.now();
    let last = -100,
      id = 0;
    const tick = (now: number) => {
      if (motion.matches) {
        draw(0);
        return;
      }
      if (now - last >= 32) {
        draw(PI + ((now - start) * tau) / 5600);
        last = now;
      }
      id = requestAnimationFrame(tick);
    };
    const restart = () => {
      cancelAnimationFrame(id);
      tick(performance.now());
    };
    motion.addEventListener("change", restart);

    restart();
    return () => {
      cancelAnimationFrame(id);
      motion.removeEventListener("change", restart);
    };
  }, [theme]);

  return (
    <div
      role="status"
      className="stage-enter mx-auto flex w-full max-w-xs flex-col items-center gap-4 px-4 py-8 text-center text-body-medium text-text-secondary"
    >
      <canvas
        aria-hidden="true"
        ref={ref}
        width={800}
        height={800}
        className="block h-auto w-full text-text-primary"
      />
      Generating {artifacts[stage]}…
    </div>
  );
}
