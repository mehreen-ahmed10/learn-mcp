/// <reference types="vite/types/importMeta.d.ts" />
// (That line is for import.meta.glob, which loads many files at once.)

// Vite and Vitest load a file as plain text when its import ends in ?raw.
declare module "*?raw" {
  const text: string;
  export default text;
}
