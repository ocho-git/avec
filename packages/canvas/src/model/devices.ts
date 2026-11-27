// The sizes a live web page can be shown at, by device. Sizes are CSS pixels in portrait (phones, tablets) or as
// shown by default (computers). Pure.

export interface WebDevice {
  id: string;
  name: string;
  group: 'Phone' | 'Tablet' | 'Computer';
  width: number;
  height: number;
  /** True when turning it on its side makes sense: phones and tablets. */
  turns: boolean;
}

export const WEB_DEVICES: readonly WebDevice[] = [
  { id: 'mobile', name: 'Mobile', group: 'Phone', width: 390, height: 844, turns: true },
  { id: 'iphone-18-pro', name: 'iPhone 18 Pro', group: 'Phone', width: 402, height: 874, turns: true },
  { id: 'iphone-18-pro-max', name: 'iPhone 18 Pro Max', group: 'Phone', width: 440, height: 956, turns: true },
  { id: 'ipad-mini', name: 'iPad mini', group: 'Tablet', width: 744, height: 1133, turns: true },
  { id: 'tablet', name: 'Tablet', group: 'Tablet', width: 768, height: 1024, turns: true },
  { id: 'ipad-pro-11', name: '11" iPad Pro', group: 'Tablet', width: 834, height: 1210, turns: true },
  { id: 'ipad-pro-13', name: '13" iPad Pro', group: 'Tablet', width: 1032, height: 1376, turns: true },
  { id: 'macbook-pro-14', name: '14" MacBook Pro', group: 'Computer', width: 1512, height: 982, turns: false },
  { id: 'macbook-pro-16', name: '16" MacBook Pro', group: 'Computer', width: 1728, height: 1117, turns: false },
  { id: 'desktop', name: 'Desktop', group: 'Computer', width: 1280, height: 800, turns: false },
  { id: 'studio-display', name: 'Studio Display', group: 'Computer', width: 2560, height: 1440, turns: false },
];

/** The device a size is exactly, in either orientation (computers only in theirs). */
export function matchDevice(width: number, height: number): { device: WebDevice; turned: boolean } | undefined {
  for (const device of WEB_DEVICES) {
    if (device.width === width && device.height === height) return { device, turned: false };
    if (device.turns && device.width === height && device.height === width) return { device, turned: true };
  }
  return undefined;
}

/** The size to show a device at: on its side when the page is now wider than tall and the device can turn. */
export function deviceSize(device: WebDevice, current: { width: number; height: number }): { width: number; height: number } {
  return device.turns && current.width > current.height ? { width: device.height, height: device.width } : { width: device.width, height: device.height };
}
