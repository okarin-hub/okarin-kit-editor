import { KitProject, SavedProjectMeta } from '@/types/project';
import {
  KitPartId,
  KitPartConfig,
  KitGraphicItem,
  PlayerMarkingsConfig,
  BaseTexture,
  TemplateBundle,
  FabricConfig,
} from '@/types/kit';
import type { FontsetSettings } from '@/components/ui/FontsetModal';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { idbDel, idbGet, idbSet } from '@/services/idbStore';

const STORAGE_KEYS = {
  PROJECTS_LIST: 'pes_kit_creator_saved_projects',
  AUTOSAVE: 'pes_kit_creator_autosave',
  BASE_TEXTURE: 'pes_kit_creator_base_texture',
  PATTERN_MASK: 'pes_kit_creator_pattern_mask',
  TEMPLATE: 'pes_kit_creator_template',
  KITSERVER_CONFIG: 'pes_kit_creator_kitserver_config',
  FONTSET: 'pes_kit_creator_fontset',
};

// Saved kits and the large autosave parts (logos, template, imported design, eraser mask) live in IndexedDB:
// localStorage holds only about 5 MB per origin, which a kit with a few logos passes (the save then failed with
// QuotaExceededError, and the autosave was silently lost). Small settings stay in localStorage.
const IDB = {
  PROJECTS: 'projects',
  project: (id: string) => `project:${id}`,
  AUTOSAVE: 'autosave',
  TEMPLATE: 'template',
  BASE_TEXTURE: 'baseTexture',
  PATTERN_MASK: 'patternMask',
};
const updatedOf = (p: { updatedAt?: string } | undefined | null) => p?.updatedAt ?? '';

let moved: Promise<void> | null = null;
/**
 * Moves what older versions kept in localStorage into IndexedDB, once per app start (the Windows app may merge
 * projects from an older port into localStorage before the page opens). A kit already in IndexedDB is replaced only
 * by a newer copy; a key leaves localStorage only after it is written to IndexedDB.
 */
function moveFromLocalStorage(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  return (moved ??= (async () => {
    const take = async (lsKey: string, write: (raw: string) => Promise<void>) => {
      try {
        const raw = localStorage.getItem(lsKey);
        if (raw == null) return;
        await write(raw);
        localStorage.removeItem(lsKey);
      } catch (e) {
        console.error(`Moving ${lsKey} to IndexedDB failed:`, e);
      }
    };
    let lsList: SavedProjectMeta[] = [];
    try {
      lsList = JSON.parse(localStorage.getItem(STORAGE_KEYS.PROJECTS_LIST) ?? '[]');
    } catch {
      /* a broken list: its projects are still found below by key */
    }
    const ids = new Set(lsList.map((m) => m.id));
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith('pes_kit_proj_')) ids.add(k.slice('pes_kit_proj_'.length));
    }
    for (const id of ids)
      await take(`pes_kit_proj_${id}`, async (raw) => {
        const p = JSON.parse(raw) as KitProject;
        const here = await idbGet<KitProject>(IDB.project(id));
        if (!here || updatedOf(p) > updatedOf(here)) await idbSet(IDB.project(id), p);
      });
    await take(STORAGE_KEYS.PROJECTS_LIST, async () => {
      const byId = new Map<string, SavedProjectMeta>();
      for (const m of [...((await idbGet<SavedProjectMeta[]>(IDB.PROJECTS)) ?? []), ...lsList]) {
        if (m?.id && updatedOf(m) >= updatedOf(byId.get(m.id))) byId.set(m.id, m);
      }
      // list only the kits whose data made it
      const metas: SavedProjectMeta[] = [];
      for (const m of byId.values()) if (await idbGet(IDB.project(m.id))) metas.push(m);
      metas.sort((a, b) => (updatedOf(b) > updatedOf(a) ? 1 : -1));
      await idbSet(IDB.PROJECTS, metas);
    });
    const keep = (lsKey: string, key: string, parse: boolean) =>
      take(lsKey, async (raw) => {
        if ((await idbGet(key)) === undefined) await idbSet(key, parse ? JSON.parse(raw) : raw);
      });
    await keep(STORAGE_KEYS.AUTOSAVE, IDB.AUTOSAVE, true);
    await keep(STORAGE_KEYS.TEMPLATE, IDB.TEMPLATE, true);
    await keep(STORAGE_KEYS.BASE_TEXTURE, IDB.BASE_TEXTURE, true);
    await keep(STORAGE_KEYS.PATTERN_MASK, IDB.PATTERN_MASK, false);
  })());
}

