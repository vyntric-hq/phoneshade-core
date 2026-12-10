import type { PresetId } from "@phoneshade/catalog";
import type { Tx } from "../db.js";

/** A level plus the person's own switches, kept under a name (Pro). */
export interface SavedSetup {
  id: string;
  name: string;
  preset: PresetId;
  turnedOn: string[];
  turnedOff: string[];
  createdAt: Date;
}

/** A phone keeps at most this many; the list is always read whole. */
export const MAX_SAVED_SETUPS = 8;

export async function list(tx: Tx, enrollmentId: string): Promise<SavedSetup[]> {
  return tx<SavedSetup[]>`
    SELECT id, name, preset, turned_on, turned_off, created_at FROM shade.saved_setups
    WHERE enrollment_id = ${enrollmentId} ORDER BY created_at, id LIMIT ${MAX_SAVED_SETUPS}`;
}

export async function find(tx: Tx, enrollmentId: string, id: string): Promise<SavedSetup | null> {
  const rows = await tx<SavedSetup[]>`
    SELECT id, name, preset, turned_on, turned_off, created_at FROM shade.saved_setups
    WHERE enrollment_id = ${enrollmentId} AND id = ${id}`;
  return rows[0] ?? null;
}

/** Saving under a name already in use replaces that setup, so saving twice is the same as saving once. */
export async function save(
  tx: Tx,
  enrollmentId: string,
  s: { id: string; name: string; preset: PresetId; turnedOn: string[]; turnedOff: string[] },
): Promise<void> {
  await tx`
    INSERT INTO shade.saved_setups (id, enrollment_id, name, preset, turned_on, turned_off)
    VALUES (${s.id}, ${enrollmentId}, ${s.name}, ${s.preset}, ${s.turnedOn}, ${s.turnedOff})
    ON CONFLICT (enrollment_id, name) DO UPDATE SET
      preset = EXCLUDED.preset, turned_on = EXCLUDED.turned_on, turned_off = EXCLUDED.turned_off`;
}

export async function remove(tx: Tx, enrollmentId: string, id: string): Promise<boolean> {
  const rows = await tx`DELETE FROM shade.saved_setups WHERE enrollment_id = ${enrollmentId} AND id = ${id} RETURNING id`;
  return rows.length > 0;
}
