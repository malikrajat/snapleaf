import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { api } from '../lib/api';

export function PrintPage() {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const token = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('token') ?? '';

  useEffect(() => {
    let alive = true;
    void invoke<string | null>('print_get', { token })
      .then((value) => {
        if (alive) setDataUrl(value);
      })
      .catch((reason) => {
        if (alive) setError(String(reason));
      });
    return () => {
      alive = false;
    };
  }, [token]);

  useEffect(() => {
    if (!dataUrl) return;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      void invoke('print_done', { token }).finally(() => api.app.close());
    };
    window.addEventListener('afterprint', close);
    let printed = false;
    const print = () => {
      if (printed || closed) return;
      printed = true;
      window.print();
    };
    const image = imageRef.current;
    if (image?.complete) {
      window.setTimeout(print, 120);
    } else {
      image?.addEventListener('load', print, { once: true });
    }
    const fallback = window.setTimeout(close, 60_000);
    return () => {
      image?.removeEventListener('load', print);
      window.clearTimeout(fallback);
      window.removeEventListener('afterprint', close);
    };
  }, [dataUrl, token]);

  if (error) return null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100vw', height: '100vh', margin: 0 }}>
      {dataUrl ? (
        <img
          ref={imageRef}
          src={dataUrl}
          alt="Screenshot"
          style={{ maxWidth: '100%', maxHeight: '100vh', objectFit: 'contain' }}
        />
      ) : null}
    </div>
  );
}
