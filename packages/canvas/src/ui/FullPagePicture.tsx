import type { Frame } from '@avec/protocol';
import type { RefObject } from 'react';
import type { ViewportController } from '../viewport/controller.ts';
import { imageUrl, pickWidth } from '../images.ts';
import { previewBands, paddedPreviewBand } from '../model/web.ts';
import { usePreviewWindow } from './preview-window.ts';
import { PreviewImage } from './PreviewImage.tsx';

/** Even the overview is cropped: a very tall page never downloads its hidden lower half. */
export function FullPagePicture({ frame, host, controller, imageBase, devicePixels, detail }: { frame: Frame; host: RefObject<HTMLDivElement | null>; controller: ViewportController; imageBase: string; devicePixels: number; detail: boolean }) {
  const view = usePreviewWindow(host, controller, true);
  const scale = frame.image.scale || 1;
  const width = detail ? pickWidth(devicePixels, frame.image) : Math.min(320, pickWidth(devicePixels, frame.image) ?? 320);
  const bands = view.visible ? previewBands(frame.image.height, scale, view.top, view.bottom, detail ? 1024 : 4096) : [];
  return <>{bands.map(({ top, height }) => {
    const src = imageUrl(imageBase, frame.image.hash, width);
    const crop = paddedPreviewBand(frame.image, top, height, devicePixels);
    return <PreviewImage key={top} src={`${src}${src.includes('?') ? '&' : '?'}top=${crop.top}&height=${crop.height}`} priority={top / scale < view.bottom && (top + height) / scale > view.top ? 1 : 15} alt={`${frame.title} saved page`} style={{ position: 'absolute', top: crop.top / scale, width: frame.image.width / scale, height: crop.height / scale }} />;
  })}</>;
}
