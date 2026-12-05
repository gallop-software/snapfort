import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateScreenshotUsingRenderTargetAsync } from "@babylonjs/core/Misc/screenshotTools";
import type { Scene } from "@babylonjs/core/scene";
import { CELL, LEVEL } from "../game/constants";
import type { PieceSpec } from "../game/pieces";

/** Where to look and how far back to stand to see it all. */
export interface Framing {
  center: Vector3;
  radius: number;
}

/**
 * What was built, framed for a picture: around the middle of the pieces (the
 * median, so a few far-off pieces do not leave the picture empty), wide
 * enough for most of them. Null when nothing is built.
 */
export function frameBuild(pieces: Iterable<PieceSpec>): Framing | null {
  const all = [...pieces];
  if (all.length === 0) return null;
  const mid = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)]!;
  };
  const cx = mid(all.map((p) => p.x)), cz = mid(all.map((p) => p.z));
  // The nearest nine in ten, by distance from the middle: how far they reach.
  const reach = all.map((p) => Math.hypot(p.x - cx, p.z - cz)).sort((a, b) => a - b)[Math.floor((all.length - 1) * 0.9)]!;
  const top = Math.max(...all.map((p) => p.y));
  const center = new Vector3((cx + 0.5) * CELL, (top * LEVEL) / 2, (cz + 0.5) * CELL);
  return { center, radius: Math.min(140, Math.max(14, (reach + 1.5) * CELL, (top + 1) * LEVEL)) };
}

/**
 * A picture of the world, from a camera of its own (high and to one side,
 * looking down at the build), not the player's: only the world, none of the
 * page's buttons. A JPEG of `width` × `height`, or null if it could not be made.
 */
export async function snapshot(scene: Scene, frame: Framing, width: number, height: number): Promise<Blob | null> {
  const main = scene.activeCamera;
  if (!main) return null;
  // Three-quarters on, from the south-west, 32° down.
  const yaw = (-35 * Math.PI) / 180, pitch = (32 * Math.PI) / 180;
  const fov = 0.9;
  const distance = Math.max(18, (frame.radius / Math.tan(fov / 2)) * 1.05);
  const from = frame.center.add(new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)).scale(distance));
  const camera = new FreeCamera("snapshot", from, scene, false);
  camera.fov = fov;
  camera.minZ = 0.5;
  camera.maxZ = main.maxZ;
  camera.setTarget(frame.center);
  camera.inputs.clear();
  // The fog is measured from the player: pushed back by how far this camera stands, a big build is not lost in the haze.
  const fog = { start: scene.fogStart, end: scene.fogEnd };
  scene.fogStart = fog.start + distance;
  scene.fogEnd = fog.end + distance * 1.5;
  try {
    // The pixels as drawn, made into a JPEG here (Babylon's own encoder starts an engine of its own).
    let jpeg: Promise<Blob | null> = Promise.resolve(null);
    await CreateScreenshotUsingRenderTargetAsync(scene.getEngine(), camera, { width, height }, "image/jpeg", 4, true, undefined, true, false, false, 0.82, undefined, (w, h, data, done) => {
      jpeg = encode(w, h, data);
      done?.("");
    });
    return await jpeg;
  } catch {
    return null;
  } finally {
    camera.dispose();
    scene.fogStart = fog.start;
    scene.fogEnd = fog.end;
    // (Making a camera may have made it the scene's: the player's view stays the player's.)
    scene.activeCamera = main;
  }
}

/** Pixels read back from the GPU (bottom row first, RGBA) as a JPEG. */
async function encode(width: number, height: number, data: ArrayBufferView): Promise<Blob | null> {
  const bytes = new Uint8ClampedArray(data.buffer, data.byteOffset, width * height * 4);
  const flipped = new Uint8ClampedArray(bytes.length);
  const row = width * 4;
  for (let y = 0; y < height; y++) flipped.set(bytes.subarray((height - 1 - y) * row, (height - y) * row), y * row);
  // (Fully opaque: what the sky left see-through would come out black.)
  for (let i = 3; i < flipped.length; i += 4) flipped[i] = 255;
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.putImageData(new ImageData(flipped, width, height), 0, 0);
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
}
