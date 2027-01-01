// Website switches the admin controls at /admin/settings. Pure — used by both
// the browser and the server. The switches store what is OFF, so a choice added
// to the code later is on until the admin turns it off.

export const ORDER_OPTIONS = {
  layers: ["1", "2", "4", "6", "8"],
  finish: ["HASL (Lead-free)", "Leaded HASL", "ENIG", "OSP", "Immersion Silver", "Hard Gold"],
  color: ["Green", "Black", "Blue", "Red", "White", "Yellow"],
  copper: ["1 oz", "2 oz", "3 oz"],
  thickness: ["0.8mm", "1.0mm", "1.2mm", "1.6mm", "2.0mm"],
} as const

export type OptionKey = keyof typeof ORDER_OPTIONS
export const OPTION_KEYS = Object.keys(ORDER_OPTIONS) as OptionKey[]

export const OPTION_LABELS: Record<OptionKey, string> = {
  layers: "Layers",
  finish: "Surface finish",
  color: "Solder mask colour",
  copper: "Copper weight",
  thickness: "Board thickness",
}

export const FEATURES = [
  { key: "express", label: "Express manufacturing" },
  { key: "panelized", label: "Panelized delivery" },
  { key: "onlinePayment", label: "Online payment (PCB orders and shop)" },
] as const

export type FeatureKey = (typeof FEATURES)[number]["key"]

export interface SiteSettings {
  disabled: Record<OptionKey, string[]>
  features: Record<FeatureKey, boolean>
}

export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  disabled: { layers: ["4", "6", "8"], finish: [], color: [], copper: [], thickness: [] },
  features: { express: true, panelized: true, onlinePayment: true },
}

// Fills anything missing or malformed from the defaults.
export function parseSiteSettings(raw: unknown): SiteSettings {
  const data = (raw ?? {}) as { disabled?: Record<string, unknown>; features?: Record<string, unknown> }
  const disabled = {} as SiteSettings["disabled"]
  for (const key of OPTION_KEYS) {
    const value = data.disabled?.[key]
    const all: readonly string[] = ORDER_OPTIONS[key]
    disabled[key] = Array.isArray(value) ? all.filter((o) => value.includes(o)) : DEFAULT_SITE_SETTINGS.disabled[key]
  }
  const features = { ...DEFAULT_SITE_SETTINGS.features }
  for (const { key } of FEATURES) {
    const value = data.features?.[key]
    if (typeof value === "boolean") features[key] = value
  }
  return { disabled, features }
}

export function enabledOptions(settings: SiteSettings, key: OptionKey): string[] {
  const all: readonly string[] = ORDER_OPTIONS[key]
  return all.filter((o) => !settings.disabled[key].includes(o))
}

// "1–8 layers" when the list has no gaps, otherwise "1, 2, 6 layers".
export function layerText(settings: SiteSettings): string {
  const all: readonly string[] = ORDER_OPTIONS.layers
  const on = enabledOptions(settings, "layers")
  const start = all.indexOf(on[0])
  const unbroken = on.every((o, i) => all[start + i] === o)
  if (on.length === 1) return `${on[0]} ${on[0] === "1" ? "layer" : "layers"}`
  return `${unbroken ? `${on[0]}–${on[on.length - 1]}` : on.join(", ")} layers`
}
