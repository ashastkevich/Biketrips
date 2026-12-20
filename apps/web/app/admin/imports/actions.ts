"use server";

import type { ImportSourceInput } from "@biketrips/domain";
import { revalidatePath } from "next/cache";
import { previewImport, saveImportSource } from "../../lib/api";

export async function checkChannel(handle: string, extract: boolean) {
  try {
    return { posts: await previewImport(handle, extract) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Не удалось проверить канал" };
  }
}

export async function saveChannel(input: ImportSourceInput, id?: string, version?: string) {
  try {
    const saved = await saveImportSource(input, id, version);
    revalidatePath("/admin/imports");
    return saved;
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Не удалось сохранить канал" };
  }
}
