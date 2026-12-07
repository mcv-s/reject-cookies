let worker;
let queue = Promise.resolve();

function infer(payload, buffer) {
  worker ??= new Worker("mirage-worker.js");
  const activeWorker = worker;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      activeWorker.terminate();
      worker = undefined;
      reject(new Error("Mirage inference timed out"));
    }, 20_000);

    activeWorker.onmessage = event => {
      clearTimeout(timer);
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data);
    };
    activeWorker.onerror = event => {
      clearTimeout(timer);
      activeWorker.terminate();
      worker = undefined;
      reject(new Error(event.message || "Mirage worker failed"));
    };
    activeWorker.postMessage(payload, [buffer]);
  });
}

async function analyze({ image, crop }) {
  const encoded = atob(image.slice(image.indexOf(",") + 1));
  const bytes = Uint8Array.from(encoded, character => character.charCodeAt(0));
  const screenshot = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  try {
    const left = Math.floor(crop[0] * screenshot.width);
    const top = Math.floor(crop[1] * screenshot.height);
    const right = Math.ceil(crop[2] * screenshot.width);
    const bottom = Math.ceil(crop[3] * screenshot.height);
    const width = right - left;
    const height = bottom - top;
    const scale = Math.min(1, 960 / Math.max(width, height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(screenshot, left, top, width, height, 0, 0, canvas.width, canvas.height);
    const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const rgb = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    }
    const result = await infer({ rgb, width: canvas.width, height: canvas.height }, rgb.buffer);
    return {
      ...result,
      crop: [left / screenshot.width, top / screenshot.height,
        right / screenshot.width, bottom / screenshot.height]
    };
  } finally {
    screenshot.close();
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type !== "mirage" || sender.tab || sender.id !== chrome.runtime.id) return;
  const work = queue.then(() => analyze(message));
  queue = work.catch(() => {});
  work.then(respond, error => respond({ error: error.message }));
  return true;
});
