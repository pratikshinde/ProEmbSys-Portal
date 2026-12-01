/**
 * Gerber Export Manager
 * Generates a ZIP file containing panelized Gerber files for all layers.
 */

import JSZip from 'jszip'
import { saveAs } from 'file-saver'
import { GerberLayer } from './gerber-parser'
import {
  PanelResult,
  PanelConfig,
  PanelInfo,
  OutputFormat,
  DEFAULT_OUTPUT_FORMAT,
  autoDetectIntegerDigits,
  generatePanelOutlineGerber,
  generateMergedPanelizedGerber,
  generateFSCommand,
  generateMOCommand,
  generateGUnitCode,
  formatCoordinate,
  formatDrillCoordinate,
  generateDrillFormatHeader,
  resolveExportDrillFormat,
  emitExcellonToolBlock,
  BaseOffset,
  isRectangularOutline,
  formatPanelDate,
  resolveDesignGeometry,
  type DrillFormatConfig,
  type GerberExportContributor,
} from './panelization-engine'
import { collectMouseBiteHoles, type RoutingResult } from './routing/types'
import { generateRouteGerber } from './routing/emit-gerber'
import { generateVScoreGerber } from './vscore/emit-gerber'
import { generateRoutFile, generateMouseBiteDrill } from './routing/emit-excellon'
import type { GcodeFile } from './routing/gcode'
import type { PanelArrayResult } from './panel-array'
import type { FilmConfig, FilmPolarity } from './film-types'
import type { AoiGeneratedFile } from './aoi/types'
import { resolveSlotDrillSettings, slotDrillPoints } from './drill-slots'
import { zipArtifacts, type CamArtifact } from './share/artifacts'
import { buildFilmManifest, renderFilmReadme, type FilmManifest } from './share/manifest'

export interface LayerFile {
  name: string
  fileName: string
  content: string // raw Gerber content
  parsedLayer: GerberLayer | null
  type: 'copper' | 'mask' | 'silk' | 'outline' | 'paste' | 'drill' | 'fab' | 'other'
  side?: 'top' | 'bottom' | 'none'
  /** Which design this layer belongs to. Defaults to a single shared value
   *  for every existing caller that doesn't pass one (see the fallback in
   *  `exportPanelizedGerbers`), so a caller that has never heard of designs
   *  still exports exactly as before. */
  designId?: string
}

// Moved to sanitize-filename.ts so src/lib/share/manifest.ts (which builds
// filenames for the film/drill/test bundles) can use the exact same rules
// without an import cycle back through this file. Re-exported here so every
// existing import site (store.ts, and this file's own internal use below)
// is unaffected — store.ts's own doc comment on why filename rules must
// match across generateGcodeFilesAction/generateStencilFilesAction/
// generatePanelArrayFilesAction still applies unchanged.
export { sanitizeForFilename, sanitizeVersionForFilename } from './sanitize-filename'
import { sanitizeForFilename, sanitizeVersionForFilename } from './sanitize-filename'

/**
 * Generate a descriptive layer name based on type and side.
 * This ensures exported Gerber files have readable names instead of standard abbreviations.
 *
 * Exported so the film-export UI (film-export-card.tsx) can build its
 * per-layer row list using the exact same names this file will use for the
 * actual output — a locally-reimplemented naming scheme would drift.
 */
export function generateDescriptiveLayerName(layerFile: LayerFile): string {
  const { type, side, name } = layerFile

  if (type === 'copper') {
    if (side === 'top') return 'Top_Copper'
    if (side === 'bottom') return 'Bottom_Copper'
    return 'Copper'
  } else if (type === 'mask') {
    if (side === 'top') return 'Top_Mask'
    if (side === 'bottom') return 'Bottom_Mask'
    return 'Mask'
  } else if (type === 'silk') {
    if (side === 'top') return 'Top_Silk'
    if (side === 'bottom') return 'Bottom_Silk'
    return 'Silk'
  } else if (type === 'paste') {
    if (side === 'top') return 'Top_Paste'
    if (side === 'bottom') return 'Bottom_Paste'
    return 'Paste'
  } else if (type === 'fab') {
    return 'Fab'
  } else if (type === 'drill') {
    return 'Drill'
  } else if (type === 'outline') {
    return 'Outline'
  }

  // Fallback to original name for 'other' types
  return name
}

/** One layer's already-panelized Gerber text, ready for film rendering. */
export interface FilmRenderRequest {
  descriptiveName: string
  content: string
  polarity: FilmPolarity
}

export interface FilmRenderedFile {
  descriptiveName: string
  bytes: Uint8Array | null
  warnings: string[]
}

/**
 * Renders a batch of film PDFs. Deliberately an injected callback rather
 * than an import of the worker module: this file is a pure lib (no
 * worker/DOM dependency anywhere else in it — a client component supplies
 * this, typically `renderFilmPdfs` from gerber-svg.ts, whose real signature
 * structurally matches this exactly so no adapter wrapper is needed at the
 * call site.
 */
export interface FilmRenderer {
  (input: {
    layers: FilmRenderRequest[]
    panelWidthMm: number
    panelHeightMm: number
    marginMm: number
  }): Promise<{ files: FilmRenderedFile[] }>
}

/**
 * Every layer belongs to a design — callers that have never heard of
 * designs (or a single-design panel) get one synthetic id, so every
 * computation here (which is always PER-DESIGN) reduces to exactly a single
 * global computation in that case.
 *
 * Computes a UNIFORM base offset PER DESIGN from the layer that sizes that
 * design — explicit 'outline' first, else the largest visible layer. All of
 * one design's layers must use that SAME offset so they align perfectly in
 * the panel; a different design has its own unrelated native-coordinate
 * origin and must never share another design's offset. Shared with
 * `computePanelResult`/`generateGcodeFilesAction`/
 * `generatePanelArrayFilesAction` via `resolveDesignGeometry` so all four
 * agree — see that function's own docs.
 *
 * Also computes per-design L-shape-mark eligibility — a rectangular design
 * sharing a merged file with a non-rectangular one must not lose its own
 * marks, so this is never a single panel-wide flag (see the D-code/macro
 * remap section in CLAUDE.md).
 *
 * Extracted out of `buildPanelArtifacts` so `buildPanelizedCopperSources`
 * (the AOI reference generator's panelized-content builder) can reuse the
 * EXACT same per-design offset/config a real export produces, rather than
 * risk a second, independently-derived copy drifting from it — an AOI
 * reference computed against the wrong offset or the wrong L-shape-mark
 * eligibility would silently disagree with the board that's actually
 * fabricated, defeating the whole point of an inspection reference.
 */
export function computeDesignOffsetsAndConfigs(
  layers: LayerFile[],
  config: PanelConfig
): {
  layersWithDesignId: (LayerFile & { designId: string })[]
  designIds: string[]
  baseOffsetByDesign: Map<string, BaseOffset>
  effectiveConfigByDesign: Map<string, PanelConfig>
} {
  const layersWithDesignId = layers.map(l => ({ ...l, designId: l.designId ?? '__default__' }))
  const designIds = [...new Set(layersWithDesignId.map(l => l.designId))]

  const baseOffsetByDesign = new Map<string, BaseOffset>()
  const effectiveConfigByDesign = new Map<string, PanelConfig>()
  for (const designId of designIds) {
    const designLayers = layersWithDesignId.filter(l => l.designId === designId)
    const geometry = resolveDesignGeometry(designLayers)
    if (geometry) {
      baseOffsetByDesign.set(designId, geometry.datum)
      console.log(`[Export] Design "${designId}" base offset from ${geometry.fromFallback ? 'largest-area fallback layer' : 'outline'}: (${geometry.datum.x.toFixed(3)}, ${geometry.datum.y.toFixed(3)})`)
    } else {
      console.warn(`[Export] Design "${designId}" has no layer with usable bounds — its layers will use their own bounds for offset (may cause misalignment)`)
    }

    const outlineLayer = designLayers.find(l => l.type === 'outline' && l.parsedLayer?.bounds)
    let outlineIsRectangular = false
    if (config.enableLShapeMarks && outlineLayer?.parsedLayer) {
      outlineIsRectangular = isRectangularOutline(outlineLayer.parsedLayer)
      if (!outlineIsRectangular) {
        console.warn(`[Export] Design "${designId}" outline is not rectangular — skipping its L-shape marks`)
      }
    }
    effectiveConfigByDesign.set(designId, outlineIsRectangular ? config : { ...config, enableLShapeMarks: false })
  }

  return { layersWithDesignId, designIds, baseOffsetByDesign, effectiveConfigByDesign }
}

/**
 * The panelized Top_Copper / Bottom_Copper Gerber text for a computed
 * panel — the AOI reference generator's equivalent of `filmSources` inside
 * `buildPanelArtifacts`. Deliberately its own small function rather than a
 * full `buildPanelArtifacts` call: AOI only ever needs these two merge
 * groups, and running the whole export (drill, routing, README, every other
 * layer) for a raster that only reads two of the results would be wasted
 * work on every "Generate" click. Reuses `computeDesignOffsetsAndConfigs`
 * so the offset/L-shape-mark-eligibility computation can never disagree
 * with what a real export produces — an AOI reference built from a
 * different offset would silently fail to match the fabricated board.
 *
 * Auto-upgrades `outputFormat`'s integer digits exactly like
 * `buildPanelArtifacts` does, for the same reason (coordinate truncation on
 * an unusually large panel).
 */
