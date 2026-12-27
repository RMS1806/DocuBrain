import { useEffect, useRef } from 'react';
import { loadPdfJs } from './pdf';

const MAX_CANVAS = 9e6;  // pixels; phones refuse much larger ones

/** One page, drawn to fit the box it is given, with real text on top that can be selected. */
export default function PdfPage({ pdf, number, width, height }) {
  const holder = useRef(null);
  useEffect(() => {
    let task, text, stopped = false;
    const draw = async () => {
      const [pdfjs, page] = await Promise.all([loadPdfJs(), pdf.getPage(number)]);
      if (stopped) return;
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(width / size.width, height / size.height) });
      const area = viewport.width * viewport.height;
      const density = Math.min(Math.max(window.devicePixelRatio, 1.5), 3, Math.sqrt(MAX_CANVAS / area));

      const sheet = document.createElement('div');
      sheet.className = 'pdf-sheet';
      sheet.style.cssText = `width:${viewport.width}px;height:${viewport.height}px;--scale-factor:${viewport.scale}`;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width * density);
      canvas.height = Math.round(viewport.height * density);
      canvas.setAttribute('aria-hidden', 'true');
      const layer = document.createElement('div');
      layer.className = 'textLayer';
      sheet.append(canvas, layer);

      task = page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport, transform: [density, 0, 0, density, 0, 0] });
      await task.promise;
      if (stopped) return;
      holder.current.replaceChildren(sheet);  // swapped in whole, so a resize never flashes white
      text = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport });
      await text.render();
    };
    draw().catch((err) => {
      if (stopped || err.name === 'RenderingCancelledException' || err.name === 'AbortException') return;
      if (holder.current) holder.current.textContent = `Page ${number} can't be shown.`;
    });
    return () => { stopped = true; task?.cancel(); text?.cancel(); };
  }, [pdf, number, width, height]);
  return <div ref={holder} className="pdf-page" style={{ width, height }} aria-label={`Page ${number}`} role="region" />;
}
