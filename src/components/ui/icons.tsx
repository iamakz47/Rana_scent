import type { SVGProps } from "react";

// Hairline icon set drawn on a 24px grid at 1.5px stroke.
type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Icon({ size = 22, children, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export const UserIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="8.5" r="3.75" />
    <path d="M4.75 20c.9-3.6 3.8-5.75 7.25-5.75s6.35 2.15 7.25 5.75" />
  </Icon>
);

export const SearchIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m20 20-4.2-4.2" />
  </Icon>
);

export const BagIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 8h14l-1.2 11.2a1.5 1.5 0 0 1-1.5 1.3H7.7a1.5 1.5 0 0 1-1.5-1.3L5 8Z" />
    <path d="M9 8V6.5a3 3 0 0 1 6 0V8" />
  </Icon>
);

export const HeartIcon = ({ filled, ...p }: IconProps & { filled?: boolean }) => (
  <Icon {...p} fill={filled ? "currentColor" : "none"}>
    <path d="M12 20s-7.5-4.4-7.5-10.1A4.4 4.4 0 0 1 12 7.3a4.4 4.4 0 0 1 7.5 2.6C19.5 15.6 12 20 12 20Z" />
  </Icon>
);

export const MenuIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 8h16M4 16h11" />
  </Icon>
);

export const CloseIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m6 6 12 12M18 6 6 18" />
  </Icon>
);

export const PlusIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);

export const MinusIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 12h14" />
  </Icon>
);

export const FilterIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="10" cy="17" r="2" />
  </Icon>
);

export const ChevronIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m9 6 6 6-6 6" />
  </Icon>
);

export const CheckIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Icon>
);

export const PauseIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9 6v12M15 6v12" />
  </Icon>
);

export const PlayIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
  </Icon>
);

// Recommended-space icons (diffuser product page and editor).
export const HallIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 11V8.5A2.5 2.5 0 0 1 8.5 6h7A2.5 2.5 0 0 1 18 8.5V11" />
    <path d="M4.5 11.5A1.5 1.5 0 0 1 6 13v1.5h12V13a1.5 1.5 0 1 1 1.5 1.5V17h-15v-2.5A1.5 1.5 0 0 1 4.5 11.5Z" />
    <path d="M6 17v2M18 17v2" />
  </Icon>
);

export const SofaIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 10V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v2" />
    <path d="M3.5 12a1.5 1.5 0 0 1 3 0v1.5h11V12a1.5 1.5 0 0 1 3 0v4.5h-17Z" />
    <path d="M5.5 16.5V18.5M18.5 16.5V18.5M12 6v7.5" />
  </Icon>
);

export const BriefcaseIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3.5" y="7.5" width="17" height="12" rx="2" />
    <path d="M9 7.5V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v1.5M3.5 12.5h17M11 12.5v1.5h2v-1.5" />
  </Icon>
);

export const BathIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 12h17v2.5a4 4 0 0 1-4 4h-9a4 4 0 0 1-4-4Z" />
    <path d="M6 12V6.5a2 2 0 0 1 3.7-1.05M8.5 7.5l2-1.5M7 18.5l-1 1.5M17 18.5l1 1.5" />
  </Icon>
);

export const DoorIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.5 20.5V5a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 17.5 5v15.5M4 20.5h16" />
    <path d="M14.5 12.5v.01" />
  </Icon>
);

export const BedIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 18.5V6M3.5 13.5h17v5M20.5 13.5v-2a3 3 0 0 0-3-3h-6v5" />
    <circle cx="7.5" cy="10.5" r="1.75" />
  </Icon>
);

export const MajlisIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 17.5v-5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v5Z" />
    <path d="M3.5 14.5h17M7 10.5V8.5a1.5 1.5 0 0 1 3 0v2M14 10.5V8.5a1.5 1.5 0 0 1 3 0v2M5 17.5v2M19 17.5v2" />
  </Icon>
);

export const CarIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4.5 16.5v-4l1.8-4.4A2 2 0 0 1 8.2 6.8h7.6a2 2 0 0 1 1.9 1.3l1.8 4.4v4Z" />
    <path d="M4.5 12.5h15M6 16.5v2M18 16.5v2" />
    <circle cx="8" cy="14.5" r=".6" />
    <circle cx="16" cy="14.5" r=".6" />
  </Icon>
);

export const TruckIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 6.5h10v10h-10zM13.5 9.5h3.6l3.4 3.6v3.4h-7" />
    <circle cx="7" cy="17.5" r="1.75" />
    <circle cx="17" cy="17.5" r="1.75" />
  </Icon>
);