/** Reads a stored value (null when missing or when storage fails). */
async function load<T>(key: string): Promise<T | null> {
  if (typeof window === 'undefined') return null;
  try {
    await moveFromLocalStorage();
    return (await idbGet<T>(key)) ?? null;
  } catch (e) {
    console.error(`Failed to read ${key}:`, e);
    return null;
  }
}

/** Writes (or, with null, removes) a stored value; false when storage fails. */
async function store(key: string, value: unknown): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    await moveFromLocalStorage();
    if (value == null) await idbDel(key);
    else await idbSet(key, value);
    return true;
  } catch (e) {
    console.error(`Failed to save ${key}:`, e);
    return false;
  }
}

// 1. Get list of saved projects metadata
export async function getLocalProjectsList(): Promise<SavedProjectMeta[]> {
  return (await load<SavedProjectMeta[]>(IDB.PROJECTS)) ?? [];
}

// 2. Load single project by ID
export function getLocalProjectById(id: string): Promise<KitProject | null> {
  return load<KitProject>(IDB.project(id));
}

// 3. Save project locally
export async function saveProjectLocally(project: KitProject): Promise<boolean> {
  const projectWithDate = { ...project, updatedAt: new Date().toISOString() };
  if (!(await store(IDB.project(project.id), projectWithDate))) return false;
  const meta: SavedProjectMeta = {
    id: project.id,
    name: project.name,
    teamName: project.teamName,
    season: project.season,
    updatedAt: projectWithDate.updatedAt,
    thumbnail: project.thumbnail,
  };
  const list = (await getLocalProjectsList()).filter((p) => p.id !== project.id);
  return store(IDB.PROJECTS, [meta, ...list]);
}

// 4. Delete project locally
export async function deleteProjectLocally(id: string): Promise<boolean> {
  const list = (await getLocalProjectsList()).filter((p) => p.id !== id);
  return (await store(IDB.PROJECTS, list)) && store(IDB.project(id), null);
}

// 5. Download project file (.peskit / .json)
export function downloadPeskitFile(project: KitProject): void {
  const exportPayload = {
    ...project,
    version: '1.0',
    exportedAt: new Date().toISOString(),
  };

  // a Blob URL: a data: URL of a large kit (embedded logos, tens of MB) can fail to download
  const url = URL.createObjectURL(new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' }));
  const downloadAnchor = document.createElement('a');
  const safeFilename = (project.name || 'kit_project')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_');

  downloadAnchor.setAttribute('href', url);
  downloadAnchor.setAttribute('download', `${safeFilename}.peskit`);
  document.body.appendChild(downloadAnchor);
  downloadAnchor.click();
  downloadAnchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// 6. Parse uploaded .peskit / .json file
export function parsePeskitFile(file: File): Promise<KitProject> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const content = e.target?.result as string;
        const parsed = JSON.parse(content);

        // Basic structural validation
        if (!parsed.partsConfig) {
          throw new Error('Format file kit tidak valid: partsConfig tidak ditemukan.');
        }

        const project: KitProject = {
          id: parsed.id || `imported_${Date.now()}`,
          name: parsed.name || file.name.replace(/\.[^/.]+$/, ''),
          teamName: parsed.teamName || '',
          season: parsed.season || '',
          author: parsed.author || '',
          version: parsed.version || '1.0',
          createdAt: parsed.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          thumbnail: parsed.thumbnail,
          partsConfig: parsed.partsConfig,
          graphicItems: parsed.graphicItems || [],
          baseTexture: parsed.baseTexture || null,
          patternMask: parsed.patternMask || null,
          template: parsed.template || null,
          templateDef: parsed.templateDef || null,
          fabricConfig: parsed.fabricConfig,
          kitConfig: typeof parsed.kitConfig === 'string' ? parsed.kitConfig : undefined,
          fontset: parsed.fontset || null,
          markings: parsed.markings || {
            showPreview: true,
            includeInExport: false,
            playerName: 'RONALDO',
            playerNumber: '7',
            shortsNumber: '7',
            fontFamily: "'Impact', 'Arial Black', sans-serif",
            numberColor: '#ffffff',
            numberStrokeColor: '#1e293b',
            numberStrokeWidth: 2,
            nameColor: '#ffffff',
          },
        };

        resolve(project);
      } catch (err: any) {
        reject(new Error(err.message || 'Gagal membaca file proyek kit.'));
      }
    };
    reader.onerror = () => reject(new Error('Gagal membuka file.'));
    reader.readAsText(file);
  });
}

