// The pictures waiting in the Bot composer, and their limits (ADR: 8 pictures, 10 MiB each, 40 MiB
// together). The bytes stay in memory until the message is accepted.

import { cleanup, Picker, signal } from "nsh";

import { copy } from "./copy";
import type { BotImage } from "./types";

const MIB = 1024 * 1024;
export const MAX_PICTURES = 8;

export interface Picture {
  id: string;
  file: File;
  uri: string;
}

export function checkPictures(files: readonly { size: number }[]): void {
  if (files.length > MAX_PICTURES) throw new Error(copy.tooManyPictures);
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > 40 * MIB || files.some((file) => file.size > 10 * MIB)) throw new Error(copy.picturesTooLarge);
}

export function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

async function encode(file: File): Promise<BotImage> {
  return { data: toBase64(new Uint8Array(await file.arrayBuffer())), mimeType: file.type };
}

const RASTER = /^image\/(png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff)$/;

export async function encodePictures(pictures: readonly Picture[]): Promise<BotImage[] | undefined> {
  if (pictures.length === 0) return undefined;
  checkPictures(pictures.map((one) => one.file));
  return Promise.all(pictures.map((one) => encode(one.file)));
}

export function usePictures() {
  const pictures = signal<readonly Picture[]>([]);
  const failed = signal<string | undefined>(undefined);
  let next = 0;
  const remove = (gone: readonly Picture[]) => {
    for (const one of gone) URL.revokeObjectURL(one.uri);
    pictures.update((all) => all.filter((one) => !gone.includes(one)));
  };
  cleanup(() => remove(pictures()));
  return {
    pictures: () => pictures(),
    error: () => failed(),
    remove,
    /** Takes pasted files; a Bot accepts no other kind. */
    accept(files: readonly File[]) {
      const images = files.filter((file) => RASTER.test(file.type));
      failed.set(images.length < files.length ? copy.picturesOnly : undefined);
      if (images.length > 0) this.add(images);
    },
    add(files: readonly File[]) {
      pictures.update((all) => [
        ...all,
        ...files.map((file) => ({ id: `picture-${next++}`, file, uri: URL.createObjectURL(file) })),
      ]);
    },
    async pick() {
      failed.set(undefined);
      try {
        const picked = await Picker.pickImages({ multiple: true });
        this.add(picked.map((one) => one.file));
      } catch (error) {
        failed.set(`${copy.pickFailed}: ${String(error)}`);
      }
    },
  };
}
