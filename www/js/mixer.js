// The app's own color mixer. The one built into Android falls apart in some languages, and it covers the picture.

import { fromHsv, toHsv } from './palettes.js';

const $ = id => document.getElementById(id);
const SWATCHES = [['White', '#ffffff'], ['Red', '#ff3b2f'], ['Orange', '#ff9d1e'], ['Yellow', '#ffe14d'], ['Green', '#3dffa0'],
  ['Cyan', '#33c9ff'], ['Blue', '#3d6bff'], ['Purple', '#a05cff'], ['Pink', '#ff4fa3'], ['Black', '#000000']];
const PARTS = [['hue', 'h'], ['saturation', 's'], ['brightness', 'v']];

/**
 * @param wells     buttons that open the mixer, as { id: key }
 * @param get, set  read and change the color of a key
 * @returns         show(), to call whenever a color has changed
 */
export function colorMixer(wells, get, set) {
  let open = null; // id of the button whose color is being mixed
  let hsv = { h: 0, s: 0, v: 0 }; // kept apart from the color, because black and grey have no hue to go back to

  function show() {
    for (const id in wells) {
      $(id).style.setProperty('--color', get(wells[id]));
      $(id).setAttribute('aria-expanded', id === open);
    }
    $('mixer').hidden = !open;
    if (!open) return;
    const color = get(wells[open]);
    if (fromHsv(hsv) !== color) hsv = toHsv(color);
    for (const [id, part] of PARTS) $(id).value = hsv[part];
    if (document.activeElement !== $('hex')) $('hex').value = color;
    const { h, s, v } = hsv, across = change => [0, 100].map(x => fromHsv({ ...hsv, ...change(x) })).join(',');
    $('hue').style.setProperty('--track', [0, 60, 120, 180, 240, 300, 360].map(x => fromHsv({ h: x, s: 100, v: 100 })).join(','));
    $('saturation').style.setProperty('--track', across(x => ({ h, s: x, v: Math.max(v, 40) })));
    $('brightness').style.setProperty('--track', across(x => ({ h, s, v: x })));
    $('mixer').setAttribute('aria-label', `${$(open).textContent} color`);
  }
  const close = () => { const id = open; open = null; show(); $(id).focus(); };

  for (const id in wells) $(id).onclick = () => { open = open === id ? null : id; show(); if (open) $('mixer').scrollIntoView({ block: 'nearest' }); };
  for (const [id, part] of PARTS) $(id).oninput = e => { hsv[part] = +e.target.value; set(wells[open], fromHsv(hsv)); };
  $('hex').oninput = e => {
    const code = /^#?([0-9a-f]{6})$/i.exec(e.target.value.trim());
    if (code) set(wells[open], `#${code[1].toLowerCase()}`);
  };
  $('hex').onblur = show; // an unfinished code goes back to the color in use
  $('hex').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
  $('mixer').onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  $('mixerDone').onclick = close;
  for (const [name, color] of SWATCHES) {
    const button = Object.assign(document.createElement('button'), { title: name });
    button.setAttribute('aria-label', name); button.style.setProperty('--color', color);
    button.onclick = () => set(wells[open], color);
    $('swatches').append(button);
  }
  return show;
}
