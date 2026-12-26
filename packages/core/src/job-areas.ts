// Where in the store someone works: Kitchen, Bar, Front counter. A store lists its own areas, a person has the ones they
// can work, and a shift can have one. All of it is optional: a store without areas never sees any of this, and an area
// never changes hours or pay. Pure, shared by the API and the browser.

export interface JobArea {
  areaId: string;
  name: string;
}

// Plenty for a big venue, few enough to pick from at a glance
export const STORE_AREAS_CEILING = 12;
export const AREA_NAME_CEILING = 30;

const AREA_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

type Refusal = { ok: false; message: string };

// Reads a store's whole list, [{ areaId, name }], areaId null for a new one. Saved ones keep their id through a rename, so
// people and shifts still point at them. Leaving one out takes it off the list.
export function readStoreAreas(raw: unknown, saved: readonly JobArea[], newId: () => string): { ok: true; areas: JobArea[] } | Refusal {
  if (!Array.isArray(raw)) return { ok: false, message: "Areas must be a list" };
  if (raw.length > STORE_AREAS_CEILING) return { ok: false, message: `A store can have up to ${STORE_AREAS_CEILING} areas` };
  const areas: JobArea[] = [];
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const item of raw as unknown[]) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return { ok: false, message: "Each area must have a name" };
    const { areaId, name, ...others } = item as Record<string, unknown>;
    if (Object.keys(others).length > 0) return { ok: false, message: `Unknown field: ${Object.keys(others)[0]}` };
    if (typeof name !== "string") return { ok: false, message: "Each area must have a name" };
    const words = name.replace(/[\s\p{Cc}]+/gu, " ").trim();
    if (words === "" || [...words].length > AREA_NAME_CEILING) return { ok: false, message: `An area's name must be 1 to ${AREA_NAME_CEILING} characters` };
    if (names.has(words.toLowerCase())) return { ok: false, message: `There are two areas called ${words}` };
    if (areaId !== null && (typeof areaId !== "string" || ids.has(areaId) || !saved.some((area) => area.areaId === areaId))) {
      return { ok: false, message: "One of the areas was changed somewhere else. Reload and try again" };
    }
    const id = areaId ?? newId();
    names.add(words.toLowerCase());
    ids.add(id);
    areas.push({ areaId: id, name: words });
  }
  return { ok: true, areas };
}

// Reads the areas a person can work. An empty list means anywhere.
export function readAreaIds(raw: unknown): { ok: true; areaIds: string[] } | Refusal {
  if (!Array.isArray(raw) || raw.length > STORE_AREAS_CEILING || raw.some((id) => typeof id !== "string" || !AREA_ID_PATTERN.test(id))) {
    return { ok: false, message: "Areas must be a list of this store's areas" };
  }
  return { ok: true, areaIds: [...new Set(raw as string[])] };
}

// Reads the one area of a shift, null for none
export function readAreaId(raw: unknown): { ok: true; areaId: string | null } | Refusal {
  if (raw === null || (typeof raw === "string" && AREA_ID_PATTERN.test(raw))) return { ok: true, areaId: raw };
  return { ok: false, message: "areaId must be one of this store's areas, or null" };
}

// The ones the store still has. An area taken off the list stops counting without anyone having to edit people.
export function liveAreaIds(areaIds: readonly string[] | null | undefined, areas: readonly JobArea[] | null | undefined): string[] {
  return (areaIds ?? []).filter((id) => areas?.some((area) => area.areaId === id));
}

// Whether someone can work a shift there. No areas picked means anywhere, and a shift with no area suits anyone.
export function worksInArea(areaIds: readonly string[] | null | undefined, areaId: string | null | undefined): boolean {
  return !areaId || !areaIds || areaIds.length === 0 || areaIds.includes(areaId);
}

// The area a shift gets when nobody picks one: the saved shift's, or else the only one the person works in
export function defaultArea(
  areas: readonly JobArea[] | null | undefined,
  templateAreaId: string | null | undefined,
  personAreaIds: readonly string[] | null | undefined,
): JobArea | undefined {
  const own = liveAreaIds(personAreaIds, areas);
  const id = liveAreaIds(templateAreaId ? [templateAreaId] : [], areas)[0] ?? (own.length === 1 ? own[0] : undefined);
  return areas?.find((area) => area.areaId === id);
}

// Copied onto a roster shift with its name, so an area taken off the list later still reads right on old rosters
export function copiedArea(source: { area?: JobArea | null }): { area?: JobArea } {
  return source.area ? { area: { areaId: source.area.areaId, name: source.area.name } } : {};
}

// The same place. A renamed area is still the same one.
export function sameArea(left: { area?: JobArea | null }, right: { area?: JobArea | null }): boolean {
  return (left.area?.areaId ?? null) === (right.area?.areaId ?? null);
}

// The name as it is now, or as it was when an area has since been taken off the list
export function areaNameOf(area: JobArea | null | undefined, areas: readonly JobArea[] | null | undefined): string | null {
  if (!area) return null;
  return areas?.find((one) => one.areaId === area.areaId)?.name ?? area.name;
}
