import { z } from "zod";

// Relocate validation schemas
export const renameSchema = z.object({
  source: z.string().min(1, "Source path is required").max(500, "Source path too long"),
  newName: z
    .string()
    .min(1, "New name is required")
    .max(255, "Name too long")
    .regex(/^[^<>:"\/\\|?*\u0000-\u001f]+$/, "Invalid characters in name")
    // `.` and `..` name the folder itself or its parent, and a leading dot
    // hides the note from the vault, so none of them is a rename.
    .refine((name) => !name.trim().startsWith("."), "A name cannot start with a dot"),
});

export const moveSchema = z.object({
  source: z.string().min(1, "Source path is required").max(500, "Source path too long"),
  // Empty means the vault root, which the destination picker offers.
  destination: z.string().max(500, "Destination path too long"),
});

export const copySchema = z.object({
  source: z.string().min(1, "Source path is required").max(500, "Source path too long"),
  // Empty means the vault root, which the destination picker offers.
  destination: z.string().max(500, "Destination path too long"),
});

export const trashRestoreSchema = z.object({
  id: z.string().min(1, "Trash entry ID is required"),
});

export const gitCommitSchema = z.object({
  message: z.string().optional(),
});

export type RelocateMode = "move" | "copy";

export function validateRelocateMode(mode: string): mode is RelocateMode {
  return ["move", "copy"].includes(mode);
}