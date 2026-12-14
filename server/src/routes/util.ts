import { z } from 'zod';

export const uuid = z.string().uuid();
export const idParams = z.object({ id: uuid });
export const priority = z.enum(['niedrig', 'normal', 'hoch', 'kritisch']);
export const isoDate = z.string().datetime({ offset: true }).transform((s) => new Date(s));
export const nullableDate = isoDate.nullable();