export function buildPanelizedCopperSources(
  layers: LayerFile[],
  panel: PanelResult,
  config: PanelConfig,
  outputFormat?: OutputFormat
): { top: string | null; bottom: string | null; warnings: string[] } {
  const warnings: string[] = []
  const fmt: OutputFormat = { ...(outputFormat || DEFAULT_OUTPUT_FORMAT) }
  const neededDigits = autoDetectIntegerDigits(panel.panelWidth, panel.panelHeight, fmt.unit)
  if (fmt.integerDigits < neededDigits) fmt.integerDigits = neededDigits

  const { layersWithDesignId, designIds, baseOffsetByDesign, effectiveConfigByDesign } =
    computeDesignOffsetsAndConfigs(layers, config)
  const designOrder = panel.designs.length > 0 ? panel.designs.map(d => d.designId) : designIds
  for (const id of designIds) if (!designOrder.includes(id)) designOrder.push(id)

  const buildSide = (side: 'top' | 'bottom'): string | null => {
    const sideLayers = layersWithDesignId.filter(l => l.type === 'copper' && l.side === side)
    if (sideLayers.length === 0) return null

    const contributors: GerberExportContributor[] = []
    for (const designId of designOrder) {
      const layerFile = sideLayers.find(l => l.designId === designId)
      if (!layerFile?.parsedLayer) continue
      const placements = panel.placements.filter(p => p.designId === designId)
      if (placements.length === 0) continue
      const baseOffset = baseOffsetByDesign.get(designId)
      if (!baseOffset) continue
      const effectiveConfig = effectiveConfigByDesign.get(designId) ?? config
      contributors.push({ parsedLayer: layerFile.parsedLayer, rawContent: layerFile.content, baseOffset, placements, effectiveConfig })
    }
    if (contributors.length === 0) return null

    const groupWarnings: string[] = []
    const panelized = generateMergedPanelizedGerber(contributors, panel, config, fmt, 'copper', side, groupWarnings)
    for (const w of groupWarnings) warnings.push(`${side === 'top' ? 'Top_Copper' : 'Bottom_Copper'}: ${w}`)
    return panelized
  }

  return { top: buildSide('top'), bottom: buildSide('bottom'), warnings }
}

/**
 * Export all panelized Gerber files as a ZIP download.
 */
/**
 * Builds the full role-tagged artifact list for a panel — every Gerber,
 * drill, route, film, and README file this panel can produce — WITHOUT
 * zipping or downloading anything. This is the actual generation logic;
 * exportPanelizedGerbers below is a thin wrapper that zips+saves its output
 * for the "download the whole panel" flow, and the sharing feature
 * (POST-side of the CAM job library) calls this directly so a film/drill/
 * test bundle is built from the exact same generation pass instead of a
 * second, potentially-drifting implementation.
 */
