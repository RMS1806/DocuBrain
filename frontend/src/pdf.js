import { useEffect, useState } from 'react';
import { authFetch, describe, errorMessage } from './api';

/** pdf.js, downloaded the first time a document is opened. */
let library = null;
export const loadPdfJs = () => (library ??= Promise.all([
  import('pdfjs-dist/legacy/build/pdf.mjs'),
  import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker'),
]).then(([pdfjs, { default: Worker }]) => {
  pdfjs.GlobalWorkerOptions.workerPort = new Worker();
  return pdfjs;
}).catch((err) => { library = null; throw err; }));

/** Opens a stored document: { pdf, ratio, file, error }, where ratio is width / height of page 1. */
export const usePdf = (id) => {
  const [state, setState] = useState({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let task, stopped = false;
    const ctrl = new AbortController();
    setState({});
    const open = async () => {
      const waitForLibrary = loadPdfJs();
      waitForLibrary.catch(() => {});  // reported below, once the file is here
      const res = await authFetch(`/documents/${id}/file`, { signal: ctrl.signal });
      if (!res.ok) throw new Error(errorMessage(await res.json().catch(() => ({})), `Request failed (${res.status})`));
      const file = await res.blob();
      const pdfjs = await waitForLibrary;
      const data = await file.arrayBuffer();
      if (stopped) return;
      // shortcut: PDFs in Chinese, Japanese or Korean that don't embed their font may show gaps;
      // ship pdf.js's character maps (cMapUrl) if that comes up.
      task = pdfjs.getDocument({ data, isEvalSupported: false });
      const pdf = await task.promise;
      const { width, height } = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (!stopped) setState({ pdf, ratio: width / height, file });
    };
    open().catch((err) => {
      if (stopped) return;
      setState({ error: err.name === 'InvalidPDFException' ? "This file is damaged and can't be shown." : describe(err) });
    });
    return () => { stopped = true; ctrl.abort(); task?.destroy(); };
  }, [id, attempt]);
  return { ...state, retry: () => setAttempt(n => n + 1) };
};
