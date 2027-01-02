// Repository / project icon: either the project's raster image or a deterministic color-tinted
// rounded square carrying its monogram. Geometry, hashing, colors, and monogram rules match
// upstream `vendor/ait/apps/mobile/src/components/project-icon-view.tsx`,
// `styles/identity-colors.ts`, and `utils/display-initial.ts`.

import { colorScheme, computed, context, Image, linkedSignal, Text, View } from "nsh";

// ============================================================================
// Upstream Identity Color Palette & Deterministic Hash
// ============================================================================

/** Order is load-bearing: `deriveIdentityColorName` indexes into this array. */
export const IDENTITY_COLOR_NAMES = [
  "violet",
  "sky",
  "emerald",
  "orange",
  "pink",
  "indigo",
  "teal",
  "red",
  "amber",
  "blue",
] as const;

export type IdentityColorName = (typeof IDENTITY_COLOR_NAMES)[number];

const IDENTITY_COLORS: Record<IdentityColorName, string> = {
  violet: "#7a6aa8",
  sky: "#3d7ea6",
  emerald: "#388068",
  orange: "#a4673a",
  pink: "#b05c80",
  indigo: "#6a70b8",
  teal: "#368080",
  red: "#b06260",
  amber: "#8f7838",
  blue: "#5179b0",
};

const IDENTITY_FOREGROUND_LIGHT: Record<IdentityColorName, string> = {
  violet: "#6d49b5",
  sky: "#3d6985",
  emerald: "#3e6e5d",
  orange: "#845838",
  pink: "#974168",
  indigo: "#5251c2",
  teal: "#3e6d6c",
  red: "#9c4243",
  amber: "#716239",
  blue: "#39649e",
};

const IDENTITY_FOREGROUND_DARK: Record<IdentityColorName, string> = {
  violet: "#a392d5",
  sky: "#6aa6ce",
  emerald: "#6cae96",
  orange: "#cc8f64",
  pink: "#d87da3",
  indigo: "#9299d5",
  teal: "#6cacab",
  red: "#d88381",
  amber: "#b29d64",
  blue: "#7ba1d5",
};

function hashIdentityKey(key: string): number {
  let hash = 0;
  for (const character of key) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return hash;
}

export function deriveIdentityColorName(key: string): IdentityColorName {
  return IDENTITY_COLOR_NAMES[hashIdentityKey(key) % IDENTITY_COLOR_NAMES.length]!;
}

/** 14% alpha tile fill matching upstream `identityTileTint`. */
export function identityTileTint(name: IdentityColorName): string {
  return `${IDENTITY_COLORS[name]}24`;
}

export function identityForegroundColor(
  name: IdentityColorName,
  scheme: "light" | "dark",
): string {
  return scheme === "dark" ? IDENTITY_FOREGROUND_DARK[name] : IDENTITY_FOREGROUND_LIGHT[name];
}

// ============================================================================
// Upstream Monogram & Corner Geometry
// ============================================================================

const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const WORD_SEPARATOR = /[\s\-_.]+/u;
const STARTS_WITH_LETTER = /^\p{L}/u;

/** Strips leading `org/` segments so `"org/repo"` falls back to `"repo"` (upstream rule). */
export function projectIconPlaceholderLabel(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) return "";
  const segments = trimmed.split("/").filter(Boolean);
  return segments[segments.length - 1] || trimmed;
}

/** Up to two-character monogram matching upstream `projectMonogram`. */
export function projectMonogram(value: string): string {
  const name = projectIconPlaceholderLabel(value);
  const first = Array.from(name)[0] ?? "";
  if (!first || CJK_CHARACTER.test(first) || !LETTER_OR_DIGIT.test(first)) return first;
  const words = name.split(WORD_SEPARATOR).filter((word) => word.length > 0);
  const second = words.slice(1).find((word) => STARTS_WITH_LETTER.test(word));
  const characters = second
    ? [first, Array.from(second)[0] ?? ""]
    : Array.from(name)
        .filter((character) => LETTER_OR_DIGIT.test(character))
        .slice(0, 2);
  return characters.join("").toUpperCase();
}

const RADIUS_RATIO = 0.25;
const TWO_CHARACTER_MIN_SIZE = 24;

export function projectIconRadius(size: number): number {
  return Math.round(size * RADIUS_RATIO);
}

