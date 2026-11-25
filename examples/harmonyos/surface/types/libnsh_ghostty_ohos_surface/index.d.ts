export interface GhosttySurfaceStats {
  ready: boolean;
  failed: boolean;
  framesPresented: number;
  lastDraws: number;
  avgGpuMs: number;
  maxGpuMs: number;
}

declare const ghosttySurface: {
  registerBackend(): boolean;
  syncSurface(surfaceId: string, sessionId: number, frameRev: number, scale: number): void;
  disposeSurface(surfaceId: string): void;
  getStats(surfaceId: string): GhosttySurfaceStats;
};

export default ghosttySurface;
