import { useEffect, useRef } from 'react';
import { getFreshToken, notificationsUrl } from './api';

/** Keeps the notifications WebSocket open, reconnecting with backoff when it drops. */
export default function useNotifications(onMessage) {
  const handler = useRef(onMessage);
  useEffect(() => { handler.current = onMessage; }, [onMessage]);

  useEffect(() => {
    let ws, timer, attempt = 0, stopped = false;

    const retry = () => {
      if (stopped) return;
      timer = setTimeout(connect, Math.min(1000 * 2 ** attempt++, 30_000));
    };

    const connect = async () => {
      let token;
      try { token = await getFreshToken(); } catch { retry(); return; }
      if (stopped || !token) return;
      ws = new WebSocket(notificationsUrl());
      ws.onopen = () => { ws.send(token); };  // not in the address, which servers write to their logs
      ws.onmessage = (e) => {
        attempt = 0;
        try { handler.current(JSON.parse(e.data)); } catch { /* not ours */ }
      };
      ws.onclose = retry;
    };

    connect();
    return () => { stopped = true; clearTimeout(timer); ws?.close(); };
  }, []);
}
