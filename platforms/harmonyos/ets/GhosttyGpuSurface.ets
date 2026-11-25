import { BuilderNode, FrameNode } from "@ohos.arkui.node";
import { UIContext } from "@ohos.arkui.UIContext";
import display from "@ohos.display";
import { NshSurface } from "@nsh/harmonyos";
import ghosttySurface from "libnsh_ghostty_ohos_surface.so";

interface GhosttyNativeProperty {
  name: string;
  value: ESObject;
  removed: boolean;
}

class GhosttySurfaceParams {
  surfaceId: string;
  constructor(surfaceId: string) {
    this.surfaceId = surfaceId;
  }
}

@Builder
function buildGhosttyXComponent(params: GhosttySurfaceParams) {
  XComponent({
    id: params.surfaceId,
    type: XComponentType.SURFACE,
    libraryname: "nsh_ghostty_ohos_surface",
  })
    .width("100%")
    .height("100%")
    .hitTestBehavior(HitTestMode.None)
}

function readDisplayScale(): number {
  try {
    const d = display.getDefaultDisplaySync();
    if (typeof d.densityPixels === "number" && d.densityPixels >= 0.5 && d.densityPixels <= 4.0) {
      return d.densityPixels;
    }
  } catch {}
  return 1.9;
}

class GhosttyGpuComponentInstance {
  readonly node: FrameNode;
  private readonly builder: BuilderNode<[GhosttySurfaceParams]>;
  private readonly surfaceId: string;
  private sessionId: number = 0;
  private frameRev: number = 0;
  private postProcessShader: string | null = null;
  private readonly scale: number;
  private closed: boolean = false;

  constructor(ui: UIContext, handleId: number) {
    this.surfaceId = `nsh_ghostty_${handleId}`;
    this.scale = readDisplayScale();
    this.builder = new BuilderNode<[GhosttySurfaceParams]>(ui);
    this.builder.build(wrapBuilder(buildGhosttyXComponent), new GhosttySurfaceParams(this.surfaceId));
    this.node = this.builder.getFrameNode()!;
  }

  updateProps(changes: GhosttyNativeProperty[]): void {
    if (this.closed) {
      return;
    }
    let frameChanged = false;
    let shaderChanged = false;
    for (const change of changes) {
      if (change.name === "sessionId" && !change.removed && typeof change.value === "number") {
        if (this.sessionId !== change.value) {
          this.sessionId = change.value;
          frameChanged = true;
        }
      } else if (change.name === "frameRev" && !change.removed && typeof change.value === "number") {
        if (this.frameRev !== change.value) {
          this.frameRev = change.value;
          frameChanged = true;
        }
      } else if (change.name === "postProcessShader") {
        const nextShader =
          change.removed || typeof change.value !== "string" || change.value.length === 0
            ? null
            : change.value;
        if (this.postProcessShader !== nextShader) {
          this.postProcessShader = nextShader;
          shaderChanged = true;
        }
      }
    }
    if (shaderChanged) {
      ghosttySurface.setPostProcess(this.surfaceId, this.postProcessShader);
    }
    if (frameChanged && this.sessionId > 0) {
      ghosttySurface.syncSurface(this.surfaceId, this.sessionId, this.frameRev, this.scale);
    }
  }

  dispose(): void {
    if (!this.closed) {
      this.closed = true;
      ghosttySurface.disposeSurface(this.surfaceId);
      this.builder.dispose();
    }
  }
}

/**
 * Registers the reusable HarmonyOS XComponent + WgpuTerminalRenderer (Maleoon GLES3)
 * native component `"nsh-ghostty.surface"` on `surface` and enables `"harmony-xcomponent-wgpu"`
 * in `nsh-ghostty`'s `SurfaceRegistry` so `<GhosttyTerminal renderer="auto" />` renders
 * directly on the hardware GPU at 120 FPS (with Color Emoji, Ligatures, Kitty Graphics,
 * and optional WGSL post-process shaders).
 */
export function registerGhosttyGpuSurface(surface: NshSurface, ui: UIContext): boolean {
  const registered = ghosttySurface.registerBackend();
  if (!registered) {
    console.warn("[nsh-ghostty] GPU surface C-ABI unavailable; staying on Canvas fallback");
    return false;
  }
  surface.registerComponent("nsh-ghostty.surface", (handleId: number): object => {
    return new GhosttyGpuComponentInstance(ui, handleId);
  });
  console.info("[nsh-ghostty] Registered HarmonyOS XComponent GPU surface (harmony-xcomponent-wgpu)");
  return true;
}
