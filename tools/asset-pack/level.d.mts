/** Converts an audited LevelSpec compiler handoff into an ordinary SuperSpec asset pack. */
export function packCompiledLevel(input: ArrayBuffer | Uint8Array, companions?: Record<string, Uint8Array>, format?: "sspack" | "ssproject"): Promise<{id:string; assetCount:number; blob:Blob}>;