export async function buildPanelArtifacts(
  layers: LayerFile[],
  panel: PanelResult,
  config: PanelConfig,
  info?: PanelInfo,
  outputFormat?: OutputFormat,
  /** Router tool paths, when the Routing tab has generated a plan. Optional so
   *  every existing caller is unaffected. */
  routing?: RoutingResult | null,
  /** Meta-panelization (multi-panel-array CNC batch) files, when the G-Code
   *  tab's array section has generated them. Optional so every existing
   *  caller is unaffected. Written into their own `Meta-Panelization/`
   *  subfolder rather than mixed in with the single panel's own layers. */
  metaPanel?: { borderMarksGerberFilename: string; borderMarksGerber: string; drillFilename: string; drillContent: string } | null,
  /** Photo-plot film (PDF) generation, when the Info & Export tab's Film
   *  Plot card has at least one included+polarity-set layer. Optional so
   *  every existing caller is unaffected. Rides in its own `Film/`
   *  subfolder, same idiom as `metaPanel`'s `Meta-Panelization/`. */
  film?: { config: FilmConfig; render: FilmRenderer } | null
): Promise<{
  artifacts: CamArtifact[]
  dcodeWarnings: string[]
  filmWarnings: string[]
  partNumber: string
  customerName: string
  version: string
  dateStr: string
  /** The structured FilmManifest, when film generation actually ran — the
   *  same object whose renderFilmReadme() text became Film/README.txt in
   *  `artifacts`. Only the sharing feature needs the structured form (to
   *  store on ShareBundle.manifest and re-render the email body from);
   *  exportPanelizedGerbers's wrapper ignores it, so this is purely
   *  additive. Null when no film config was passed or nothing rendered. */
  filmManifest: FilmManifest | null
}> {
  // Aperture/D-code export warnings (undefined macro references, zero-size
  // apertures — see collectApertureExportWarnings) collected across every
  // merged output file, so the caller can surface "did any pad silently fail
  // to export" without the user having to dig through the console. Empty for
  // the overwhelming majority of real exports.
  const dcodeWarnings: string[] = []
  // Film (PDF) generation warnings — a rejected bounds check, a skipped
  // zero-width stroke, a layer whose polarity was never set. Collected
  // alongside dcodeWarnings rather than thrown, matching this function's
  // existing "report problems, never abort the whole export over one
  // layer" discipline.
  const filmWarnings: string[] = []
  // Clone: the auto-upgrade below writes fmt.integerDigits, and callers pass
  // the store's outputFormat object straight in — mutating it would compound
  // across exports.
  const fmt: OutputFormat = { ...(outputFormat || DEFAULT_OUTPUT_FORMAT) }

  // Auto-fix output format: ensure integer digits are sufficient for panel dimensions.
  // If not, silently upgrade to prevent coordinate truncation (which would cause
  // panel copies to overlap or shift incorrectly).
  const neededDigits = autoDetectIntegerDigits(panel.panelWidth, panel.panelHeight, fmt.unit)
  if (fmt.integerDigits < neededDigits) {
    fmt.integerDigits = neededDigits
    console.warn(`[Export] Auto-upgraded Gerber format to ${neededDigits}.${fmt.decimalDigits} to prevent coordinate truncation`)
  }

  const { layersWithDesignId, designIds, baseOffsetByDesign, effectiveConfigByDesign } =
    computeDesignOffsetsAndConfigs(layers, config)
  // Kept for the drill export below and as the single-design fallback.
  const globalBaseOffset: BaseOffset | undefined = baseOffsetByDesign.get(designIds[0])

  // Every file this export produces, tagged with the bundle(s) it belongs
  // to (see share/artifacts.ts's own header for why this exists) — the flat
  // list this whole function builds is zipped once at the very end via
  // zipArtifacts, instead of writing into a JSZip folder as each file is
  // produced. Verified byte-identical to the old inline folder.file(...)
  // calls via a golden-ZIP diff (path-string filenames like 'Film/x.pdf'
  // produce the exact same bytes as the old explicit folder.folder('Film')
  // calls, including the auto-created directory entries).
  const artifacts: CamArtifact[] = []

  // File-naming fields: PartNumber_CustomerName_Version_Date_Panel.zip for the
  // archive, PartNumber_LayerName.gerber for each file inside it.
  const partNumber = sanitizeForFilename(info?.pcbName, 'PCB')
  const customerName = sanitizeForFilename(info?.customerRef, 'Customer')
  const version = sanitizeVersionForFilename(info?.revision, 'v1')
  const dateStr = sanitizeForFilename(info?.date, formatPanelDate())

  // Generate panel outline with 0.1mm width
  const outlineGerber = generatePanelOutlineGerber(panel, { ...config, panelBorderWidth: 0.1 }, fmt)
  artifacts.push({ path: `${partNumber}_Panel_Border.gerber`, content: outlineGerber, roles: ['panel', 'test'] })

  // V-score documentation layer (full-length score lines + rib marks), when
  // enabled and the panel actually has computed score lines.
  if (config.enableVScoreLayer && panel.vScoreLines.length > 0) {
    const vScoreGerber = generateVScoreGerber(panel, config, fmt)
    artifacts.push({ path: `${partNumber}_VScore.gerber`, content: vScoreGerber, roles: ['panel', 'test'] })
  }

  // Routing (router tool paths + mouse bites), when a plan has been generated
  artifacts.push(...buildRoutingArtifacts(partNumber, routing, config, panel, fmt))

  // Meta-panelization (multi-panel-array CNC batch drilling), when the
  // G-Code tab's array section has generated it. Own subfolder — these files
  // describe the WHOLE SHEET of tiled panel copies, a different coordinate
  // space than every other file in this ZIP (which are all single-panel).
  // Role 'meta' only — never part of the film/drill/test share bundles,
  // which describe a single panel, not a tiled sheet.
  if (metaPanel) {
    artifacts.push(
      { path: `Meta-Panelization/${metaPanel.borderMarksGerberFilename}`, content: metaPanel.borderMarksGerber, roles: ['meta'] },
      { path: `Meta-Panelization/${metaPanel.drillFilename}`, content: metaPanel.drillContent, roles: ['meta'] }
    )
  }

  // Generate panelized drill file with user-selected drill format
  // Always generate drill file when there are drill layers OR tooling/reference holes are enabled
  //
  // ⚠ Only designs that actually have PLACEMENTS on this panel contribute
  // drill layers. A design with zero placements (a packed candidate that
  // dropped it, or a design hidden by single mode) otherwise still folds its
  // tool diameters into the Excellon tool table AND emits one dangling bare
  // `Tnn` line per flash — `generatePanelizedDrill` pushes the T-code before
  // looping the (empty) position list. The Gerber merge path already skips
  // zero-placement designs (see the merge-group loop below); this brings the
  // drill path in line. Byte-identical for every single-design export, whose
  // one design always has placements.
  const drillLayers = layersWithDesignId
    .filter(l => l.type === 'drill')
    .filter(l => panel.designs.length === 0 || panel.placements.some(p => p.designId === l.designId))
  if (drillLayers.length > 0 || config.enableToolingHoles) {
    // Mouse bites are folded in only when the user asked for it; by default they
    // go to their own file so this output stays byte-identical to before.
    const extraHoles =
      routing && routing.config.mouseBiteInMainDrill ? collectMouseBiteHoles(routing) : undefined
    const drillContent = generatePanelizedDrill(drillLayers, panel, config, globalBaseOffset, extraHoles, baseOffsetByDesign)
    // 'test' (a bare-board test house needs the customer's real holes) but
    // deliberately NOT part of PINN.drl's roles below — tooling/reference
    // holes are a fab-fixture concern, not a test one.
    artifacts.push({ path: `${partNumber}_Drill.drl`, content: drillContent, roles: ['panel', 'test', 'drill'] })
  }

  // Generate PINN.drl file with only tooling and reference holes
  if (config.enableToolingHoles) {
    const pinnContent = generatePINNDrill(panel, config)
    artifacts.push({ path: `${partNumber}_PINN.drl`, content: pinnContent, roles: ['panel', 'drill'] })
  }

  // ---- Merge + export each Gerber layer type/side across every design ----
  // Two designs each contributing e.g. a "Top_Copper" layer merge into ONE
  // output file — that IS the point of panelizing them together, one panel
  // has one Top_Copper. The merge key is the exact output filename fragment
  // (generateDescriptiveLayerName), which mirrors — byte for byte — the
  // collision behavior this loop already had for a SINGLE design with two
  // layers of the same type/side (e.g. two inner-copper layers both
  // classifying side:'none'): whichever LayerFile comes last in array order
  // wins that design's contribution to the group, exactly like the old
  // `folder.file()` call overwriting a previous one of the same name. Real
  // multi-layer stackups aren't disambiguated (see the "no stackup checking"
  // decision this feature is built on) — only surfaced via a console.warn.
  interface MergeGroup {
    descriptiveName: string
    layerType: LayerFile['type']
    layerSide?: LayerFile['side']
    perDesign: Map<string, LayerFile & { designId: string }>
  }
  const mergeGroups = new Map<string, MergeGroup>()
  for (const layerFile of layersWithDesignId) {
    if (!layerFile.parsedLayer || !layerFile.parsedLayer.bounds) continue
    if (layerFile.type === 'drill') continue

    const descriptiveName = generateDescriptiveLayerName(layerFile)
    let group = mergeGroups.get(descriptiveName)
    if (!group) {
      group = { descriptiveName, layerType: layerFile.type, layerSide: layerFile.side, perDesign: new Map() }
      mergeGroups.set(descriptiveName, group)
    }
    if (group.perDesign.has(layerFile.designId)) {
      console.warn(`[Export] Design "${layerFile.designId}" contributes multiple layers to merge group "${descriptiveName}" — using the last one (${layerFile.name}); multi-layer stackups (e.g. inner copper) aren't disambiguated.`)
    }
    group.perDesign.set(layerFile.designId, layerFile)
  }

  // designIds order = layer-array order (first appearance), used only as a
  // fallback when `panel.designs` doesn't know about a design (shouldn't
  // happen in practice — panel.designs is built from the same store designs
  // list these layers were tagged from — but a merge must never silently
  // drop a contributor over an ordering mismatch).
  const designOrder = panel.designs.length > 0 ? panel.designs.map(d => d.designId) : designIds
  for (const id of designIds) if (!designOrder.includes(id)) designOrder.push(id)

  // Film sources: the exact panelized Gerber string for every merge group
  // that's both included and polarity-set in the film config — collected
  // alongside the normal Gerber write so film is provably generated from
  // the SAME bytes the fab receives, never a re-derivation. Empty (and the
  // whole film-generation block below a no-op) when `film` wasn't passed.
  const filmSources: FilmRenderRequest[] = []
  // descriptiveNames included for film but never given a Positive/Negative
  // choice — never reach film.render() at all, so buildFilmManifest needs
  // this list passed separately from `files` to report them as skipped.
  const unresolvedFilmLayerNames: string[] = []
  // See this function's own return-type doc — populated below, only when
  // film generation actually runs.
  let filmManifestResult: FilmManifest | null = null

  for (const group of mergeGroups.values()) {
    const contributors: GerberExportContributor[] = []
    for (const designId of designOrder) {
      const layerFile = group.perDesign.get(designId)
      if (!layerFile?.parsedLayer) continue
      const placements = panel.placements.filter(p => p.designId === designId)
      if (placements.length === 0) continue
      const baseOffset = baseOffsetByDesign.get(designId)
      if (!baseOffset) continue
      const effectiveConfig = effectiveConfigByDesign.get(designId) ?? config
      contributors.push({ parsedLayer: layerFile.parsedLayer, rawContent: layerFile.content, baseOffset, placements, effectiveConfig })
    }
    if (contributors.length === 0) continue
    if (contributors.length > 1) {
      console.log(`[Export] Merge group "${group.descriptiveName}": ${contributors.length} contributing designs`)
    }

    try {
      const groupWarnings: string[] = []
      const panelized = generateMergedPanelizedGerber(contributors, panel, config, fmt, group.layerType, group.layerSide, groupWarnings)
      for (const w of groupWarnings) dcodeWarnings.push(`${group.descriptiveName}: ${w}`)
      const outName = `${partNumber}_${group.descriptiveName}.gerber`
      artifacts.push({ path: outName, content: panelized, roles: ['panel', 'test'] })

      const filmSetting = film?.config.layers[group.descriptiveName]
      if (film && filmSetting?.include) {
        if (filmSetting.polarity) {
          filmSources.push({ descriptiveName: group.descriptiveName, content: panelized, polarity: filmSetting.polarity })
        } else {
          unresolvedFilmLayerNames.push(group.descriptiveName)
          filmWarnings.push(`${group.descriptiveName}: included for film but no Positive/Negative choice was made — film skipped.`)
        }
      }
    } catch (e) {
      console.warn(`Failed to panelize merge group ${group.descriptiveName}:`, e)
    }
  }

  // Film (PDF) generation — rides in its own Film/ subfolder, same idiom as
  // Meta-Panelization/ above. A film failure (rejected by the pipeline's own
  // bounds guard, a worker error) never blocks the Gerber export itself;
  // every problem surfaces as a warning instead. The manifest (built once,
  // here) drives BOTH this README and — in the sharing feature — the film
  // bundle's email body, so the two can't drift the way a second
  // hand-written copy of this text eventually would.
  if (film && filmSources.length > 0) {
    try {
      const { files } = await film.render({
        layers: filmSources,
        panelWidthMm: panel.panelWidth,
        panelHeightMm: panel.panelHeight,
        marginMm: film.config.marginMm,
      })
      for (const f of files) for (const w of f.warnings) filmWarnings.push(w)

      const filmManifest = buildFilmManifest({
        partNumber,
        customerRef: info?.customerRef ?? '',
        revision: info?.revision ?? '',
        date: dateStr,
        panelWidthMm: panel.panelWidth,
        panelHeightMm: panel.panelHeight,
        marginMm: film.config.marginMm,
        files,
        layerSettings: film.config.layers,
        unresolvedLayerNames: unresolvedFilmLayerNames,
      })
      for (const f of filmManifest.films) {
        const rendered = files.find((x) => x.descriptiveName === f.layerName)
        if (rendered?.bytes) artifacts.push({ path: `Film/${f.fileName}`, content: rendered.bytes, roles: ['panel', 'film'] })
      }
      artifacts.push({ path: 'Film/README.txt', content: renderFilmReadme(filmManifest), roles: ['panel', 'film'] })
      filmManifestResult = filmManifest
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      console.warn('[Export] Film generation failed:', e)
      filmWarnings.push(`Film generation failed: ${message}`)
    }
  }

  // Add README
  const readme = generateReadme(panel, config, info, layers, fmt, routing)
  artifacts.push({ path: 'README.txt', content: readme, roles: ['panel'] })

  return { artifacts, dcodeWarnings, filmWarnings, partNumber, customerName, version, dateStr, filmManifest: filmManifestResult }
}

