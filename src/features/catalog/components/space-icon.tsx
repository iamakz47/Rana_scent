import type { ComponentType, SVGProps } from "react";
import { BathIcon, BedIcon, BriefcaseIcon, CarIcon, DoorIcon, HallIcon, MajlisIcon, SofaIcon } from "@/components/ui/icons";
import type { Space } from "../types";

// One icon per recommended-space identifier (shared by the storefront and
// the product editor).
export const spaceIcons: Record<Space, ComponentType<SVGProps<SVGSVGElement> & { size?: number }>> = {
  hall: HallIcon,
  living: SofaIcon,
  office: BriefcaseIcon,
  bathroom: BathIcon,
  small_room: DoorIcon,
  bedroom: BedIcon,
  majlis: MajlisIcon,
  car: CarIcon,
};
