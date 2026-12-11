import { MARK } from "../fork/brand";

/** The app's mark in one colour (MARK, src/fork/brand.ts), in the text colour. */
export function CrestMark({ size, className, viewBox = "0 0 1024 1024" }: { size: number; className?: string; viewBox?: string }) {
  return (
    <svg width={size} height={size} viewBox={viewBox} className={className} aria-hidden fill="currentColor">
      {MARK.map(([x, y, width, height, rx]) => (
        <rect key={`${x},${y}`} x={x} y={y} width={width} height={height} rx={rx} />
      ))}
    </svg>
  );
}
