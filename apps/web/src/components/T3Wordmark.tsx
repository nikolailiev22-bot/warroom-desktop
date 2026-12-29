/* oxlint-disable shadcn/no-raw-colors -- WarRoom SVG emblem uses fixed brand hex accents */
import type { SVGProps } from "react";

/** WarRoom tactical geometric wordmark for the sidebar header. */
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      viewBox="0 0 148 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="WarRoom"
    >
      <rect
        x="1"
        y="3"
        width="26"
        height="26"
        rx="7"
        fill="currentColor"
        fillOpacity="0.12"
        stroke="currentColor"
        strokeOpacity="0.45"
        strokeWidth="1.4"
      />
      <path
        d="M7.5 10.5L10.8 21.5L14 13.5L17.2 21.5L20.5 10.5"
        stroke="#38BDF8"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="7.5" cy="10.5" r="1.6" fill="#A78BFA" />
      <circle cx="14" cy="13.5" r="1.6" fill="#38BDF8" />
      <circle cx="20.5" cy="10.5" r="1.6" fill="#A78BFA" />
      <text
        x="35"
        y="21.5"
        fill="currentColor"
        fontFamily="system-ui, -apple-system, Segoe UI, Inter, sans-serif"
        fontSize="16.5"
        fontWeight="700"
        letterSpacing="-0.02em"
      >
        WarRoom
      </text>
    </svg>
  );
}