/**
 * The existing "download the whole panel" flow, unchanged in behavior —
 * every pre-existing call site keeps its exact signature and output.
 * Zips the RAW artifact list with no role filtering (unlike the sharing
 * feature's bundles): the full panel ZIP has always included everything
 * buildPanelArtifacts produces, including Meta-Panelization/ files whose
 * roles are ['meta'] only — filtering to role 'panel' here would silently
 * drop those and break byte-identical output for any export that has them.
 */
export async function exportPanelizedGerbers(
  layers: LayerFile[],
  panel: PanelResult,
  config: PanelConfig,
  info?: PanelInfo,
  outputFormat?: OutputFormat,
  routing?: RoutingResult | null,
  metaPanel?: { borderMarksGerberFilename: string; borderMarksGerber: string; drillFilename: string; drillContent: string } | null,
  film?: { config: FilmConfig; render: FilmRenderer } | null
): Promise<{ dcodeWarnings: string[]; filmWarnings: string[] }> {
  const { artifacts, dcodeWarnings, filmWarnings, partNumber, customerName, version, dateStr } = await buildPanelArtifacts(
    layers,
    panel,
    config,
    info,
    outputFormat,
    routing,
    metaPanel,
    film
  )
  const blob = await zipArtifacts(artifacts, 'panelized_gerbers')
  saveAs(blob, `${partNumber}_${customerName}_${version}_${dateStr}_Panel.zip`)
  return { dcodeWarnings, filmWarnings }
}

/**
 * The routing output files, as role-tagged artifacts — shared by the full
 * panel export and the route-only export so the two can never produce
 * different route files for the same plan. Pure (no JSZip/folder
 * dependency): the caller decides where these land (inline in the panel
 * ZIP's root, or their own 'routing' ZIP).
 *
 * `_Route.gerber` is documentation/CAM-interchange only (not something a
 * drilling shop cuts from), so it's tagged 'route' but not 'drill'.
 * `_Route.rou`/`_MouseBites.drl` are the real toolpaths a drilling/routing
 * shop needs, so both get 'drill' too.
 */
function buildRoutingArtifacts(
  partNumber: string,
  routing: RoutingResult | null | undefined,
  config: PanelConfig,
  panel: PanelResult,
  fmt: OutputFormat
): CamArtifact[] {
  if (!routing || routing.paths.length === 0) return []

  const artifacts: CamArtifact[] = [
    { path: `${partNumber}_Route.gerber`, content: generateRouteGerber(routing, fmt), roles: ['panel', 'route'] },
    { path: `${partNumber}_Route.rou`, content: generateRoutFile(routing, config.drillFormat, panel), roles: ['panel', 'route', 'drill'] },
  ]

  // Own file unless the user folded the bites into the main drill program.
  if (!routing.config.mouseBiteInMainDrill) {
    const bites = generateMouseBiteDrill(routing, config.drillFormat, panel)
    if (bites) artifacts.push({ path: `${partNumber}_MouseBites.drl`, content: bites, roles: ['panel', 'route', 'drill'] })
  }
  return artifacts
}

/**
 * Route-only ZIP, for iterating on bit size from the Routing tab without
 * re-zipping a dozen panelized layers each time.
 */
export async function exportRoutingFiles(
  routing: RoutingResult,
  config: PanelConfig,
  panel: PanelResult,
  info?: PanelInfo,
  outputFormat?: OutputFormat
): Promise<void> {
  const fmt: OutputFormat = { ...(outputFormat || DEFAULT_OUTPUT_FORMAT) }

  const neededDigits = autoDetectIntegerDigits(panel.panelWidth, panel.panelHeight, fmt.unit)
  if (fmt.integerDigits < neededDigits) fmt.integerDigits = neededDigits

  const partNumber = sanitizeForFilename(info?.pcbName, 'PCB')
  const customerName = sanitizeForFilename(info?.customerRef, 'Customer')
  const version = sanitizeVersionForFilename(info?.revision, 'v1')
  const dateStr = sanitizeForFilename(info?.date, formatPanelDate())

  const artifacts = buildRoutingArtifacts(partNumber, routing, config, panel, fmt)
  artifacts.push({ path: 'README.txt', content: generateRoutingReadme(routing, fmt), roles: ['route'] })

  const blob = await zipArtifacts(artifacts, 'routing')
  saveAs(blob, `${partNumber}_${customerName}_${version}_${dateStr}_Route.zip`)
}

/**
 * Meta-panelization-only ZIP — the Border_Marks Gerber, the batch-tiled
 * Excellon drill file, and the mark-routing/batch-drilling G-code, all in one
 * download for the CNC batch-drilling workflow (see `panel-array.ts`'s file
 * header). The SAME files also ride along inside the main panel export's
 * `Meta-Panelization/` subfolder (via `exportPanelizedGerbers`'s `metaPanel`
 * param) — this is a standalone download for iterating on just the array
 * config without re-zipping every panelized layer each time, mirroring the
 * existing `exportRoutingFiles`/`exportGcodeFiles` precedent of multiple
 * export granularities.
 */
export async function exportMetaPanelFiles(
  files: {
    borderMarksGerberFilename: string
    borderMarksGerber: string
    drillFilename: string
    drillContent: string
    gcodeFiles: GcodeFile[]
    mirroredX?: boolean
  },
  info?: PanelInfo
): Promise<void> {
  const partNumber = sanitizeForFilename(info?.pcbName, 'PCB')
  const customerName = sanitizeForFilename(info?.customerRef, 'Customer')
  const version = sanitizeVersionForFilename(info?.revision, 'v1')
  const dateStr = sanitizeForFilename(info?.date, formatPanelDate())

  const zip = new JSZip()
  const folder = zip.folder('meta_panelization')
  if (!folder) throw new Error('Failed to create ZIP folder')

  folder.file(files.borderMarksGerberFilename, files.borderMarksGerber)
  folder.file(files.drillFilename, files.drillContent)
  for (const f of files.gcodeFiles) folder.file(f.filename, f.content)

  const lines: string[] = []
  lines.push('=== Meta-Panelization (Multi-Panel Array CNC Batch) ===')
  lines.push('')
  lines.push(`Generated: ${new Date().toISOString()}`)
  lines.push('')
  lines.push('1. Rout the border-mark G-code into a blank sacrificial spoiler board.')
  lines.push('2. Place each already-fabricated panel copy on the bed, registering its')
  lines.push('   corners against the scored marks, and tape it down.')
  lines.push('3. Run the batch drilling G-code (or the Excellon .drl on your own CAM/CNC')
  lines.push('   post) to drill every copy\'s component + tooling holes in one pass.')
  lines.push('')
  lines.push('Depaneling each copy into individual PCBs is a separate, later, per-panel')
  lines.push('step through the normal Routing tab — this batch only covers alignment')
  lines.push('marks and drilling.')
  lines.push('')
  if (files.mirroredX) {
    lines.push('*** DRILLING IS MIRRORED (copper-up) ***')
    lines.push('The border marks below are identical either way — they alone do not tell')
    lines.push('you this file is mirrored. Drill with the panel copper-side UP.')
    lines.push('')
  }
  lines.push('--- Files ---')
  lines.push(files.borderMarksGerberFilename)
  lines.push(files.drillFilename)
  for (const f of files.gcodeFiles) lines.push(f.filename)
  folder.file('README.txt', lines.join('\n'))

  const blob = await zip.generateAsync({ type: 'blob' })
  saveAs(blob, `${partNumber}_${customerName}_${version}_${dateStr}_MetaPanel.zip`)
}

/**
 * The G-code output files, as role-tagged artifacts. Every ordinary G-code
 * file (cutting AND drilling programs alike) gets BOTH 'gcode' and 'drill'
 * — a real shop's "drilling department" commonly runs the same CNC machine
 * for both depaneling and drilling, so a drill share bundle including the
 * cutting programs too is intentional, not an oversight. Meta-panelization
 * files are tagged 'meta' only, same as the panel export's own
 * Meta-Panelization/ files — a different, whole-sheet-batch concept that
 * doesn't belong in a single-panel share bundle.
 */
export function buildGcodeArtifacts(gcodeFiles: GcodeFile[], metaPanelGcodeFiles?: GcodeFile[] | null): CamArtifact[] {
  const artifacts: CamArtifact[] = gcodeFiles.map((f) => ({ path: f.filename, content: f.content, roles: ['gcode', 'drill'] }))
  if (metaPanelGcodeFiles) {
    for (const f of metaPanelGcodeFiles) {
      artifacts.push({ path: `Meta-Panelization/${f.filename}`, content: f.content, roles: ['meta'] })
    }
  }
  return artifacts
}

/**
 * G-code-only ZIP, for downloading the generated LinuxCNC programs without
 * re-zipping the Gerber/route files each time.
 */
