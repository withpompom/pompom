import type { z } from "zod";
import type { Command } from "./registry.ts";

type FieldKind = "string" | "number" | "boolean" | "json";

/** The base type of a schema field, under any optional or default wrapper. */
export function kindOf(schema: z.ZodType): {
  kind: FieldKind;
  optional: boolean;
  /** A yes that has no no (`z.literal(true)`, such as capture submit's `private`): no --no- form. */
  yesOnly?: true;
  description?: string;
} {
  let s = schema;
  let optional = false;
  const description = s.description;
  for (;;) {
    const def = (s as unknown as { def: { type: string; innerType?: z.ZodType } }).def;
    if (def.type === "optional" || def.type === "default") {
      optional = true;
      s = def.innerType as z.ZodType;
    } else {
      const values = (s as unknown as { def: { values?: unknown[] } }).def.values;
      const yesOnly = def.type === "literal" && values?.length === 1 && values[0] === true;
      const kind =
        def.type === "number" || def.type === "int"
          ? "number"
          : def.type === "boolean" ||
              (def.type === "literal" && values?.every((v) => typeof v === "boolean"))
            ? "boolean"
            : def.type === "array"
              ? "json"
              : "string";
      return {
        kind,
        optional,
        ...(yesOnly ? { yesOnly: true as const } : {}),
        ...(description ? { description } : {}),
      };
    }
  }
}

export function fields(command: Command): [string, ReturnType<typeof kindOf>][] {
  const shape = (command.input as unknown as Partial<z.ZodObject>).shape as
    | Record<string, z.ZodType>
    | undefined;
  // An input that is not one object (a union, say) is never typed in: the command's `prepare`
  // makes it in the terminal's own process (capture screen), so it has no options of its own.
  if (!shape) return [];
  return Object.entries(shape).map(([name, s]) => [name, kindOf(s)]);
}

/** The options only the terminal takes (`--from`), never part of the command's own input. */
export function cliOnlyFields(command: Command): [string, ReturnType<typeof kindOf>][] {
  const shape = (command.cliOnly?.shape ?? {}) as Record<string, z.ZodType>;
  return Object.entries(shape).map(([name, s]) => [name, kindOf(s)]);
}

export const flag = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