// ============================================================================
// Raster Format & Size Guard (512 KiB max; SVG/ICO safely fall back)
// ============================================================================

/** Matches upstream `MAX_ICON_BYTES = 512 * 1024` in `import-project-icon.ts`. */
export const MAX_PROJECT_ICON_BYTES = 512 * 1024;

/** Raster MIME types safely decodable by NSH `<Image>`. SVG and ICO fall back to monogram. */
const SUPPORTED_RASTER_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/avif",
]);

const SVG_MIME_TYPE = "image/svg+xml";

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

function decodedBase64Bytes(payload: string): number {
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.floor((payload.length * 3) / 4) - padding;
}

function decodeBase64Utf8(compact: string): string | null {
  try {
    const binary = atob(compact);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

function normalizeSvgMarkup(rawSvg: string): string | null {
  const trimmed = rawSvg.replace(/^\uFEFF/, "").trim();
  if (!trimmed || !/<svg[\s>]/i.test(trimmed)) return null;
  if (/<script[\s>]/i.test(trimmed)) return null;
  return `data:image/svg+xml,${encodeURIComponent(trimmed)}`;
}

/**
 * Validates raw `{ data, mimeType }` icon payload from the Host:
 * returns a normalized `data:` URI (raster base64 or safe SVG markup) or `null` if unsupported /
 * oversized.
 */
export function validateProjectIconPayload(
  icon: { readonly data: string; readonly mimeType: string } | null | undefined,
): string | null {
  if (!icon) return null;
  const mime = icon.mimeType.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  const compact = icon.data.replace(/\s+/g, "");
  if (!compact || compact.length % 4 !== 0 || !BASE64_PATTERN.test(compact)) return null;
  const bytes = decodedBase64Bytes(compact);
  if (bytes <= 0 || bytes > MAX_PROJECT_ICON_BYTES) return null;
  if (mime === SVG_MIME_TYPE) {
    const markup = decodeBase64Utf8(compact);
    return markup ? normalizeSvgMarkup(markup) : null;
  }
  if (!SUPPORTED_RASTER_MIME_TYPES.has(mime)) return null;
  return `data:${mime};base64,${compact}`;
}

/** Validates an already-formatted `data:` URI (supports raster + safe SVG; rejects ICO/oversized/malformed). */
export function sanitizeProjectIconDataUri(dataUri: string | null | undefined): string | null {
  if (!dataUri) return null;
  const trimmed = dataUri.trim();
  const base64Match = /^data:([^;,]+)(?:;[^;,]*)*;base64,(.*)$/is.exec(trimmed);
  if (base64Match) {
    const [, mimeType, data] = base64Match;
    if (!mimeType || !data) return null;
    return validateProjectIconPayload({ mimeType, data });
  }
  const svgMatch = /^data:image\/svg\+xml(?:;[^,]*)?,(.*)$/is.exec(trimmed);
  if (svgMatch) {
    const raw = svgMatch[1] ?? "";
    try {
      const decoded = decodeURIComponent(raw);
      if (new TextEncoder().encode(decoded).byteLength > MAX_PROJECT_ICON_BYTES) return null;
      return normalizeSvgMarkup(decoded);
    } catch {
      return null;
    }
  }
  return null;
}

// ============================================================================
// Project Icon Loader Context (wired in App.tsx to runtime ProjectIconCache)
// ============================================================================

export interface ProjectIconLookupTarget {
  readonly serverId: string;
  readonly projectId: string;
  readonly rootPath?: string;
  readonly iconRevision?: string;
  readonly customIconRevision?: string | null;
}

export interface ProjectIconLoader {
  /** Reactively reads the cached data URI for a project (triggering fetch if missing). */
  uriFor(target: ProjectIconLookupTarget): string | null;
  /** Drops cached entries for a project after its icon is uploaded or reset. */
  invalidate(serverId: string, projectId: string): void;
}

export const ProjectIconLoaderContext = context<ProjectIconLoader | undefined>(undefined);

export function useProjectIconLoader(): ProjectIconLoader | undefined {
  return ProjectIconLoaderContext();
}

// ============================================================================
// Visual Components (`ProjectIconView` & reactive `ProjectIcon`)
// ============================================================================

export interface ProjectIconViewProps {
  /** Validated or raw `data:<mime>;base64,...` URI, or `null` for monogram fallback. */
  readonly iconDataUri: string | null;
  /** Project display name (used for monogram fallback). */
  readonly name: string;
  /** Stable key used to hash the fallback tile color (defaults to `name`). */
  readonly projectKey?: string;
  /** Square size in points (e.g. 16 in sidebar, 24 in list, 36-40 in detail/edit). */
  readonly size: number;
  readonly testID?: string;
}

/** Pure visual project icon: rounded square raster image or color-tinted monogram fallback. */
export function ProjectIconView(props: ProjectIconViewProps) {
  const safeUri = computed(() => sanitizeProjectIconDataUri(props.iconDataUri));
  const loadFailed = linkedSignal(() => {
    void safeUri();
    return false;
  });

  const showImage = computed(() => safeUri() != null && !loadFailed());
  const colorName = computed(() => deriveIdentityColorName(props.projectKey || props.name));
  const radius = computed(() => projectIconRadius(props.size));
  const shownInitial = computed(() => {
    const mono = projectMonogram(props.name) || "?";
    return props.size < TWO_CHARACTER_MIN_SIZE ? (Array.from(mono)[0] ?? "?") : mono;
  });
  const fontSize = computed(() =>
    props.size < TWO_CHARACTER_MIN_SIZE
      ? Math.max(9, Math.round(props.size * 0.56))
      : Math.max(11, Math.round(props.size * 0.4)),
  );
  const fgColor = computed(() =>
    identityForegroundColor(colorName(), colorScheme() === "dark" ? "dark" : "light"),
  );

  return (
    <If
      when={showImage()}
      else={
        <View
          testID={props.testID ?? "project-icon-fallback"}
          class="shrink-0 items-center justify-center"
          style={{
            width: props.size,
            height: props.size,
            borderRadius: radius(),
            backgroundColor: identityTileTint(colorName()),
          }}
        >
          <Text
            style={{
              fontSize: fontSize(),
              lineHeight: Math.round(fontSize() * 1.15),
              fontWeight: "600",
              color: fgColor(),
            }}
          >
            {shownInitial()}
          </Text>
        </View>
      }
    >
      <View
        testID={props.testID ?? "project-icon-image"}
        class="shrink-0 overflow-hidden"
        style={{
          width: props.size,
          height: props.size,
          borderRadius: radius(),
        }}
      >
        <Image
          src={safeUri()!}
          style={{ width: props.size, height: props.size }}
          onError={() => loadFailed.set(true)}
        />
      </View>
    </If>
  );
}

export interface ProjectIconProps {
  readonly serverId: string;
  readonly projectId: string;
  readonly name: string;
  readonly rootPath?: string;
  readonly iconRevision?: string;
  readonly customIconRevision?: string | null;
  /** Additional Host copies of a merged repository; checked in order if the primary has no icon. */
  readonly copies?: readonly ProjectIconLookupTarget[];
  /** Optional explicit override URI (e.g. unsaved local upload preview). */
  readonly overrideUri?: string | null;
  readonly size: number;
  readonly testID?: string;
}

/**
 * Reactive project icon: resolves the repository/custom icon through `ProjectIconLoaderContext`
 * (when available) and falls back cleanly to the deterministic color-tinted monogram tile.
 */
export function ProjectIcon(props: ProjectIconProps) {
  const loader = useProjectIconLoader();
  const dataUri = computed(() => {
    if (props.overrideUri !== undefined) return props.overrideUri;
    if (!loader) return null;
    const primary: ProjectIconLookupTarget = {
      serverId: props.serverId,
      projectId: props.projectId,
      rootPath: props.rootPath,
      iconRevision: props.iconRevision,
      customIconRevision: props.customIconRevision,
    };
    const candidates =
      props.copies && props.copies.length > 0
        ? [
            ...props.copies.filter((c) => Boolean(c.customIconRevision || c.iconRevision)),
            ...props.copies.filter((c) => !c.customIconRevision && !c.iconRevision),
          ]
        : [primary];
    for (const target of candidates) {
      if (!target.serverId || !target.projectId) continue;
      const uri = loader.uriFor(target);
      if (uri) return uri;
    }
    return null;
  });

  return (
    <ProjectIconView
      iconDataUri={dataUri()}
      name={props.name}
      projectKey={`${props.serverId}:${props.projectId}`}
      size={props.size}
      testID={props.testID}
    />
  );
}