export async function exportGcodeFiles(
  gcodeFiles: GcodeFile[],
  info?: PanelInfo,
  /** Meta-panelization (multi-panel-array) G-code — border-mark routing +
   *  batch drilling — written into its own subfolder alongside the normal
   *  per-panel files. Optional so every existing caller is unaffected. */
  metaPanelGcodeFiles?: GcodeFile[] | null
): Promise<void> {
  const partNumber = sanitizeForFilename(info?.pcbName, 'PCB')
  const customerName = sanitizeForFilename(info?.customerRef, 'Customer')
  const version = sanitizeVersionForFilename(info?.revision, 'v1')
  const dateStr = sanitizeForFilename(info?.date, formatPanelDate())

  const artifacts = buildGcodeArtifacts(gcodeFiles, metaPanelGcodeFiles)

  const lines: string[] = []
  lines.push('=== G-Code Files ===')
  lines.push('')
  lines.push(`Generated: ${new Date().toISOString()}`)
  lines.push('Dialect: LinuxCNC (RS274NGC, named parameters, M64/M65 P0 pressure pad)')
  lines.push('')
  lines.push('One cutting program per router-bit diameter, one drilling program per distinct')
  lines.push('hole diameter (mouse bites and imported drill hits sharing a diameter are combined).')
  lines.push('LinuxCNC\'s manual tool change means separate programs per bit rather than')
  lines.push('mid-file T-code changes.')
  lines.push('')
  lines.push('--- Files ---')
  for (const f of gcodeFiles) lines.push(f.filename)
  if (metaPanelGcodeFiles && metaPanelGcodeFiles.length > 0) {
    lines.push('')
    lines.push('--- Meta-Panelization/ (multi-panel-array CNC batch) ---')
    for (const f of metaPanelGcodeFiles) lines.push(f.filename)
  }
  artifacts.push({ path: 'README.txt', content: lines.join('\n'), roles: ['gcode'] })

  const blob = await zipArtifacts(artifacts, 'gcode')
  saveAs(blob, `${partNumber}_${customerName}_${version}_${dateStr}_GCode.zip`)
}

/**
 * Stencil-only ZIP — DXF paste apertures + scribe outline for laser-cutting
 * a solder-paste stencil, downloadable independently of the main panelized-
 * Gerber export. Mirrors exportRoutingFiles/exportGcodeFiles/
 * exportMetaPanelFiles's identical shape.
 */
export async function exportStencilFiles(
  stencilFiles: { filename: string; content: string }[],
  info?: PanelInfo
): Promise<void> {
  const partNumber = sanitizeForFilename(info?.pcbName, 'PCB')
  const customerName = sanitizeForFilename(info?.customerRef, 'Customer')
  const version = sanitizeVersionForFilename(info?.revision, 'v1')
  const dateStr = sanitizeForFilename(info?.date, formatPanelDate())

  const zip = new JSZip()
  const folder = zip.folder('stencil')
  if (!folder) throw new Error('Failed to create ZIP folder')

  for (const f of stencilFiles) folder.file(f.filename, f.content)

  const lines: string[] = []
  lines.push('=== SMD Solder-Paste Stencil (DXF) ===')
  lines.push('')
  lines.push(`Generated: ${new Date().toISOString()}`)
  lines.push('')
  lines.push('DXF R12 ASCII, millimetres, POLYLINE/VERTEX/SEQEND entities on layers')
  lines.push('APERTURES and (if included) OUTLINE. Import directly into your laser-cutter')
  lines.push('software (LightBurn, LaserGRBL, etc.) and cut from 0.15mm or 0.25mm Mylar/')
  lines.push('polyester sheet.')
  lines.push('')
  lines.push('Rounded/macro pad shapes (e.g. KiCad RoundRect) are reproduced as the convex')
  lines.push('hull of their resolved geometry — exact for any convex pad shape, which is the')
  lines.push('overwhelming majority of real paste apertures.')
  lines.push('')
  lines.push('--- Files ---')
  for (const f of stencilFiles) lines.push(f.filename)
  folder.file('README.txt', lines.join('\n'))

  const blob = await zip.generateAsync({ type: 'blob' })
  saveAs(blob, `${partNumber}_${customerName}_${version}_${dateStr}_Stencil.zip`)
}

export async function exportAoiFiles(
  aoiFiles: AoiGeneratedFile[],
  info?: PanelInfo
): Promise<void> {
  const partNumber = sanitizeForFilename(info?.pcbName, 'PCB')
  const customerName = sanitizeForFilename(info?.customerRef, 'Customer')
  const version = sanitizeVersionForFilename(info?.revision, 'v1')
  const dateStr = sanitizeForFilename(info?.date, formatPanelDate())

  const zip = new JSZip()
  const folder = zip.folder('aoi')
  if (!folder) throw new Error('Failed to create ZIP folder')

  for (const f of aoiFiles) folder.file(f.filename, f.kind === 'binary' ? f.bytes : f.content)

  const lines: string[] = []
  lines.push('=== AOI Inspection Reference ===')
  lines.push('')
  lines.push(`Generated: ${new Date().toISOString()}`)
  lines.push('')
  lines.push('Binary copper rasters (1-bit greyscale PNG, copper = white unless aoi.json')
  lines.push('says otherwise) of the ACTIVE DESIGN\'S OWN SINGLE BOARD — never the whole')
  lines.push('panel tiled — at 1:1 real-world scale via the pxPerMm value in aoi.json.')
  lines.push('The Bottom_*.png images are horizontally mirrored, as a camera sees the')
  lines.push('board once flipped over. Every drilled hole (component holes, vias and')
  lines.push('slots) is already punched out of the copper, so a plated pad or via renders')
  lines.push('as a real donut — a ring of copper around a substrate-coloured hole —')
  lines.push('exactly as a camera sees it on a real board, not as a solid disc.')
  lines.push('')
  lines.push('Top_Drill.png / Bottom_Drill.png are a SUPPLEMENTARY standalone mask of the')
  lines.push('same hole geometry (every hole painted in the same value the copper images')
  lines.push('use for copper, at identical dimensions and scale) — useful for registration')
  lines.push('or for classifying a defect near a hole, but not required for a plain diff:')
  lines.push('the copper images above already account for every hole on their own.')
  lines.push('')
  lines.push('aoi.json maps every pixel back to a board millimetre coordinate (mmToPx per')
  lines.push('image). Since this is a single un-panelized board, there are no panel')
  lines.push('fiducials or tooling holes to list (those only exist on a computed panel\'s')
  lines.push('own ribs) — the manifest\'s fiducials/holes arrays are always empty.')
  lines.push('')
  lines.push('This is a reference for automated optical inspection, not a fabrication')
  lines.push('file — do not send these PNGs to a fab.')
  lines.push('')
  lines.push('--- Files ---')
  for (const f of aoiFiles) lines.push(f.filename)
  folder.file('README.txt', lines.join('\n'))

  const blob = await zip.generateAsync({ type: 'blob' })
  saveAs(blob, `${partNumber}_${customerName}_${version}_${dateStr}_AOI.zip`)
}

/**
 * The routing section of a README. Shared by both exports.
 *
 * The tool-center sentence is load-bearing: a fab opening the route layer has no
 * way to tell a centerline path from a board-edge path, and guessing wrong
 * mis-sizes every board by the bit diameter.
 */
function routingReadmeLines(routing: RoutingResult): string[] {
  const c = routing.config
  const holeCount = routing.tabs.reduce((n, t) => n + t.holes.length, 0)
  const scopes = [
    c.routePanelOutline ? 'panel outline' : null,
    c.routeIndividualPcbs ? 'individual PCBs' : null,
  ].filter(Boolean).join(' + ') || 'none'

  const isContour = routing.pcbOutlineMode === 'contour'
  const cutoutCount = routing.paths.filter(p => p.role === 'pcb-cutout').length

  const lines: string[] = []
  lines.push('--- Routing ---')
  lines.push(`Router bit: ${c.bitDiameterMm} mm`)
  lines.push(`Scope: ${scopes}`)
  lines.push(`PCB outline: ${isContour ? 'traced board contour' : 'bounding box'}`)
  lines.push(`Passes: ${routing.paths.length}`)
  lines.push(`Total cut length: ${routing.totalPathLengthMm.toFixed(1)} mm`)
  if (c.routeIndividualPcbs) {
    lines.push(`Tab style: ${c.tabStyle}`)
    if (c.tabStyle !== 'none') {
      lines.push(`Tab width (uncut bridge): ${c.tabWidthMm} mm`)
      if (isContour) {
        lines.push(`Tabs around contour: ${c.tabsPerContour}   Total tabs: ${routing.tabs.length}`)
      } else {
        lines.push(`Tabs per edge: ${c.tabsPerEdge}   Total tabs: ${routing.tabs.length}`)
      }
      lines.push(`Path gap per tab: ${(c.tabWidthMm + c.bitDiameterMm).toFixed(3)} mm (tab width + bit diameter)`)
    }
    if (c.tabStyle === 'mousebite') {
      lines.push(`Mouse bites: ${holeCount} holes, ${c.mouseBiteHoleDiameterMm} mm dia at ${c.mouseBiteHolePitchMm} mm pitch`)
      lines.push(`Mouse-bite hole row is offset ${c.mouseBiteEdgeClearanceMm} mm outward from the true board edge (clear of the finished PCB, not straddling the cut line)`)
      lines.push(`Mouse-bite holes location: ${c.mouseBiteInMainDrill ? 'folded into the main drill file' : 'separate _MouseBites.drl'}`)
    }
    if (isContour) {
      lines.push(`Interior cutouts: ${c.routeInteriorCutouts ? `${cutoutCount} routed, cut BEFORE the outer profile on each PCB` : 'not routed'}`)
    } else {
      lines.push(`Shared-gap passes merged: ${c.mergeCoincidentPasses ? 'yes' : 'no'}`)
    }
  }
  lines.push('')
  lines.push('IMPORTANT: Route paths are TOOL-CENTER coordinates, offset outward from the')
  lines.push(`finished board edge by the bit radius (${(c.bitDiameterMm / 2).toFixed(4)} mm). Do not apply`)
  lines.push('cutter compensation again.')
  if (isContour) {
    lines.push('')
    lines.push(`PCB outline paths are FLATTENED POLYLINES (no arcs), chord tolerance ${c.contourToleranceMm} mm —`)
    lines.push('traced from the outline layer and offset by the bit radius. Interior cutouts')
    lines.push('are included in this package and are cut before the outer profile on each PCB,')
    lines.push('since the board must still be fully supported by the panel while interior')
    lines.push('features are milled.')
  }
  lines.push('')
  lines.push('NOTE: the .rou dialect is provisional — it has not yet been verified against a')
  lines.push('CAM350 rout export. Please confirm it against your router before production use.')
  return lines
}

