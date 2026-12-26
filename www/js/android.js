// Bridge to the Android app (PhonePlugin.java). In a browser or on Windows every call here is a no-op.

const capacitor = globalThis.Capacitor;
export const isAndroidApp = capacitor?.getPlatform?.() === 'android';
const call = (method, options = {}) => capacitor.nativePromise('Phone', method, options);

let awake = false;
export function keepAwake(on) {
  if (!isAndroidApp || on === awake) return;
  awake = on;
  call('keepAwake', { on }).catch(() => {});
}

export const hideSystemBars = on => { if (isAndroidApp) call('fullScreen', { on }).catch(() => {}); };

function base64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** A new video in the phone's gallery that is written while it is being made. It stays hidden until it is complete. */
export async function createVideo(name) {
  const file = await call('create', { name, type: `video/${name.split('.').pop()}` }), piece = 768 * 1024;
  return {
    ...file,
    writable: new WritableStream({
      async write({ data, position }) {
        for (let i = 0; i < data.length; i += piece) await call('write', { position: position + i, data: base64(data.subarray(i, i + piece)) });
      },
      close: () => call('finish'),
    }),
    discard: () => call('discard'),
  };
}

export const shareVideo = ({ uri, name }) => call('share', { uri, type: `video/${name.split('.').pop()}` });
