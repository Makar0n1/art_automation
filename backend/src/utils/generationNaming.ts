/**
 * Generation naming
 * Generations get a display name unique within their project. An empty name
 * falls back to "Untitled". On collision a numeric suffix is appended:
 *   "My Article", "My Article 1", "My Article 2", …
 * (first occurrence keeps the base name; each following duplicate gets the next index)
 * @module utils/generationNaming
 */

import { Generation } from '../models/index.js';
import { logger } from './logger.js';

export const UNTITLED = 'без названия';

/**
 * Resolve a unique name within a project given the already-taken names.
 * @param rawName user-entered name (may be empty/undefined)
 * @param takenNames names already used in the same project
 */
export const resolveUniqueName = (
  rawName: string | undefined | null,
  takenNames: Iterable<string>
): string => {
  const base = (rawName?.trim()) || UNTITLED;
  const taken = new Set(takenNames);
  if (!taken.has(base)) return base;
  let i = 1;
  while (taken.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
};

/**
 * Soft migration: backfill `name` for generations that don't have one yet.
 * Legacy docs are named after their main keyword and deduplicated per project,
 * oldest first. Idempotent — only touches docs with an empty/missing name.
 */
export const backfillGenerationNames = async (): Promise<void> => {
  const projectIds = await Generation.distinct('projectId', {
    $or: [{ name: { $exists: false } }, { name: '' }, { name: null }],
  });

  if (projectIds.length === 0) return;

  let updated = 0;
  for (const projectId of projectIds) {
    // Load every generation in the project so we can dedup against existing names.
    const gens = await Generation.find({ projectId })
      .sort({ createdAt: 1 })
      .select('name config.mainKeyword')
      .lean();

    const taken = new Set<string>();
    for (const g of gens) {
      if (g.name) taken.add(g.name);
    }

    for (const g of gens) {
      if (g.name) continue; // already named
      const base = g.config?.mainKeyword || UNTITLED;
      const finalName = resolveUniqueName(base, taken);
      taken.add(finalName);
      await Generation.updateOne({ _id: g._id }, { $set: { name: finalName } });
      updated++;
    }
  }

  if (updated > 0) {
    logger.info(`🏷️  Backfilled names for ${updated} generation(s) across ${projectIds.length} project(s)`);
  }
};