function generateRoutingReadme(routing: RoutingResult, fmt: OutputFormat): string {
  const lines: string[] = []
  lines.push('=== Routing Files ===')
  lines.push('')
  lines.push(`Generated: ${new Date().toISOString()}`)
  lines.push(`Panel: ${routing.panelWidthMm.toFixed(1)} x ${routing.panelHeightMm.toFixed(1)} mm`)
  lines.push(`Gerber format: ${fmt.integerDigits}.${fmt.decimalDigits} ${fmt.unit === 'mm' ? 'metric' : 'imperial'}`)
  lines.push('')
  lines.push(...routingReadmeLines(routing))
  lines.push('')
  lines.push('--- Files ---')
  lines.push('*_Route.gerber   Router tool paths as a Gerber layer (documentation / CAM interchange)')
  lines.push('*_Route.rou      Excellon-format rout program with tool definitions')
  if (!routing.config.mouseBiteInMainDrill && routing.tabs.some(t => t.holes.length > 0)) {
    lines.push('*_MouseBites.drl Break-away perforation holes (NPTH)')
  }
  return lines.join('\n')
}



function generateReadme(
  panel: PanelResult,
  config: PanelConfig,
  info?: PanelInfo,
  layers?: LayerFile[],
  fmt?: OutputFormat,
  routing?: RoutingResult | null
): string {
  const format = fmt || DEFAULT_OUTPUT_FORMAT
  const lines: string[] = []
  lines.push('=== Panelized Gerber Package ===')
  lines.push('')
  lines.push(`Generated: ${new Date().toISOString()}`)
  lines.push('')
  lines.push('--- Output Format ---')
  lines.push(`Format: ${format.integerDigits}.${format.decimalDigits} (${format.integerDigits} integer + ${format.decimalDigits} decimal digits)`)
  lines.push(`Units: ${format.unit === 'mm' ? 'Metric (mm)' : 'English (inches)'}`)
  lines.push(`Zero Omission: ${format.zeroOmission}`)
  lines.push(`Coordinate Notation: ${format.notation}`)
  lines.push(`FS Command: ${generateFSCommand(format)}`)
  lines.push(`MO Command: ${generateMOCommand(format)}`)
  lines.push(`G-Code: ${generateGUnitCode(format)}`)
  lines.push('')
  lines.push('--- Panel Configuration ---')
  if (panel.designs.length > 1) {
    lines.push(`Designs: ${panel.designs.length} (${panel.source === 'pack' ? 'multi-design pack' : 'multi-design grid'})`)
    for (const d of panel.designs) {
      lines.push(`  - ${d.name}: ${d.widthMm.toFixed(2)} x ${d.heightMm.toFixed(2)} mm, qty ${d.count}`)
    }
  } else {
    lines.push(`PCB Size: ${(panel.designs[0]?.widthMm ?? 0).toFixed(2)} x ${(panel.designs[0]?.heightMm ?? 0).toFixed(2)} mm`)
  }
  lines.push(`Panel Size: ${panel.panelWidth.toFixed(2)} x ${panel.panelHeight.toFixed(2)} mm`)
  lines.push(`Layout: ${config.rows} rows x ${config.cols} columns`)
  lines.push(`Total PCBs: ${panel.totalPCBs}`)
  lines.push(`X Gap: ${config.gapX} mm`)
  lines.push(`Y Gap: ${config.gapY} mm`)
  lines.push(`Side Ribs: T=${config.sideRibTop} B=${config.sideRibBottom} L=${config.sideRibLeft} R=${config.sideRibRight} mm`)
  lines.push(`L-Shape Marks: ${config.enableLShapeMarks ? `Enabled (arm ${config.lShapeArmLength}mm, width ${config.lShapeLineWidth}mm)` : 'Disabled'}`)
  lines.push(`Tooling Holes: ${config.enableToolingHoles ? `Enabled (${config.toolingHoleDiameter}mm)` : 'Disabled'}`)
  lines.push(`Reference Holes: ${config.enableToolingHoles ? `Enabled (${config.referenceHoleDiameter}mm)` : 'Disabled'}`)
  lines.push(`Fiducials: ${config.enableFiducials ? `Enabled (⌀ Copper: ${config.fiducialDiameter}mm, ⌀ Mask: ${config.fiducialClearance}mm, Top: ${config.fiducialsTop !== false ? 'Yes' : 'No'}, Bottom: ${config.fiducialsBottom !== false ? 'Yes' : 'No'})` : 'Disabled'}`)
  if (config.enableVScoreMarks) {
    const internalCount = panel.vScoreLines.filter(l => l.kind === 'internal').length
    const railCount = panel.vScoreLines.filter(l => l.kind === 'rail').length
    lines.push(`V-Score Marks: Enabled (style ${config.vScoreMarkStyle}, size ${config.vScoreMarkSizeMm}mm, ${internalCount} internal / ${railCount} rail)`)
  } else {
    lines.push('V-Score Marks: Disabled')
  }
  lines.push('')
  lines.push('--- Drill Output Format ---')
  lines.push(`Format: ${config.drillFormat.integerDigits}:${config.drillFormat.decimalDigits}`)
  lines.push(`Units: ${config.drillFormat.unit === 'mm' ? 'Metric (mm)' : 'English (inches)'}`)
  lines.push(`Zero Suppression: ${config.drillFormat.zeroSuppression === 'none' ? 'None (fixed-width)' : config.drillFormat.zeroSuppression === 'leading' ? 'Leading Zero (LZ)' : 'Trailing Zero (TZ)'}`)
  lines.push('')

  if (routing && routing.paths.length > 0) {
    lines.push(...routingReadmeLines(routing))
    lines.push('')
  }

  if (info) {
    lines.push('--- PCB Information ---')
    lines.push(`PCB Name: ${info.pcbName}`)
    lines.push(`Customer Reference: ${info.customerRef}`)
    lines.push(`Date: ${info.date}`)
    lines.push(`Revision: ${info.revision}`)
    lines.push(`Layers: ${info.layers}`)
    lines.push('')
  }

  if (layers && layers.length > 0) {
    const partNumber = sanitizeForFilename(info?.pcbName, 'PCB')
    lines.push('--- Files ---')
    lines.push(`${partNumber}_Panel_Border.gerber - Panel outline (border only)`)
    if (config.enableVScoreLayer && panel.vScoreLines.length > 0) {
      lines.push(`${partNumber}_VScore.gerber - V-score alignment layer (score lines + rib marks)`)
    }
    const hasDrills = layers.some(l => l.type === 'drill')
    if (hasDrills) {
      lines.push(`${partNumber}_Drill.drl - Panelized drill file (Excellon)`)
    }
    if (routing && routing.paths.length > 0) {
      lines.push(`${partNumber}_Route.gerber - Router tool paths as a Gerber layer`)
      lines.push(`${partNumber}_Route.rou - Excellon-format rout program (provisional dialect)`)
      if (!routing.config.mouseBiteInMainDrill && routing.tabs.some(t => t.holes.length > 0)) {
        lines.push(`${partNumber}_MouseBites.drl - Break-away perforation holes (NPTH)`)
      }
    }
    // One line per MERGED output file, not per LayerFile — with 2+ designs,
    // several designs' LayerFiles collapse into the same output file (see
    // exportPanelizedGerbers' merge-group loop), so this must dedupe by the
    // same key that loop merges on or a 2-design panel would list
    // "Top_Copper.gerber" twice for one actual file.
    const seenNames = new Set<string>()
    for (const layer of layers) {
      const descriptiveName = generateDescriptiveLayerName(layer)
      if (seenNames.has(descriptiveName)) continue
      seenNames.add(descriptiveName)
      lines.push(`${partNumber}_${descriptiveName}.gerber - Panelized ${descriptiveName}`)
    }
    lines.push('')
  }

  return lines.join('\n')
}