// 7. Autosave helpers
export type AutosaveState = {
  partsConfig: Record<KitPartId, KitPartConfig>;
  graphicItems: KitGraphicItem[];
  markings: PlayerMarkingsConfig;
  fabricConfig?: FabricConfig;
};

/** false when it could not be stored (the app then warns: the work is not kept across a restart). */
export function saveAutosaveState(state: AutosaveState): Promise<boolean> {
  return store(IDB.AUTOSAVE, state);
}

export function loadAutosaveState(): Promise<AutosaveState | null> {
  return load<AutosaveState>(IDB.AUTOSAVE);
}

export function saveKitConfigText(text: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEYS.KITSERVER_CONFIG, text);
  } catch (e) {
    // ignore quota errors
  }
}

export function saveFontsetSettings(settings: FontsetSettings | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (settings) localStorage.setItem(STORAGE_KEYS.FONTSET, JSON.stringify(settings));
  } catch (e) {
    // ignore quota errors
  }
}

export function loadFontsetSettings(): FontsetSettings | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.FONTSET);
    return raw ? (JSON.parse(raw) as FontsetSettings) : null;
  } catch (e) {
    return null;
  }
}

export function loadKitConfigText(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(STORAGE_KEYS.KITSERVER_CONFIG);
  } catch (e) {
    return null;
  }
}

// The imported design, the template and the pattern eraser mask are stored under their own keys
export function saveBaseTextureState(baseTexture: BaseTexture | null): Promise<boolean> {
  return store(IDB.BASE_TEXTURE, baseTexture);
}

export function loadBaseTextureState(): Promise<BaseTexture | null> {
  return load<BaseTexture>(IDB.BASE_TEXTURE);
}

export function saveTemplateState(bundle: TemplateBundle): Promise<boolean> {
  return store(IDB.TEMPLATE, bundle);
}

export async function loadTemplateState(): Promise<TemplateBundle | null> {
  const parsed = await load<TemplateBundle>(IDB.TEMPLATE);
  return parsed?.def && parsed?.state ? parsed : null;
}

export function savePatternMaskState(mask: string | null): Promise<boolean> {
  return store(IDB.PATTERN_MASK, mask);
}

export function loadPatternMaskState(): Promise<string | null> {
  return load<string>(IDB.PATTERN_MASK);
}

// 8. Supabase Cloud Sync (Optional)
export async function saveProjectToSupabase(project: KitProject): Promise<{ success: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return {
      success: false,
      message: 'Supabase belum dikonfigurasi di file .env.local.',
    };
  }

  try {
    const { error } = await supabase.from('kits').upsert({
      id: project.id,
      name: project.name,
      team_name: project.teamName,
      season: project.season,
      data: project,
      updated_at: new Date().toISOString(),
    });

    if (error) throw error;
    return { success: true, message: 'Kit berhasil disimpan ke cloud database Supabase!' };
  } catch (err: any) {
    return { success: false, message: err.message || 'Gagal menyimpan ke Supabase.' };
  }
}
