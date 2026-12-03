import type { DrawingLine } from "../pages/trading/constants.ts";

// Explicit factory values for new drawings. Older saved drawings keep their
// legacy missing-field semantics; per-tool saved defaults override these.
const PROFILE_DEFAULTS = {
  profileRowLayout: "rows",
  profileRows: 24,
  profileVolumeMode: "upDown",
  profileValueArea: 70,
  profileShowHistogram: true,
  profileShowValues: false,
  profileValuesColor: "#787b86",
  profileWidth: 0.3,
  profilePlacement: "left",
  profileUpColor: "#2962ff80",
  profileDownColor: "#ff980080",
  profileVaUpColor: "#2962ffd9",
  profileVaDownColor: "#ff9800d9",
  profileShowVah: true,
  profileVahColor: "#2962ff",
  profileVahWidth: 1,
  profileVahLineStyle: "solid",
  profileShowVal: true,
  profileValColor: "#2962ff",
  profileValWidth: 1,
  profileValLineStyle: "solid",
  profileShowPoc: true,
  profilePocColor: "#f23645",
  profilePocWidth: 2,
  profilePocLineStyle: "solid",
  profileExtendPocRight: false,
  profileShowDevelopingPoc: false,
  profileDevelopingPocColor: "#f23645",
  profileDevelopingPocWidth: 1,
  profileDevelopingPocLineStyle: "solid",
  profileShowDevelopingVa: false,
  profileDevelopingVaColor: "#2962ff",
  profileDevelopingVaWidth: 1,
  profileDevelopingVaLineStyle: "solid",
  profileShowBox: true,
  profileBoxColor: "#2962ff",
  profileBoxOpacity: 0.08,
} satisfies Partial<DrawingLine>;

export function profileFactoryDefaults(type: "frvp" | "avp"): Partial<DrawingLine> {
  return { ...PROFILE_DEFAULTS, ...(type === "frvp" ? { profileExtendRight: false } : { profileShowPriceScaleLabels: true }) };
}