/**
 * Generate a panelized Excellon drill file (.drl) from drill layer data.
 * Produces output matching CAM350's native drill format exactly.
 *
 * CAM350 reference format:
 *   M48
 *   METRIC,TZ
 *   VER,1
 *   FMAT,2
 *   T01C3.2F42B423S6H2000
 *   T02C1.702F42B423S6H2000
 *   DETECT,ON
 *   ATC,ON
 *   %
 *   T10
 *   X29300Y30800
 *   ...
 *   M30
 *
 * Key CAM350 requirements:
 * - NO comment lines between M48 and %
 * - TZ (trailing zero) suppression
 * - DETECT,ON and ATC,ON before %
 * - Tool defs include F/B/S/H parameters
 * - No G90/G05 in body
 * - M30 to end
 */
export function generatePINNDrill(
  panel: PanelResult,
  config: PanelConfig
): string {
  const drillFmt = resolveExportDrillFormat(config.drillFormat, panel, 'PINN Export')

  const lines: string[] = []

  // Header — matches CAM350's exact format: M48, UNIT+ZS, VER, FMAT
  const headerLines = generateDrillFormatHeader(drillFmt)
  lines.push(...headerLines)

  // Only include tooling and reference holes (not PCB drill holes)
  const toolDiameters: number[] = []
  const seenDiameters = new Set<number>()

  if (config.enableToolingHoles) {
    // Add tooling hole diameters
    if (!seenDiameters.has(config.toolingHoleDiameter)) {
      toolDiameters.push(config.toolingHoleDiameter)
      seenDiameters.add(config.toolingHoleDiameter)
    }
    // Add reference hole diameters
    if (!seenDiameters.has(config.referenceHoleDiameter)) {
      toolDiameters.push(config.referenceHoleDiameter)
      seenDiameters.add(config.referenceHoleDiameter)
    }
  }

  // Sort by diameter
  toolDiameters.sort((a, b) => a - b)

  lines.push(...emitExcellonToolBlock(toolDiameters, drillFmt))

  // Helper to get T-code for a diameter
  function getTCode(dia: number): string {
    const idx = toolDiameters.indexOf(dia)
    if (idx >= 0) return 'T' + (idx + 1).toString().padStart(2, '0')
    return 'T01'
  }

  const fmtCoord = (v: number) => formatDrillCoordinate(v, drillFmt)

  // Only tooling and reference holes (no PCB drill hits)
  if (config.enableToolingHoles) {
    const toolingByDia = new Map<number, PanelResult['toolingHoles']>()
    for (const hole of panel.toolingHoles) {
      if (!toolingByDia.has(hole.diameter)) {
        toolingByDia.set(hole.diameter, [])
      }
      toolingByDia.get(hole.diameter)!.push(hole)
    }

    for (const [dia, holes] of toolingByDia) {
      const tCode = getTCode(dia)
      lines.push(tCode)
      for (const hole of holes) {
        lines.push(`X${fmtCoord(hole.x)}Y${fmtCoord(hole.y)}`)
      }
    }
  }

  // End program — M30 only, no G05 (matching CAM350 reference)
  lines.push('M30')

  return lines.join('\n')
}

export function generatePanelizedDrill(
  drillLayers: LayerFile[],
  panel: PanelResult,
  config: PanelConfig,
  globalBaseOffset?: BaseOffset,
  /** Mouse-bite perforations, only when the user opted to fold them in here
   *  rather than into their own file. Omitted by default, so this function's
   *  output stays byte-identical to before routing existed. */
  mouseBiteHoles?: { x: number; y: number; diameter: number }[],
  /** Per-design datum + placement scoping, keyed by `LayerFile.designId`.
   *  When provided, each drill layer is only stamped at ITS OWN design's
   *  placements using ITS OWN datum — never every design's, and never
   *  another design's offset. Omitted (or a layer's designId missing from
   *  the map) falls back to `globalBaseOffset` + every `panel.placements`,
   *  exactly today's single-design behavior — this parameter is purely
   *  additive. */
  perDesignBaseOffset?: Map<string, BaseOffset>
): string {
  const drillFmt = resolveExportDrillFormat(config.drillFormat, panel, 'Export')

  const lines: string[] = []

  // Header — matches CAM350's exact format: M48, UNIT+ZS, VER, FMAT
  const headerLines = generateDrillFormatHeader(drillFmt)
  lines.push(...headerLines)

  // Collect unique tool diameters from all drill layers (in mm)
  const toolDiameters: number[] = []
  const seenDiameters = new Set<number>()

  for (const dl of drillLayers) {
    if (!dl.parsedLayer || !dl.parsedLayer.apertures) continue
    for (const apt of dl.parsedLayer.apertures.values()) {
      const dia = extractDrillDiameter(apt)
      if (dia > 0 && !seenDiameters.has(dia)) {
        seenDiameters.add(dia)
        toolDiameters.push(dia)
      }
    }
  }

  // Add tooling hole diameters from panel config
  if (config.enableToolingHoles) {
    if (!seenDiameters.has(config.toolingHoleDiameter)) {
      toolDiameters.push(config.toolingHoleDiameter)
      seenDiameters.add(config.toolingHoleDiameter)
    }
    if (!seenDiameters.has(config.referenceHoleDiameter)) {
      toolDiameters.push(config.referenceHoleDiameter)
      seenDiameters.add(config.referenceHoleDiameter)
    }
  }

  // Mouse-bite diameters, only when the user folded them into this program
  if (mouseBiteHoles) {
    for (const h of mouseBiteHoles) {
      if (h.diameter > 0 && !seenDiameters.has(h.diameter)) {
        seenDiameters.add(h.diameter)
        toolDiameters.push(h.diameter)
      }
    }
  }

  // Sort by diameter
  toolDiameters.sort((a, b) => a - b)

  lines.push(...emitExcellonToolBlock(toolDiameters, drillFmt))

  // Helper to get T-code for a diameter
  function getTCode(dia: number): string {
    const idx = toolDiameters.indexOf(dia)
    if (idx >= 0) return 'T' + (idx + 1).toString().padStart(2, '0')
    return 'T01'
  }

  const fmtCoord = (v: number) => formatDrillCoordinate(v, drillFmt)
  const slotDrill = resolveSlotDrillSettings(config)

  // Drill hits from drill layers — repeat for each panel position
  for (const dl of drillLayers) {
    if (!dl.parsedLayer) continue

    for (const cmd of dl.parsedLayer.commands) {
      if (cmd.type === 'flash' && cmd.apertureCode !== null && cmd.coordinate) {
        const apt = dl.parsedLayer.apertures.get(cmd.apertureCode)
        if (!apt) continue
        const dia = extractDrillDiameter(apt)
        if (dia <= 0) continue

        const tCode = getTCode(dia)
        // Emit T-code for each hit
        lines.push(tCode)

        // Generate coordinates for each panel position — this design's own
        // datum + own placements when perDesignBaseOffset is provided,
        // else today's single global offset + every placement.
        const designOffset = perDesignBaseOffset && dl.designId ? perDesignBaseOffset.get(dl.designId) : undefined
        const boX = designOffset ? designOffset.x : globalBaseOffset ? globalBaseOffset.x : (dl.parsedLayer.bounds ? -dl.parsedLayer.bounds.minX : 0)
        const boY = designOffset ? designOffset.y : globalBaseOffset ? globalBaseOffset.y : (dl.parsedLayer.bounds ? -dl.parsedLayer.bounds.minY : 0)
        const positions = perDesignBaseOffset && dl.designId ? panel.placements.filter(p => p.designId === dl.designId) : panel.placements

        for (const pos of positions) {
          const x = (cmd.coordinate.x || 0) + pos.x + boX
          const y = (cmd.coordinate.y || 0) + pos.y + boY
          lines.push(`X${fmtCoord(x)}Y${fmtCoord(y)}`)
        }
      }
    }
  }

  // Milled slots (Excellon G85) — same panel-position repeat as flash hits
  // above, but each slot needs BOTH endpoints translated, not just one
  // point. Kept as a separate pass because slots live outside `commands`
  // (see `DrillSlot`'s own docs in gerber-parser.ts) — folding them into
  // the flash loop above would require every reader of that loop to first
  // check "is this actually a slot", which is exactly the kind of silent
  // cross-contamination that design avoids.
  for (const dl of drillLayers) {
    if (!dl.parsedLayer?.drillSlots?.length) continue

    const designOffset = perDesignBaseOffset && dl.designId ? perDesignBaseOffset.get(dl.designId) : undefined
    const boX = designOffset ? designOffset.x : globalBaseOffset ? globalBaseOffset.x : (dl.parsedLayer.bounds ? -dl.parsedLayer.bounds.minX : 0)
    const boY = designOffset ? designOffset.y : globalBaseOffset ? globalBaseOffset.y : (dl.parsedLayer.bounds ? -dl.parsedLayer.bounds.minY : 0)
    const positions = perDesignBaseOffset && dl.designId ? panel.placements.filter(p => p.designId === dl.designId) : panel.placements

    for (const slot of dl.parsedLayer.drillSlots) {
      if (slot.diameterMm <= 0) continue
      const tCode = getTCode(slot.diameterMm)
      lines.push(tCode)

      // Slots-as-drills (the default): the same tool, but a row of overlapping
      // ROUND hits along the slot's centreline instead of one G85 line — for
      // shops whose drilling machine can only drill. Reported live as "drill
      // slots are replaced by two drills" (the parser was reading only the two
      // endpoints as holes) and "we need drill slots to output multiple drills
      // in the export panel". The hit list is computed ONCE in the slot's own
      // (layer-local) frame and then translated per placement, so every
      // placement gets an identical, correctly-registered set.
      if (slotDrill.asDrills) {
        const localHits = slotDrillPoints(slot, slot.diameterMm, slotDrill.pitchRatio)
        for (const pos of positions) {
          for (const p of localHits) {
            lines.push(`X${fmtCoord(p.x + pos.x + boX)}Y${fmtCoord(p.y + pos.y + boY)}`)
          }
        }
        continue
      }

      for (const pos of positions) {
        const sx = slot.start.x + pos.x + boX
        const sy = slot.start.y + pos.y + boY
        const ex = slot.end.x + pos.x + boX
        const ey = slot.end.y + pos.y + boY
        lines.push(`X${fmtCoord(sx)}Y${fmtCoord(sy)}G85X${fmtCoord(ex)}Y${fmtCoord(ey)}`)
      }
    }
  }

  // Tooling and reference holes
  if (config.enableToolingHoles) {
    const toolingByDia = new Map<number, PanelResult['toolingHoles']>()
    for (const hole of panel.toolingHoles) {
      if (!toolingByDia.has(hole.diameter)) {
        toolingByDia.set(hole.diameter, [])
      }
      toolingByDia.get(hole.diameter)!.push(hole)
    }

    for (const [dia, holes] of toolingByDia) {
      const tCode = getTCode(dia)
      lines.push(tCode)
      for (const hole of holes) {
        lines.push(`X${fmtCoord(hole.x)}Y${fmtCoord(hole.y)}`)
      }
    }
  }

  // Mouse-bite perforations, grouped by diameter (coordinates already
  // panel-absolute, so they need no per-position offsetting)
  if (mouseBiteHoles && mouseBiteHoles.length > 0) {
    const bitesByDia = new Map<number, typeof mouseBiteHoles>()
    for (const h of mouseBiteHoles) {
      if (!bitesByDia.has(h.diameter)) bitesByDia.set(h.diameter, [])
      bitesByDia.get(h.diameter)!.push(h)
    }
    for (const [dia, holes] of bitesByDia) {
      lines.push(getTCode(dia))
      for (const h of holes) {
        lines.push(`X${fmtCoord(h.x)}Y${fmtCoord(h.y)}`)
      }
    }
  }

  // End program — M30 only, no G05 (matching CAM350 reference)
  lines.push('M30')

  return lines.join('\n')
}

