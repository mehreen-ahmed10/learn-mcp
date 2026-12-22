// Vite and Vitest load a file as plain text when its import ends in ?raw.
declare module "*?raw" {
  const text: string;
  export default text;
}
