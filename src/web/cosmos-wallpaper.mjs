const scenes = new Map([
  ["cosmos-black-hole", "black_hole"],
  ["cosmos-galaxy", "galaxy"],
  ["cosmos-nebula", "nebula"],
]);

export function initCosmosWallpaper(surface) {
  let scene, timer;

  function animate() {
    clearInterval(timer);
    if (!scene?.draw || !scene.motion) return;
    let last = performance.now();
    timer = setInterval(() => {
      const now = performance.now();
      scene.time += Math.min(now - last, 100) / 1000;
      last = now;
      scene.draw(scene.time);
    }, 1000 / 24);
  }

  async function mountCelestial(current) {
    const { CelestialGenerator } = await import("/cosmos/index.js");
    if (scene !== current) return;
    const generator = new CelestialGenerator();
    try {
      if (current.type === "black_hole") await generator.loadNoiseTexture("/cosmos-radial-noise.png");
      if (scene !== current) {
        generator.dispose();
        return;
      }
      const params = { type: current.type, seed: 9000, resolution: 512, timeSpeed: 0.35 };
      surface.append(generator.render(params, 0));
      current.dispose = () => generator.dispose();
      current.draw = time => generator.render(params, time);
      animate();
    } catch (error) {
      generator.dispose();
      throw error;
    }
  }

  function mountNebula(current) {
    const worker = new Worker("/cosmos-nebula.mjs", { type: "module" });
    current.dispose = () => worker.terminate();
    worker.onerror = current.dispose;
    worker.onmessage = ({ data: bitmap }) => {
      worker.terminate();
      if (scene === current) {
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext("2d").drawImage(bitmap, 0, 0);
        surface.append(canvas);
      }
      bitmap.close();
    };
  }

  return (wallpaper, motion) => {
    const type = scenes.get(wallpaper);
    if (scene?.type === type) {
      if (scene) { scene.motion = motion; animate(); }
      return;
    }
    clearInterval(timer);
    scene?.dispose?.();
    surface.replaceChildren();
    scene = type ? { type, motion, time: 0 } : undefined;
    if (!scene) return;
    if (type === "nebula") mountNebula(scene);
    else void mountCelestial(scene).catch(() => { /* Keep the CSS background if WebGL cannot start. */ });
  };
}