/**
 * Meta-panelization batch drill file — the array-tiled equivalent of
 * `generatePanelizedDrill`, but built from already-collected, already-tiled
 * `{diameterMm, holes}[]`/`{diameterMm, slots}[]` groups (see
 * `tileHolesAcrossArray`/`tileSlotsAcrossArray` in `panel-array.ts`) instead
 * of walking `LayerFile[]` apertures directly — the caller (the store action)
 * has already merged the customer's own component holes with the panel's
 * tooling/reference holes by diameter, so this function only needs to know
 * about diameters and coordinates, not where they came from.
 */
export function generateMetaPanelDrill(
  holeGroups: { diameterMm: number; holes: { x: number; y: number }[] }[],
  slotGroups: { diameterMm: number; slots: { start: { x: number; y: number }; end: { x: number; y: number } }[] }[],
  drillFormat: DrillFormatConfig,
  panelArray: PanelArrayResult
): string {
  const drillFmt = resolveExportDrillFormat(
    drillFormat,
    { panelWidth: panelArray.sheetWidthMm, panelHeight: panelArray.sheetHeightMm },
    'Meta-Panel Export'
  )

  const lines: string[] = []
  lines.push(...generateDrillFormatHeader(drillFmt))

  const diameters = [...new Set([
    ...holeGroups.map(g => g.diameterMm),
    ...slotGroups.map(g => g.diameterMm),
  ])].sort((a, b) => a - b)
  lines.push(...emitExcellonToolBlock(diameters, drillFmt))

  const fmtCoord = (v: number) => formatDrillCoordinate(v, drillFmt)
  const getTCode = (dia: number): string => {
    const idx = diameters.indexOf(dia)
    return 'T' + (idx >= 0 ? idx + 1 : 1).toString().padStart(2, '0')
  }

  for (const g of holeGroups) {
    if (g.holes.length === 0) continue
    lines.push(getTCode(g.diameterMm))
    for (const h of g.holes) lines.push(`X${fmtCoord(h.x)}Y${fmtCoord(h.y)}`)
  }

  for (const g of slotGroups) {
    if (g.slots.length === 0) continue
    lines.push(getTCode(g.diameterMm))
    for (const s of g.slots) {
      lines.push(`X${fmtCoord(s.start.x)}Y${fmtCoord(s.start.y)}G85X${fmtCoord(s.end.x)}Y${fmtCoord(s.end.y)}`)
    }
  }

  lines.push('M30')
  return lines.join('\n')
}

/**
 * Panelized drill hole positions grouped by diameter, in panel-absolute mm.
 *
 * Extracted from the per-diameter loop inside `generatePanelizedDrill` so the
 * G-code layer (`routing/gcode.ts`) can drill the customer's own imported
 * holes — not just mouse bites — without duplicating the flash-command walk
 * or the panel-position repeat logic.
 */
export function collectPanelizedDrillHoles(
  drillLayers: LayerFile[],
  panel: PanelResult,
  globalBaseOffset?: BaseOffset
): { diameterMm: number; holes: { x: number; y: number }[] }[] {
  const byDia = new Map<number, { x: number; y: number }[]>()

  for (const dl of drillLayers) {
    if (!dl.parsedLayer) continue
    const boX = globalBaseOffset ? globalBaseOffset.x : (dl.parsedLayer.bounds ? -dl.parsedLayer.bounds.minX : 0)
    const boY = globalBaseOffset ? globalBaseOffset.y : (dl.parsedLayer.bounds ? -dl.parsedLayer.bounds.minY : 0)

    for (const cmd of dl.parsedLayer.commands) {
      if (cmd.type !== 'flash' || cmd.apertureCode === null || !cmd.coordinate) continue
      const apt = dl.parsedLayer.apertures.get(cmd.apertureCode)
      if (!apt) continue
      const dia = extractDrillDiameter(apt)
      if (dia <= 0) continue

      if (!byDia.has(dia)) byDia.set(dia, [])
      const holes = byDia.get(dia)!
      for (const pos of panel.placements) {
        holes.push({
          x: (cmd.coordinate.x || 0) + pos.x + boX,
          y: (cmd.coordinate.y || 0) + pos.y + boY,
        })
      }
    }
  }

  return [...byDia.entries()]
    .sort(([a], [b]) => a - b)
    .map(([diameterMm, holes]) => ({ diameterMm, holes }))
}

/**
 * Panelized drill SLOT positions grouped by diameter, in panel-absolute mm —
 * the slot equivalent of `collectPanelizedDrillHoles` above, for the same
 * reason (shared by the panelized Excellon drill file and the G-code layer,
 * without duplicating the panel-position repeat logic). Each slot carries
 * both its start and end point, translated together by the same offset.
 */
export function collectPanelizedDrillSlots(
  drillLayers: LayerFile[],
  panel: PanelResult,
  globalBaseOffset?: BaseOffset
): { diameterMm: number; slots: { start: { x: number; y: number }; end: { x: number; y: number } }[] }[] {
  const byDia = new Map<number, { start: { x: number; y: number }; end: { x: number; y: number } }[]>()

  for (const dl of drillLayers) {
    if (!dl.parsedLayer?.drillSlots?.length) continue
    const boX = globalBaseOffset ? globalBaseOffset.x : (dl.parsedLayer.bounds ? -dl.parsedLayer.bounds.minX : 0)
    const boY = globalBaseOffset ? globalBaseOffset.y : (dl.parsedLayer.bounds ? -dl.parsedLayer.bounds.minY : 0)

    for (const slot of dl.parsedLayer.drillSlots) {
      if (slot.diameterMm <= 0) continue
      if (!byDia.has(slot.diameterMm)) byDia.set(slot.diameterMm, [])
      const slots = byDia.get(slot.diameterMm)!
      for (const pos of panel.placements) {
        slots.push({
          start: { x: slot.start.x + pos.x + boX, y: slot.start.y + pos.y + boY },
          end: { x: slot.end.x + pos.x + boX, y: slot.end.y + pos.y + boY },
        })
      }
    }
  }

  return [...byDia.entries()]
    .sort(([a], [b]) => a - b)
    .map(([diameterMm, slots]) => ({ diameterMm, slots }))
}

/**
 * Extract drill diameter from a parsed Gerber aperture definition.
 * Uses the aperture's width field (diameter for circles).
 */
function extractDrillDiameter(apt: { shape?: string; width?: number } | undefined): number {
  if (!apt) return 0
  // For circular apertures, width IS the diameter
  if (apt.shape === 'circle' && apt.width !== undefined && apt.width > 0) {
    return apt.width
  }
  // For other shapes, use width as fallback
  if (apt.width !== undefined && apt.width > 0) {
    return apt.width
  }
  return 0
}
