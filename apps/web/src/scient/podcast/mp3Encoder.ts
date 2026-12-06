import encoderUrl from "../../../node_modules/@breezystack/lamejs/dist/lamejs.js?url";

export async function loadMp3Encoder(): Promise<typeof import("@breezystack/lamejs").Mp3Encoder> {
  // Keep the published encoder intact as a separate asset in both renderer builds.
  const encoder = (await import(
    /* @vite-ignore */ encoderUrl
  )) as typeof import("@breezystack/lamejs");
  return encoder.Mp3Encoder;
}
