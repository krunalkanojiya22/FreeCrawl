import { useEffect, useState } from 'react';
import { api } from './api.js';

/** Whether the API server answers a request that needs the key. */
export function ServerStatus() {
  const [state, setState] = useState('checking server…');
  useEffect(() => {
    api('/v1/crawls').then(
      () => setState('server connected'),
      () => setState('server not connected'),
    );
  }, []);
  return <>{state}</>;
}
