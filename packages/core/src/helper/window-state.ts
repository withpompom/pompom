import { z } from "zod";

/** The window's outer frame in screen points, and WebKit's page zoom (Dock step 3.8). */
export const WINDOW_STATE = z
  .object({
    x: z.number().int().safe(),
    y: z.number().int().safe(),
    width: z.number().int().positive().safe(),
    height: z.number().int().positive().safe(),
    zoom: z.number().min(0.5).max(3),
    screen: z.string().min(1).max(128).optional(),
  })
  .strict();

export const WINDOW_SLOT = z.number().int().min(0).max(2);
export const WINDOW_STATE_EVENT = WINDOW_STATE.extend({ slot: WINDOW_SLOT }).strict();
export const WINDOW_STATES = z
  .object({
    version: z.literal(1),
    slots: z
      .object({
        0: WINDOW_STATE.optional(),
        1: WINDOW_STATE.optional(),
        2: WINDOW_STATE.optional(),
      })
      .strict(),
  })
  .strict();

export type WindowState = z.infer<typeof WINDOW_STATE>;
export type WindowSlot = 0 | 1 | 2;
export type WindowStates = z.infer<typeof WINDOW_STATES>;
